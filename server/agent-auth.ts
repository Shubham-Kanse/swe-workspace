import { isWorkspaceRequest } from './local-http.ts';
import { execFile, spawn as spawnChild } from 'node:child_process';
import { constants } from 'node:fs';
import { access, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { promisify, stripVTControlCharacters } from 'node:util';
import { spawn as spawnPty, type IPty } from 'node-pty';
import type { Plugin, PreviewServer, ViteDevServer } from 'vite';

const run = promisify(execFile);
const searchPath = [
  ...new Set(
    [
      ...(process.env.PATH ?? '').split(delimiter),
      join(homedir(), '.local', 'bin'),
      join(homedir(), '.bun', 'bin'),
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/usr/bin',
      '/bin',
    ].filter(Boolean),
  ),
];

export type AuthProviderId = 'codex' | 'claude' | 'kiro' | 'cursor' | 'opencode';

export interface AuthModeOption {
  id: string;
  label: string;
  description?: string;
}

export interface AuthFlowState {
  state: 'running' | 'success' | 'error' | 'cancelled';
  mode: string;
  url?: string;
  code?: string;
  message?: string;
  startedAt: number;
  finishedAt?: number;
}

export interface AgentAuthStatus {
  provider: AuthProviderId;
  label: string;
  installed: boolean;
  loggedIn: boolean;
  supportsAuth: boolean;
  account?: string;
  method?: string;
  plan?: string;
  modes: AuthModeOption[];
  flow?: AuthFlowState;
  updatedAt: number;
}

interface ProviderDefinition {
  id: AuthProviderId;
  label: string;
  bin: string;
  modes: AuthModeOption[];
}

const PROVIDERS: ProviderDefinition[] = [
  {
    id: 'codex',
    label: 'Codex',
    bin: 'codex',
    modes: [
      { id: 'browser', label: 'Browser', description: 'Sign in with ChatGPT in your browser' },
      { id: 'device', label: 'Device code', description: 'Enter a one-time code in your browser' },
      { id: 'apiKey', label: 'API key', description: 'Use an OpenAI API key' },
    ],
  },
  {
    id: 'claude',
    label: 'Claude Code',
    bin: 'claude',
    modes: [
      { id: 'claudeai', label: 'Claude account', description: 'Sign in with your Claude subscription' },
      { id: 'console', label: 'Anthropic Console', description: 'Sign in with API billing' },
      { id: 'sso', label: 'SSO', description: 'Enterprise single sign-on' },
    ],
  },
  {
    id: 'kiro',
    label: 'Kiro',
    bin: 'kiro-cli',
    modes: [
      { id: 'free', label: 'Free', description: 'Builder ID, Google, or GitHub' },
      { id: 'device', label: 'Device code', description: 'Confirm a device code in browser' },
      { id: 'pro', label: 'Pro (SSO)', description: 'IAM Identity Center' },
    ],
  },
  {
    id: 'cursor',
    label: 'Cursor',
    bin: 'cursor-agent',
    modes: [],
  },
  {
    id: 'opencode',
    label: 'OpenCode',
    bin: 'opencode',
    modes: [],
  },
];

function agentEnv(): NodeJS.ProcessEnv {
  return { ...process.env, PATH: searchPath.join(delimiter) };
}

async function findExecutable(name: string, env: NodeJS.ProcessEnv): Promise<string | null> {
  const pathList = (env.PATH ?? '').split(delimiter).filter(Boolean);
  const dirs = isAbsolute(name) ? [''] : pathList;
  for (const dir of dirs) {
    const candidate = isAbsolute(name) ? name : join(dir, name);
    try {
      await access(candidate, constants.X_OK);
      if ((await stat(candidate)).isFile()) return candidate;
    } catch {
      // Keep scanning PATH entries.
    }
  }
  return null;
}

function sendJson(response: ServerResponse, data: unknown, status = 200) {
  response.statusCode = status;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.end(JSON.stringify(data));
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  let body = '';
  request.setEncoding('utf8');
  for await (const chunk of request) {
    body += chunk;
    if (body.length > 32_000) throw new Error('Request is too large.');
  }
  if (!body.trim()) return {};
  const parsed = JSON.parse(body);
  return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
}

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  try {
    const parts = token.split('.');
    if (parts.length < 2) return null;
    const raw = Buffer.from(parts[1], 'base64url').toString('utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function readCodexAuth(binaryPath: string, env: NodeJS.ProcessEnv): Promise<Pick<AgentAuthStatus, 'loggedIn' | 'account' | 'method' | 'plan'>> {
  let loggedIn = false;
  let method: string | undefined;

  try {
    const { stdout, stderr } = await run(binaryPath, ['login', 'status'], { env, timeout: 4000 });
    const text = stripVTControlCharacters(`${stdout}\n${stderr}`).trim();
    if (text && !/not logged in|logged out/i.test(text)) {
      loggedIn = /logged in/i.test(text);
      const match = /logged in using\s+(.+)/i.exec(text);
      if (match) method = match[1].trim();
    }
  } catch (error) {
    const err = error as { stdout?: string; stderr?: string } | null;
    const text = stripVTControlCharacters(`${err?.stdout ?? ''}\n${err?.stderr ?? ''}`).trim();
    loggedIn = /logged in/i.test(text) && !/not logged in|logged out/i.test(text);
  }

  let account: string | undefined;
  let plan: string | undefined;
  try {
    const raw = await readFile(join(homedir(), '.codex', 'auth.json'), 'utf8');
    const data = JSON.parse(raw) as Record<string, unknown>;
    const authMode = typeof data.auth_mode === 'string' ? data.auth_mode : undefined;
    if (!method && authMode) method = authMode === 'chatgpt' ? 'ChatGPT' : authMode;
    if (typeof data.OPENAI_API_KEY === 'string' && data.OPENAI_API_KEY && !loggedIn) {
      loggedIn = true;
      method = 'API key';
    }
    const tokens = data.tokens && typeof data.tokens === 'object' ? (data.tokens as Record<string, unknown>) : undefined;
    if (typeof tokens?.id_token === 'string') {
      const payload = decodeJwtPayload(tokens.id_token);
      if (typeof payload?.email === 'string') account = payload.email;
      const authMeta = payload?.['https://api.openai.com/auth'];
      if (authMeta && typeof authMeta === 'object' && typeof (authMeta as Record<string, unknown>).chatgpt_plan_type === 'string') {
        const rawPlan = String((authMeta as Record<string, unknown>).chatgpt_plan_type);
        plan = rawPlan.charAt(0).toUpperCase() + rawPlan.slice(1);
      }
    }
  } catch {
    // ~/.codex/auth.json is optional.
  }

  return { loggedIn, account, method, plan };
}

async function readClaudeAuth(binaryPath: string, env: NodeJS.ProcessEnv): Promise<Pick<AgentAuthStatus, 'loggedIn' | 'account' | 'method' | 'plan'>> {
  let raw = '';
  try {
    const { stdout } = await run(binaryPath, ['auth', 'status', '--json'], { env, timeout: 4000 });
    raw = stdout;
  } catch (error) {
    const err = error as { stdout?: string } | null;
    raw = err?.stdout ?? '';
  }
  try {
    const data = JSON.parse(raw || '{}') as {
      loggedIn?: boolean;
      authMethod?: string;
      email?: string;
      orgName?: string;
      subscriptionType?: string;
    };
    const loggedIn = Boolean(data.loggedIn);
    const plan = data.subscriptionType
      ? data.subscriptionType.charAt(0).toUpperCase() + data.subscriptionType.slice(1)
      : undefined;
    const method =
      data.authMethod && data.authMethod !== 'none'
        ? data.authMethod === 'claudeai'
          ? 'Claude account'
          : data.authMethod.charAt(0).toUpperCase() + data.authMethod.slice(1)
        : undefined;
    return {
      loggedIn,
      account: loggedIn ? data.email || data.orgName || undefined : undefined,
      method: loggedIn ? method : undefined,
      plan: loggedIn ? plan : undefined,
    };
  } catch {
    return { loggedIn: false };
  }
}

async function readKiroAuth(binaryPath: string, env: NodeJS.ProcessEnv): Promise<Pick<AgentAuthStatus, 'loggedIn' | 'account' | 'method' | 'plan'>> {
  let text = '';
  try {
    const { stdout, stderr } = await run(binaryPath, ['whoami'], { env, timeout: 4000 });
    text = stripVTControlCharacters(`${stdout}\n${stderr}`).trim();
  } catch (error) {
    const err = error as { stdout?: string; stderr?: string } | null;
    text = stripVTControlCharacters(`${err?.stdout ?? ''}\n${err?.stderr ?? ''}`).trim();
  }
  const loggedIn = Boolean(text) && !/not logged in/i.test(text);
  const email = /^email:\s*(.+)$/im.exec(text)?.[1]?.trim();
  const firstLine = text.split('\n').map((line) => line.trim()).find(Boolean);
  return {
    loggedIn,
    account: loggedIn ? email || firstLine : undefined,
    method: loggedIn
      ? /google/i.test(text)
        ? 'Google'
        : /github/i.test(text)
          ? 'GitHub'
          : /builder/i.test(text)
            ? 'Builder ID'
            : /identity|sso|idc/i.test(text)
              ? 'Identity Center'
              : undefined
      : undefined,
  };
}

/** Extract OAuth verification URLs and one-time device codes from interactive CLI output. */
function parseFlowOutput(rawOutput: string): { url?: string; code?: string; message?: string } {
  const clean = stripVTControlCharacters(rawOutput).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const urls = [...clean.matchAll(/https?:\/\/[^\s"'<>)\]]+/gi)]
    .map((m) => m[0].replace(/[.,;:!?]+$/, ''));
  const url = urls.find((candidate) => !/^https?:\/\/(?:localhost|127\.0\.0\.1)(?::|\/|$)/i.test(candidate)) ?? urls[0];
  const codeMatch =
    /(?:^|\n)\s*Code:\s*([A-Z0-9]{3,}(?:-[A-Z0-9]{3,})+)/im.exec(clean) ??
    /enter(?:\s+the)?\s+code[:\s]+([A-Z0-9]{3,}(?:-[A-Z0-9]{3,})+)/i.exec(clean);
  const lines = clean
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !/^https?:\/\//i.test(line));
  const message = lines.at(-1)?.slice(0, 240);
  return { url, code: codeMatch?.[1], message };
}

interface ActiveFlow {
  provider: AuthProviderId;
  pty?: IPty;
  timer?: ReturnType<typeof setTimeout>;
  state: AuthFlowState;
  rawOutput: string;
}

export function agentAuth(onAuthChanged?: () => void): Plugin {
  const flows = new Map<AuthProviderId, ActiveFlow>();

  function cancelFlow(provider: AuthProviderId, nextState: 'cancelled' | 'error' = 'cancelled', message?: string) {
    const active = flows.get(provider);
    if (!active) return;
    if (active.timer) clearTimeout(active.timer);
    if (active.pty) {
      try {
        active.pty.kill();
      } catch {
        // Process already exited.
      }
      active.pty = undefined;
    }
    if (active.state.state === 'running') {
      active.state = {
        ...active.state,
        state: nextState,
        message: message ?? (nextState === 'cancelled' ? 'Sign-in cancelled.' : active.state.message),
        finishedAt: Date.now(),
      };
    }
  }

  async function collectProviderStatus(def: ProviderDefinition, env: NodeJS.ProcessEnv): Promise<AgentAuthStatus> {
    const binaryPath = await findExecutable(def.bin, env);
    const activeFlow = flows.get(def.id)?.state;
    if (!binaryPath) {
      return {
        provider: def.id,
        label: def.label,
        installed: false,
        loggedIn: false,
        supportsAuth: false,
        modes: def.modes,
        flow: activeFlow,
        updatedAt: Date.now(),
      };
    }

    if (def.id === 'codex') {
      const auth = await readCodexAuth(binaryPath, env);
      return { provider: def.id, label: def.label, installed: true, supportsAuth: true, modes: def.modes, flow: activeFlow, ...auth, updatedAt: Date.now() };
    }
    if (def.id === 'claude') {
      const auth = await readClaudeAuth(binaryPath, env);
      return { provider: def.id, label: def.label, installed: true, supportsAuth: true, modes: def.modes, flow: activeFlow, ...auth, updatedAt: Date.now() };
    }
    if (def.id === 'kiro') {
      const auth = await readKiroAuth(binaryPath, env);
      return { provider: def.id, label: def.label, installed: true, supportsAuth: true, modes: def.modes, flow: activeFlow, ...auth, updatedAt: Date.now() };
    }

    return {
      provider: def.id,
      label: def.label,
      installed: true,
      loggedIn: true,
      supportsAuth: false,
      modes: [],
      flow: activeFlow,
      updatedAt: Date.now(),
    };
  }

  async function collectAll(): Promise<{ providers: AgentAuthStatus[]; updatedAt: number }> {
    const env = agentEnv();
    const list = await Promise.all(PROVIDERS.map((def) => collectProviderStatus(def, env)));
    return { providers: list.filter((item) => item.installed), updatedAt: Date.now() };
  }

  async function startLogin(body: Record<string, unknown>): Promise<AgentAuthStatus> {
    const providerId = String(body.provider ?? '') as AuthProviderId;
    const def = PROVIDERS.find((item) => item.id === providerId);
    if (!def || !def.modes.length) {
      throw new Error('This agent does not support interactive sign-in here.');
    }
    const env = agentEnv();
    const binaryPath = await findExecutable(def.bin, env);
    if (!binaryPath) throw new Error(`${def.label} CLI is not installed.`);

    cancelFlow(providerId, 'cancelled');

    const mode = typeof body.mode === 'string' && def.modes.some((item) => item.id === body.mode)
      ? body.mode
      : def.modes[0].id;

    // Handle Codex API key synchronously via stdin so no secret touches CLI args or PTY scrollback.
    if (providerId === 'codex' && mode === 'apiKey') {
      const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
      if (!apiKey) throw new Error('Enter your OpenAI API key.');
      await new Promise<void>((resolve, reject) => {
        const child = spawnChild(binaryPath, ['login', '--with-api-key'], { env });
        let stderr = '';
        child.stderr.on('data', (chunk: Buffer) => {
          stderr = (stderr + chunk.toString('utf8')).slice(-2000);
        });
        child.on('error', reject);
        child.on('close', (code) => {
          if (code === 0) resolve();
          else reject(new Error(stripVTControlCharacters(stderr).trim() || 'Codex could not save the API key.'));
        });
        child.stdin.end(`${apiKey}\n`);
      });
      onAuthChanged?.();
      const status = await collectProviderStatus(def, env);
      flows.set(providerId, {
        provider: providerId,
        rawOutput: '',
        state: { state: status.loggedIn ? 'success' : 'error', mode, message: status.loggedIn ? 'Signed in with API key.' : 'Sign-in did not complete.', startedAt: Date.now(), finishedAt: Date.now() },
      });
      return collectProviderStatus(def, env);
    }

    let args: string[];
    if (providerId === 'codex') {
      args = mode === 'device' ? ['login', '--device-auth'] : ['login'];
    } else if (providerId === 'claude') {
      const email = typeof body.email === 'string' ? body.email.trim() : '';
      args = ['auth', 'login'];
      if (mode === 'console') args.push('--console');
      else if (mode === 'sso') args.push('--sso');
      else args.push('--claudeai');
      if (email) args.push('--email', email);
    } else {
      const identityProvider = typeof body.identityProvider === 'string' ? body.identityProvider.trim() : '';
      const region = typeof body.region === 'string' ? body.region.trim() : '';
      args = ['login'];
      if (mode === 'pro') {
        args.push('--license', 'pro');
        if (identityProvider) args.push('--identity-provider', identityProvider);
        if (region) args.push('--region', region);
      } else {
        args.push('--license', 'free');
        if (mode === 'device') args.push('--use-device-flow');
      }
    }

    const active: ActiveFlow = {
      provider: providerId,
      rawOutput: '',
      state: {
        state: 'running',
        mode,
        message: mode === 'device' ? 'Starting device sign-in…' : 'Opening browser sign-in…',
        startedAt: Date.now(),
      },
    };
    flows.set(providerId, active);

    const term = spawnPty(binaryPath, args, {
      name: 'xterm-256color',
      cols: 120,
      rows: 24,
      env: { ...env, TERM: 'xterm-256color' },
    });
    active.pty = term;

    active.timer = setTimeout(() => {
      if (flows.get(providerId) === active && active.state.state === 'running') {
        cancelFlow(providerId, 'error', 'Sign-in timed out. Try again.');
      }
    }, 3 * 60_000);
    active.timer.unref();

    term.onData((chunk) => {
      if (flows.get(providerId) !== active) return;
      active.rawOutput = (active.rawOutput + chunk).slice(-16_000);
      const parsed = parseFlowOutput(active.rawOutput);
      active.state = {
        ...active.state,
        url: parsed.url ?? active.state.url,
        code: parsed.code ?? active.state.code,
        message: parsed.message ?? active.state.message,
      };
    });

    term.onExit(({ exitCode }) => {
      if (flows.get(providerId) !== active) return;
      if (active.timer) clearTimeout(active.timer);
      active.pty = undefined;
      if (active.state.state !== 'running') return;
      const parsed = parseFlowOutput(active.rawOutput);
      if (exitCode === 0) {
        active.state = {
          ...active.state,
          state: 'success',
          message: `Signed in to ${def.label}.`,
          finishedAt: Date.now(),
        };
        onAuthChanged?.();
      } else {
        active.state = {
          ...active.state,
          state: 'error',
          message: parsed.message || `${def.label} sign-in did not complete.`,
          finishedAt: Date.now(),
        };
      }
    });

    // Wait briefly so quick initial device codes/URLs are captured in the first response.
    await new Promise((resolve) => setTimeout(resolve, 650));
    return collectProviderStatus(def, env);
  }

  async function logoutProvider(providerId: AuthProviderId): Promise<AgentAuthStatus> {
    const def = PROVIDERS.find((item) => item.id === providerId);
    if (!def || !def.modes.length) throw new Error('This agent does not support signing out here.');
    const env = agentEnv();
    const binaryPath = await findExecutable(def.bin, env);
    if (!binaryPath) throw new Error(`${def.label} CLI is not installed.`);

    cancelFlow(providerId, 'cancelled');
    flows.delete(providerId);

    const args = providerId === 'claude' ? ['auth', 'logout'] : ['logout'];
    try {
      await run(binaryPath, args, { env, timeout: 10_000 });
    } catch (error) {
      const err = error as { stderr?: string; stdout?: string; message?: string } | null;
      const msg = stripVTControlCharacters(err?.stderr || err?.stdout || err?.message || '').trim();
      if (!/not logged in|already logged out/i.test(msg)) {
        throw new Error(msg || `Could not sign out of ${def.label}.`);
      }
    }
    onAuthChanged?.();
    return collectProviderStatus(def, env);
  }

  function register(server: ViteDevServer | PreviewServer) {
    server.httpServer?.once('close', () => {
      for (const provider of flows.keys()) cancelFlow(provider, 'cancelled');
    });

    server.middlewares.use('/api/agent-auth', async (request, response, next) => {
      if (!isWorkspaceRequest(request, 'agent-auth')) {
        sendJson(response, { error: 'Forbidden' }, 403);
        return;
      }

      const url = new URL(request.url ?? '/', 'http://localhost');

      try {
        if (request.method === 'GET' && url.pathname === '/') {
          sendJson(response, await collectAll());
          return;
        }
        if (request.method === 'POST' && url.pathname === '/login') {
          const body = await readJson(request);
          sendJson(response, await startLogin(body));
          return;
        }
        if (request.method === 'POST' && url.pathname === '/cancel') {
          const body = await readJson(request);
          const providerId = String(body.provider ?? '') as AuthProviderId;
          cancelFlow(providerId, 'cancelled');
          const def = PROVIDERS.find((item) => item.id === providerId);
          sendJson(response, def ? await collectProviderStatus(def, agentEnv()) : { ok: true });
          return;
        }
        if (request.method === 'POST' && url.pathname === '/logout') {
          const body = await readJson(request);
          const providerId = String(body.provider ?? '') as AuthProviderId;
          sendJson(response, await logoutProvider(providerId));
          return;
        }
        next();
      } catch (error) {
        sendJson(response, { error: error instanceof Error ? error.message : 'Agent authentication failed.' }, 400);
      }
    });
  }

  return {
    name: 'agent-auth',
    configureServer: register,
    configurePreviewServer: register,
  };
}
