import { isWorkspaceRequest, isLoopbackRequest, isSameOrigin } from './local-http.ts';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { access, mkdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { promisify, stripVTControlCharacters } from 'node:util';
import { spawn, type IPty } from 'node-pty';
import { WebSocket, WebSocketServer } from 'ws';
import type { Plugin, PreviewServer, ViteDevServer } from 'vite';
import { createAgentChat, type SavedAgentChat } from './agent-chat.ts';
import { createCodexChat, type SavedCodexChat } from './codex-chat.ts';
import type { ChatUpdate } from '../src/chat-protocol.ts';

const providers = [
  { id: 'claude', label: 'Claude Code', executable: 'claude' },
  { id: 'kiro', label: 'Kiro', executable: 'kiro-cli' },
  { id: 'codex', label: 'Codex', executable: 'codex' },
  { id: 'cursor', label: 'Cursor', executable: 'cursor-agent' },
  { id: 'opencode', label: 'OpenCode', executable: 'opencode' },
  { id: 'terminal', label: 'Terminal', executable: process.env.SHELL || '/bin/sh' },
];
const searchPath = [...new Set([...(process.env.PATH ?? '').split(delimiter), join(homedir(), '.local/bin'), join(homedir(), '.bun/bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'].filter(Boolean))];
const outputLimit = 2_000_000;
const persistedOutputLimit = 200_000;
const maxPersistedSessions = 50;
const sessionsFile = join(homedir(), '.swe-workspace', 'agent-sessions.json');

interface SessionInfo {
  id: string;
  provider: string;
  label: string;
  name?: string;
  cwd: string;
  repoName?: string;
  worktree?: string;
  status: 'running' | 'stopping' | 'exited';
  exitCode?: number;
  busy?: boolean;
  closed?: boolean;
}
interface BaseSession {
  info: SessionInfo;
  clients: Set<WebSocket>;
}
interface TerminalSession extends BaseSession {
  kind: 'terminal';
  terminal: IPty | null;
  output: string;
}
interface ChatSession extends BaseSession {
  kind: 'chat';
  chat: ReturnType<typeof createAgentChat> | ReturnType<typeof createCodexChat>;
}
type Session = TerminalSession | ChatSession;

interface PersistedSession {
  kind: 'chat' | 'terminal';
  info: SessionInfo;
  chat?: SavedAgentChat | SavedCodexChat;
  output?: string;
}

async function executablePath(name: string) {
  for (const candidate of isAbsolute(name) ? [name] : searchPath.map((directory) => join(directory, name))) {
    try {
      await access(candidate, constants.X_OK);
      if ((await stat(candidate)).isFile()) return candidate;
    } catch { /* Continue searching the local PATH. */ }
  }
  return null;
}

async function installedProviders() {
  const detected = await Promise.all(providers.map(async (provider) => ({ ...provider, path: await executablePath(provider.executable) })));
  return detected.filter((provider) => provider.path !== null);
}

function sendJson(response: ServerResponse, data: unknown, status = 200) {
  response.statusCode = status;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.end(JSON.stringify(data));
}
async function readJson(request: IncomingMessage) {
  let body = '';
  request.setEncoding('utf8');
  for await (const chunk of request) {
    body += chunk;
    if (body.length > 80_000) throw new Error('Session request is too large.');
  }
  return JSON.parse(body);
}
function size(value: unknown, fallback: number, max: number) {
  return typeof value === 'number' && Number.isInteger(value) ? Math.min(max, Math.max(2, value)) : fallback;
}

const SEARCH_AUTH_NOTICE_RE = /not logged in|please log(?:in| in)|\/login\b|kiro-cli login|codex login|claude auth login|unauthorized|authentication_error|invalid api key|invalid_api_key/i;

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function buildSnippet(text: string, tokens: string[], maxLen = 112): string {
  const clean = collapseWhitespace(text);
  if (!clean) return '';
  if (clean.length <= maxLen || tokens.length === 0) {
    return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
  }
  const lower = clean.toLowerCase();
  let firstIdx = -1;
  for (const token of tokens) {
    const idx = lower.indexOf(token);
    if (idx >= 0 && (firstIdx < 0 || idx < firstIdx)) firstIdx = idx;
  }
  if (firstIdx < 0) return `${clean.slice(0, maxLen - 1)}…`;
  const lead = Math.floor(maxLen * 0.35);
  const start = Math.max(0, firstIdx - lead);
  const end = Math.min(clean.length, start + maxLen);
  const adjustedStart = Math.max(0, end - maxLen);
  const prefix = adjustedStart > 0 ? '…' : '';
  const suffix = end < clean.length ? '…' : '';
  return `${prefix}${clean.slice(adjustedStart, end)}${suffix}`;
}

interface SearchMatchItem {
  entryId?: string;
  role: 'user' | 'assistant' | 'activity' | 'command' | 'notice' | 'terminal';
  snippet: string;
}

interface SearchHitPayload {
  session: SessionInfo;
  matchedTitle: boolean;
  matchedContent: boolean;
  matchCount: number;
  matches: SearchMatchItem[];
  latestSnippet?: string;
  score: number;
}

const run = promisify(execFile);
const gitContextCache = new Map<string, { value: { repoName?: string; worktree?: string }; expiresAt: number }>();

async function resolveGitContext(cwd: string): Promise<{ repoName?: string; worktree?: string }> {
  const cached = gitContextCache.get(cwd);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  let value: { repoName?: string; worktree?: string } = {};
  try {
    const { stdout } = await run(
      'git',
      ['-C', cwd, '-c', 'core.fsmonitor=false', 'rev-parse', '--show-toplevel', '--git-dir', '--git-common-dir', '--abbrev-ref', 'HEAD'],
      {
        timeout: 1500,
        encoding: 'utf8',
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
      },
    );
    const [topLevel, gitDirRaw, commonDirRaw, headRef] = stdout.trim().split('\n');
    if (topLevel && gitDirRaw && commonDirRaw) {
      const resolvedGitDir = resolve(topLevel, gitDirRaw);
      const resolvedCommonDir = resolve(topLevel, commonDirRaw);
      const repoName = basename(resolvedCommonDir) === '.git' ? basename(dirname(resolvedCommonDir)) : basename(topLevel);
      const worktree =
        headRef && headRef !== 'HEAD'
          ? headRef
          : resolvedGitDir !== resolvedCommonDir
            ? basename(resolvedGitDir)
            : basename(topLevel);
      value = { repoName, worktree };
    }
  } catch {
    value = {};
  }

  gitContextCache.set(cwd, { value, expiresAt: Date.now() + 5000 });
  return value;
}

function sessionInfo(session: Session): SessionInfo {
  return session.kind === 'chat'
    ? { ...session.info, busy: session.chat.snapshot().busy }
    : session.info;
}

async function sessionInfoWithGit(session: Session): Promise<SessionInfo> {
  const base = sessionInfo(session);
  const git = await resolveGitContext(base.cwd);
  return { ...base, ...git };
}
function broadcast(session: Session, message: unknown) {
  const payload = JSON.stringify(message);
  for (const client of session.clients) {
    if (client.readyState === WebSocket.OPEN) {
      if (client.bufferedAmount > outputLimit * 2) client.close(1013, 'Reconnect to the live session');
      else client.send(payload);
    }
  }
}

export function agentSessions(): Plugin {
  const sessions = new Map<string, Session>();
  const socketServer = new WebSocketServer({ noServer: true, maxPayload: 262_144 });
  const env = { ...process.env, PATH: searchPath.join(delimiter) };
  const chatEnv = { ...env, TERM: 'dumb', NO_COLOR: '1' };
  let persistTimer: ReturnType<typeof setTimeout> | undefined;
  let persisting = false;
  let persistQueued = false;

  function serializeSessions(): { sessions: PersistedSession[] } {
    return {
      sessions: [...sessions.values()].slice(-maxPersistedSessions).map((session) => {
        const info: SessionInfo = {
          id: session.info.id,
          provider: session.info.provider,
          label: session.info.label,
          ...(session.info.name ? { name: session.info.name } : {}),
          cwd: session.info.cwd,
          status: 'exited',
          ...(session.info.exitCode !== undefined ? { exitCode: session.info.exitCode } : {}),
          ...(session.info.closed ? { closed: true } : {}),
        };
        if (session.kind === 'chat') {
          return { kind: 'chat', info, chat: session.chat.exportState() };
        }
        return { kind: 'terminal', info, output: session.output.slice(-persistedOutputLimit) };
      }),
    };
  }

  async function writePersistedSessions() {
    if (persisting) {
      persistQueued = true;
      return;
    }
    persisting = true;
    try {
      const payload = JSON.stringify(serializeSessions());
      await mkdir(dirname(sessionsFile), { recursive: true, mode: 0o700 });
      const tmp = `${sessionsFile}.${process.pid}.${randomUUID()}.tmp`;
      await writeFile(tmp, payload, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      await rename(tmp, sessionsFile);
    } catch { /* Persistence is best-effort. */ }
    finally {
      persisting = false;
      if (persistQueued) {
        persistQueued = false;
        void writePersistedSessions();
      }
    }
  }

  function schedulePersist() {
    persistTimer ??= setTimeout(() => {
      persistTimer = undefined;
      void writePersistedSessions();
    }, 600);
    persistTimer.unref();
  }

  function persistNow() {
    clearTimeout(persistTimer);
    persistTimer = undefined;
    return writePersistedSessions();
  }

  function flushPersistSync() {
    clearTimeout(persistTimer);
    persistTimer = undefined;
    try {
      mkdirSync(dirname(sessionsFile), { recursive: true, mode: 0o700 });
      const tmp = `${sessionsFile}.${process.pid}.${randomUUID()}.tmp`;
      writeFileSync(tmp, JSON.stringify(serializeSessions()), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      renameSync(tmp, sessionsFile);
    } catch { /* Persistence is best-effort. */ }
  }

  function createChatForSession(providerId: string, providerLabel: string, path: string, cwd: string, info: SessionInfo, saved?: SavedAgentChat | SavedCodexChat): ChatSession {
    const clients = new Set<WebSocket>();
    const publish = (update: ChatUpdate) => {
      broadcast(session, update);
      schedulePersist();
    };
    const chat = providerId === 'codex'
      ? createCodexChat(path, cwd, chatEnv, publish, saved as SavedCodexChat | undefined)
      : createAgentChat({ id: providerId, label: providerLabel, path }, cwd, chatEnv, publish, saved as SavedAgentChat | undefined);
    const session: ChatSession = { kind: 'chat', info, chat, clients };
    return session;
  }

  function attachTerminal(session: TerminalSession, executable: string, cols: number, rows: number) {
    const terminal = spawn(executable, ['-l'], {
      name: 'xterm-256color', cwd: session.info.cwd,
      cols, rows,
      env: { ...env, TERM: 'xterm-256color', COLORTERM: 'truecolor' },
    });
    session.terminal = terminal;
    terminal.onData((data) => {
      session.output = (session.output + data).slice(-outputLimit);
      broadcast(session, { type: 'output', data });
      schedulePersist();
    });
    terminal.onExit(({ exitCode }) => {
      if (session.terminal !== terminal) return;
      session.terminal = null;
      session.info.status = 'exited';
      session.info.exitCode = exitCode;
      broadcast(session, { type: 'status', status: session.info.status, exitCode });
      void persistNow();
    });
  }

  async function resumeSession(session: Session) {
    if (session.info.status === 'stopping') throw new Error('Wait for the session to finish stopping.');
    const provider = (await installedProviders()).find((item) => item.id === session.info.provider);
    if (!provider?.path) throw new Error('This CLI agent is not installed or is no longer available.');
    if (!(await stat(session.info.cwd).catch(() => null))?.isDirectory()) {
      throw new Error('The working directory for this session is no longer available.');
    }
    session.info.closed = false;
    if (session.info.status === 'running') {
      if (session.kind === 'chat' && !session.chat.snapshot().busy) {
        session.chat.resume(provider.path);
      }
      await persistNow();
      return;
    }
    delete session.info.exitCode;
    session.info.status = 'running';
    if (session.kind === 'chat') {
      session.chat.resume(provider.path);
    } else {
      if (session.output && !session.output.endsWith('\n')) {
        session.output = (session.output + '\r\n').slice(-outputLimit);
        broadcast(session, { type: 'output', data: '\r\n' });
      }
      attachTerminal(session, provider.path, 80, 24);
      broadcast(session, { type: 'status', status: session.info.status });
    }
    await persistNow();
  }

  const ready = (async () => {
    try {
      const raw = await readFile(sessionsFile, 'utf8');
      const parsed = JSON.parse(raw) as { sessions?: PersistedSession[] };
      if (!Array.isArray(parsed?.sessions)) return;
      for (const saved of parsed.sessions.slice(-maxPersistedSessions)) {
        if (!saved?.info?.id || !saved.info.provider || !saved.info.cwd || sessions.has(saved.info.id)) continue;
        const providerDef = providers.find((item) => item.id === saved.info.provider);
        if (!providerDef) continue;
        const info: SessionInfo = {
          id: saved.info.id,
          provider: providerDef.id,
          label: saved.info.label || providerDef.label,
          ...(saved.info.name ? { name: saved.info.name } : {}),
          cwd: saved.info.cwd,
          status: 'exited',
          ...(saved.info.exitCode !== undefined ? { exitCode: saved.info.exitCode } : {}),
          ...(saved.info.closed ? { closed: true } : {}),
        };
        if (saved.kind === 'terminal') {
          sessions.set(info.id, {
            kind: 'terminal',
            info,
            terminal: null,
            output: typeof saved.output === 'string' ? saved.output.slice(-outputLimit) : '',
            clients: new Set(),
          });
        } else if (saved.kind === 'chat') {
          const resolvedPath = (await executablePath(providerDef.executable)) ?? providerDef.executable;
          sessions.set(info.id, createChatForSession(providerDef.id, info.label, resolvedPath, info.cwd, info, saved.chat));
        }
      }
    } catch { /* No saved sessions yet or unreadable history file. */ }
  })();

  function configure(server: ViteDevServer | PreviewServer) {
    server.middlewares.use(async (request, response, next) => {
      const url = new URL(request.url ?? '/', 'http://localhost');
      if (url.pathname !== '/api/agent-sessions' && !url.pathname.startsWith('/api/agent-sessions/')) return next();
      if (!isWorkspaceRequest(request, 'agent-session')) {
        return sendJson(response, { error: 'Agent sessions are available from the local workspace.' }, 403);
      }
      try {
        await ready;
        if (url.pathname === '/api/agent-sessions' && request.method === 'GET') {
          const [installed, resolvedSessions] = await Promise.all([
            installedProviders(),
            Promise.all([...sessions.values()].map(sessionInfoWithGit)),
          ]);
          return sendJson(response, { providers: installed.map(({ id, label, executable }) => ({ id, label, executable })), sessions: resolvedSessions, defaultCwd: homedir() });
        }
        if (url.pathname === '/api/agent-sessions/search' && request.method === 'GET') {
          const rawQuery = (url.searchParams.get('q') ?? '').trim().slice(0, 200);
          const tokens = [...new Set(rawQuery.toLowerCase().split(/\s+/).filter(Boolean))].slice(0, 8);
          const allSessions = [...sessions.values()];
          const resolvedInfos = await Promise.all(allSessions.map(sessionInfoWithGit));

          const hits: SearchHitPayload[] = [];
          for (let index = allSessions.length - 1; index >= 0; index -= 1) {
            const session = allSessions[index];
            const info = resolvedInfos[index];
            const titleText = collapseWhitespace(
              [info.name, info.label, info.provider, info.repoName, info.worktree, basename(info.cwd), info.cwd]
                .filter(Boolean)
                .join(' '),
            );
            const titleLower = titleText.toLowerCase();

            let latestSnippet: string | undefined;
            const entryRecords: { entryId?: string; role: SearchMatchItem['role']; text: string }[] = [];

            if (session.kind === 'chat') {
              const exportedEntries = session.chat.exportState().entries ?? [];
              for (let entryIdx = exportedEntries.length - 1; entryIdx >= 0; entryIdx -= 1) {
                const entry = exportedEntries[entryIdx];
                if (entry.role === 'notice' && SEARCH_AUTH_NOTICE_RE.test(entry.text)) continue;
                const role: SearchMatchItem['role'] = entry.channel === 'command' ? 'command' : entry.role;
                const combined = [
                  entry.text,
                  entry.detail,
                  entry.activity?.target,
                  entry.activity?.query,
                  ...(entry.activity?.results?.flatMap((r) => [r.title, r.domain]) ?? []),
                ]
                  .filter(Boolean)
                  .join(' ');
                const clean = collapseWhitespace(combined);
                if (!clean) continue;
                if (!latestSnippet && (role === 'assistant' || role === 'user')) {
                  latestSnippet = buildSnippet(entry.text || clean, [], 96);
                }
                entryRecords.push({ entryId: entry.id, role, text: clean });
              }
              if (!latestSnippet && entryRecords.length > 0) {
                latestSnippet = buildSnippet(entryRecords[0].text, [], 96);
              }
            } else {
              const stripped = stripVTControlCharacters(session.output);
              const lines = stripped.split(/\r?\n/).map(collapseWhitespace).filter(Boolean);
              for (let lineIdx = lines.length - 1; lineIdx >= 0; lineIdx -= 1) {
                entryRecords.push({ role: 'terminal', text: lines[lineIdx] });
              }
              if (lines.length > 0) {
                latestSnippet = buildSnippet(lines[lines.length - 1], [], 96);
              }
            }

            if (tokens.length === 0) {
              const openBoost = !info.closed ? 500 : 0;
              const runningBoost = info.status === 'running' ? 200 : 0;
              hits.push({
                session: info,
                matchedTitle: false,
                matchedContent: false,
                matchCount: 0,
                matches: [],
                ...(latestSnippet ? { latestSnippet } : {}),
                score: openBoost + runningBoost + index,
              });
              continue;
            }

            const matchedTitle = tokens.every((token) => titleLower.includes(token));
            const exactMatches: SearchMatchItem[] = [];
            const partialMatches: SearchMatchItem[] = [];
            let totalContentMatches = 0;
            const seenTokens = new Set<string>(tokens.filter((token) => titleLower.includes(token)));

            for (const record of entryRecords) {
              const lower = record.text.toLowerCase();
              const hitTokens = tokens.filter((token) => lower.includes(token));
              if (hitTokens.length === 0) continue;
              for (const token of hitTokens) seenTokens.add(token);
              if (hitTokens.length === tokens.length) {
                totalContentMatches += 1;
                if (exactMatches.length < 4) {
                  exactMatches.push({
                    ...(record.entryId ? { entryId: record.entryId } : {}),
                    role: record.role,
                    snippet: buildSnippet(record.text, tokens),
                  });
                }
              } else if (partialMatches.length < 4) {
                partialMatches.push({
                  ...(record.entryId ? { entryId: record.entryId } : {}),
                  role: record.role,
                  snippet: buildSnippet(record.text, hitTokens),
                });
              }
            }

            const allTokensFound = seenTokens.size === tokens.length;
            const matchedContent = totalContentMatches > 0 || (allTokensFound && partialMatches.length > 0);
            if (!matchedTitle && !matchedContent) continue;

            const chosenMatches = exactMatches.length > 0 ? exactMatches : partialMatches;
            const displayName = (info.name || basename(info.cwd)).toLowerCase();
            const qLower = rawQuery.toLowerCase();
            let score = 0;
            if (displayName === qLower) score += 10_000;
            else if (displayName.startsWith(qLower)) score += 4000;
            if (matchedTitle) score += 1500;
            if (totalContentMatches > 0) score += 800 + Math.min(totalContentMatches, 20) * 40;
            else if (matchedContent) score += 300;
            if (!info.closed) score += 80;
            if (info.status === 'running') score += 40;

            hits.push({
              session: info,
              matchedTitle,
              matchedContent,
              matchCount: totalContentMatches || chosenMatches.length,
              matches: chosenMatches,
              ...(latestSnippet ? { latestSnippet } : {}),
              score,
            });
          }

          hits.sort((a, b) => b.score - a.score);
          const payload = hits.slice(0, 60).map(({ score: _score, ...rest }) => rest);
          return sendJson(response, { query: rawQuery, hits: payload });
        }
        if (url.pathname === '/api/agent-sessions' && request.method === 'POST') {
          const body = await readJson(request);
          const provider = (await installedProviders()).find((item) => item.id === body.provider);
          if (!provider?.path) throw new Error('This CLI agent is not installed or is no longer available.');
          if (typeof body.cwd !== 'string' || !isAbsolute(body.cwd)) throw new Error('Choose an absolute working directory.');
          const cwd = await realpath(body.cwd);
          if (!(await stat(cwd)).isDirectory()) throw new Error('Select a working directory.');
          const customName = typeof body.name === 'string' ? body.name.trim().slice(0, 120) : '';
          const initialPrompt = typeof body.initialPrompt === 'string' ? body.initialPrompt.trim() : '';
          if (initialPrompt.length > 12_000) throw new Error('Enter a prompt of up to 12,000 characters.');
          const info: SessionInfo = {
            id: randomUUID(),
            provider: provider.id,
            label: provider.label,
            ...(customName ? { name: customName } : {}),
            cwd,
            status: 'running',
          };
          if (provider.id !== 'terminal') {
            const session = createChatForSession(provider.id, provider.label, provider.path, cwd, info);
            sessions.set(info.id, session);
            if (initialPrompt) {
              if (provider.id === 'codex') session.chat.prepare();
              void Promise.resolve(session.chat.send(initialPrompt)).catch(() => {});
            } else {
              session.chat.prepare();
            }
            await persistNow();
            return sendJson(response, await sessionInfoWithGit(session), 201);
          }
          const session: TerminalSession = { kind: 'terminal', info, terminal: null, output: '', clients: new Set() };
          sessions.set(info.id, session);
          attachTerminal(session, provider.path, size(body.cols, 80, 320), size(body.rows, 24, 200));
          await persistNow();
          return sendJson(response, await sessionInfoWithGit(session), 201);
        }
        const [, , , id, action] = url.pathname.split('/');
        const session = sessions.get(id);
        if (!session) return sendJson(response, { error: 'Session no longer available.' }, 404);
        if (session.kind === 'chat' && action === 'models') {
          if (session.info.status === 'stopping') return sendJson(response, { error: 'This session is stopping.' }, 409);
          if (request.method === 'GET') {
            if (session.info.status === 'exited') await resumeSession(session);
            return sendJson(response, await session.chat.getModels());
          }
          if (request.method === 'POST') {
            const selection = await readJson(request);
            if (session.info.status === 'exited') await resumeSession(session);
            if (session.info.status !== 'running') return sendJson(response, { error: 'This session has ended.' }, 409);
            await session.chat.setModel(selection);
            schedulePersist();
            return sendJson(response, { ok: true });
          }
        }
        if (session.kind === 'chat' && request.method === 'POST') {
          if (action === 'prompt') {
            const { prompt } = await readJson(request);
            if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 12_000) {
              return sendJson(response, { error: 'Enter a prompt of up to 12,000 characters.' }, 400);
            }
            if (session.info.status === 'stopping') return sendJson(response, { error: 'This session is stopping.' }, 409);
            if (session.info.status === 'exited') await resumeSession(session);
            await session.chat.send(prompt);
            schedulePersist();
            return sendJson(response, { ok: true }, 202);
          }
          if (action === 'interrupt' && session.info.status === 'running') {
            await session.chat.interrupt();
            return sendJson(response, { ok: true });
          }
          if (action === 'permission' && session.info.status === 'running') {
            const { id, option } = await readJson(request);
            await session.chat.decide(id, option);
            schedulePersist();
            return sendJson(response, { ok: true });
          }
        }
        if (action === 'rename' && request.method === 'POST') {
          const { name } = await readJson(request);
          if (typeof name !== 'string') throw new Error('Enter a session name.');
          const trimmed = name.trim().slice(0, 120);
          if (trimmed) session.info.name = trimmed;
          else delete session.info.name;
          await persistNow();
          return sendJson(response, sessionInfo(session));
        }
        if (action === 'stop' && request.method === 'POST') {
          if (session.kind === 'chat') {
            session.info.status = 'exited';
            session.chat.dispose();
            await persistNow();
            return sendJson(response, sessionInfo(session));
          }
          if (session.info.status === 'running') {
            session.info.status = 'stopping';
            try { session.terminal?.kill(); } catch { session.info.status = 'exited'; }
            broadcast(session, { type: 'status', status: session.info.status });
            await persistNow();
          }
          return sendJson(response, sessionInfo(session));
        }
        if (action === 'close' && request.method === 'POST') {
          if (session.kind === 'chat') {
            if (session.info.status !== 'exited') {
              session.info.status = 'exited';
              session.chat.dispose();
            }
          } else if (session.info.status === 'running') {
            session.info.status = 'stopping';
            try { session.terminal?.kill(); } catch { session.info.status = 'exited'; }
            broadcast(session, { type: 'status', status: session.info.status });
          }
          session.info.closed = true;
          await persistNow();
          return sendJson(response, sessionInfo(session));
        }
        if (action === 'open' && request.method === 'POST') {
          session.info.closed = false;
          await persistNow();
          return sendJson(response, sessionInfo(session));
        }
        if (action === 'resume' && request.method === 'POST') {
          await resumeSession(session);
          return sendJson(response, sessionInfo(session));
        }
        if (!action && request.method === 'DELETE') {
          if (session.kind === 'chat') {
            session.info.status = 'exited';
            session.chat.dispose();
          } else if (session.info.status !== 'exited') {
            try { session.terminal?.kill(); } catch { /* Already exited. */ }
          }
          for (const client of session.clients) client.close();
          sessions.delete(id);
          await persistNow();
          return sendJson(response, { ok: true });
        }
        return sendJson(response, { error: 'Unknown session operation.' }, 404);
      } catch (error) {
        return sendJson(response, { error: error instanceof Error ? error.message : 'Session operation failed.' }, 400);
      }
    });

    server.httpServer?.on('upgrade', async (request, socket, head) => {
      const url = new URL(request.url ?? '/', 'http://localhost');
      if (url.pathname !== '/api/agent-terminal' && url.pathname !== '/api/agent-chat') return;
      if (!isLoopbackRequest(request) || !isSameOrigin(request)) {
        socket.destroy(); return;
      }
      await ready;
      const session = sessions.get(url.searchParams.get('id') ?? '');
      if (!session || url.pathname !== `/api/agent-${session.kind}`) { socket.destroy(); return; }
      socketServer.handleUpgrade(request, socket, head, (client) => {
        session.clients.add(client);
        client.on('close', () => session.clients.delete(client));
        client.on('error', () => session.clients.delete(client));
        if (session.kind === 'chat') {
          client.send(JSON.stringify(session.chat.snapshot()));
          return;
        }
        client.send(JSON.stringify({ type: 'output', data: session.output }));
        client.send(JSON.stringify({ type: 'status', status: session.info.status, exitCode: session.info.exitCode }));
        client.on('message', (raw) => {
          if (session.info.status !== 'running') return;
          try {
            const message = JSON.parse(raw.toString());
            if (message.type === 'input' && typeof message.data === 'string') session.terminal?.write(message.data);
            if (message.type === 'resize') session.terminal?.resize(size(message.cols, 80, 320), size(message.rows, 24, 200));
          } catch { /* Ignore malformed messages or a terminal that has just exited. */ }
        });
      });
    });
    server.httpServer?.once('close', () => {
      flushPersistSync();
      for (const session of sessions.values()) {
        if (session.kind === 'chat') session.chat.dispose();
        else if (session.info.status !== 'exited') { try { session.terminal?.kill(); } catch { /* Already exited. */ } }
        for (const client of session.clients) client.close();
      }
      socketServer.close();
      sessions.clear();
    });
  }
  return { name: 'swe-agent-sessions', configureServer: configure, configurePreviewServer: configure };
}
