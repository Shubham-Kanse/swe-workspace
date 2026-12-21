import { isWorkspaceRequest } from './local-http.ts';
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, readdir, readFile, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { Plugin, PreviewServer, ViteDevServer } from 'vite';
import { connectAgentRpc } from './agent-rpc.ts';

const run = promisify(execFile);

export type UsageProviderId = 'codex' | 'claude' | 'kiro' | 'cursor' | 'opencode';

export interface UsageWindowSummary {
  id: string;
  label: string;
  usedPercent: number;
  remainingPercent: number;
  windowMinutes: number | null;
  resetsAt: number | null;
}

export interface UsageMetricRow {
  label: string;
  value: string;
}

export interface AgentUsageSummary {
  provider: UsageProviderId;
  label: string;
  installed: boolean;
  configured: boolean;
  statusLabel: string;
  plan?: string;
  account?: string;
  percent: number | null;
  windows: UsageWindowSummary[];
  metrics: UsageMetricRow[];
  note?: string;
  updatedAt: number;
}

interface CodexRateLimitWindow {
  usedPercent?: number;
  windowDurationMins?: number | null;
  resetsAt?: number | null;
}

interface CodexCreditsSnapshot {
  hasCredits?: boolean;
  unlimited?: boolean;
  balance?: string | null;
}

interface CodexRateLimitSnapshot {
  limitId?: string | null;
  limitName?: string | null;
  primary?: CodexRateLimitWindow | null;
  secondary?: CodexRateLimitWindow | null;
  credits?: CodexCreditsSnapshot | null;
  planType?: string | null;
  rateLimitReachedType?: string | null;
}

interface CodexRateLimitsResponse {
  ordinaryUsageAllowed?: boolean;
  rateLimits?: CodexRateLimitSnapshot | null;
  rateLimitsByLimitId?: Record<string, CodexRateLimitSnapshot> | null;
}

const CACHE_TTL_MS = 10_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;

const PROVIDER_META: Array<{ id: UsageProviderId; label: string; bin: string }> = [
  { id: 'codex', label: 'Codex', bin: 'codex' },
  { id: 'claude', label: 'Claude Code', bin: 'claude' },
  { id: 'kiro', label: 'Kiro', bin: 'kiro-cli' },
  { id: 'cursor', label: 'Cursor', bin: 'cursor-agent' },
  { id: 'opencode', label: 'OpenCode', bin: 'opencode' },
];

function agentEnv(): NodeJS.ProcessEnv {
  const home = homedir();
  const extra = [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    join(home, '.local', 'bin'),
    join(home, '.opencode', 'bin'),
    join(home, '.cursor', 'bin'),
    join(home, '.npm-global', 'bin'),
  ];
  const current = (process.env.PATH ?? '').split(':').filter(Boolean);
  return {
    ...process.env,
    PATH: [...new Set([...extra, ...current])].join(':'),
  };
}

async function findExecutable(bin: string, env: NodeJS.ProcessEnv): Promise<string | null> {
  const dirs = (env.PATH ?? '').split(':').filter(Boolean);
  for (const dir of dirs) {
    const candidate = join(dir, bin);
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Keep scanning PATH entries.
    }
  }
  return null;
}

function sendJson(response: ServerResponse, data: unknown, status = 200) {
  response.statusCode = status;
  response.setHeader('Content-Type', 'application/json');
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.end(JSON.stringify(data));
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function titleCase(value: string): string {
  return value
    .trim()
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function formatCompactCount(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0';
  if (value >= 1_000_000) {
    const scaled = value / 1_000_000;
    return `${scaled >= 10 ? Math.round(scaled) : scaled.toFixed(1).replace(/\.0$/, '')}M`;
  }
  if (value >= 1_000) {
    const scaled = value / 1_000;
    return `${scaled >= 100 ? Math.round(scaled) : scaled.toFixed(1).replace(/\.0$/, '')}K`;
  }
  return String(Math.round(value));
}

function formatWindowLabel(minutes: number | null | undefined, fallback: string): string {
  if (!minutes || !Number.isFinite(minutes)) return fallback;
  if (minutes === 300) return '5-hour limit';
  if (minutes === 1440) return 'Daily limit';
  if (minutes === 10080) return 'Weekly limit';
  if (minutes % 1440 === 0) return `${minutes / 1440}-day limit`;
  if (minutes % 60 === 0) return `${minutes / 60}-hour limit`;
  return `${minutes}m limit`;
}

function normalizeEpochSeconds(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 1e12 ? Math.round(value / 1000) : Math.round(value);
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return Math.round(parsed / 1000);
  }
  return null;
}

const invalidators = new Set<() => void>();

export function invalidateAgentUsage() {
  for (const fn of invalidators) fn();
}

async function readCodexAuthSignature(): Promise<string> {
  try {
    const info = await stat(join(homedir(), '.codex', 'auth.json'));
    return `${info.mtimeMs}:${info.size}`;
  } catch {
    return 'missing';
  }
}

class CodexUsageTracker {
  private rpc: ReturnType<typeof connectAgentRpc> | null = null;
  private initPromise: Promise<void> | null = null;
  private binaryPath: string | null = null;
  private latestSnapshot: CodexRateLimitsResponse | null = null;
  private latestUpdatedAt = 0;
  private authSignature: string | null = null;

  close() {
    this.rpc?.close();
    this.rpc = null;
    this.initPromise = null;
  }

  invalidate() {
    this.close();
    this.latestSnapshot = null;
    this.latestUpdatedAt = 0;
    this.authSignature = null;
  }

  private async ensureConnected(binaryPath: string, env: NodeJS.ProcessEnv) {
    if (this.rpc && this.binaryPath === binaryPath && this.initPromise) {
      await this.initPromise;
      return this.rpc;
    }

    this.close();
    this.binaryPath = binaryPath;

    const rpc = connectAgentRpc(
      binaryPath,
      ['app-server', '--listen', 'stdio://'],
      homedir(),
      env,
      (message) => {
        if (message.method === 'account/rateLimits/updated' && message.params) {
          const params = message.params as CodexRateLimitsResponse | CodexRateLimitSnapshot;
          if ('rateLimits' in params) {
            this.latestSnapshot = {
              ...this.latestSnapshot,
              ...params,
            };
          } else if ('primary' in params || 'secondary' in params || 'planType' in params) {
            this.latestSnapshot = {
              ...this.latestSnapshot,
              rateLimits: params,
            };
          }
          this.latestUpdatedAt = Date.now();
        }
      },
      () => {
        if (this.rpc === rpc) {
          this.rpc = null;
          this.initPromise = null;
        }
      },
    );

    this.rpc = rpc;
    this.initPromise = (async () => {
      try {
        await rpc.request('initialize', {
          clientInfo: {
            name: 'swe-workspace-usage',
            title: 'SWE Workspace Usage',
            version: '0.1.0',
          },
          capabilities: {},
        });
        rpc.notify('initialized', {});
      } catch {
        // Some versions accept direct requests if already initialized or handshake differs.
      }
    })();

    await this.initPromise;
    return rpc;
  }

  private async requestRateLimits(binaryPath: string, env: NodeJS.ProcessEnv): Promise<CodexRateLimitsResponse> {
    const rpc = await this.ensureConnected(binaryPath, env);
    const response = (await Promise.race([
      rpc.request('account/rateLimits/read', {}),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Timed out reading Codex limits')), 4500)),
    ])) as unknown as CodexRateLimitsResponse & { result?: CodexRateLimitsResponse; error?: { message?: string } };
    if (response?.error) {
      throw new Error(response.error.message || 'Codex rate limit lookup failed');
    }
    return ('rateLimits' in response ? response : (response.result ?? {})) as CodexRateLimitsResponse;
  }

  async read(binaryPath: string, env: NodeJS.ProcessEnv, forceRefresh = false): Promise<CodexRateLimitsResponse> {
    const currentAuthSig = await readCodexAuthSignature();
    if (this.authSignature !== null && currentAuthSig !== this.authSignature) {
      this.invalidate();
    }
    this.authSignature = currentAuthSig;

    if (!forceRefresh && this.latestSnapshot && Date.now() - this.latestUpdatedAt < CACHE_TTL_MS) {
      return this.latestSnapshot;
    }

    // Reconnect on explicit refresh when the previous snapshot had no live limits
    // so a pre-login app-server process never stays stuck as signed out.
    if (forceRefresh && !this.latestSnapshot?.rateLimits) {
      this.close();
    }

    const canReconnect = Boolean(this.rpc) && (forceRefresh || currentAuthSig !== 'missing');
    let result: CodexRateLimitsResponse;
    try {
      result = await this.requestRateLimits(binaryPath, env);
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      if (canReconnect && /auth|login|unauthorized|sign in/i.test(message)) {
        this.close();
        result = await this.requestRateLimits(binaryPath, env);
      } else {
        throw error;
      }
    }

    if (!result.rateLimits && canReconnect) {
      this.close();
      result = await this.requestRateLimits(binaryPath, env);
    }

    this.latestSnapshot = result;
    this.latestUpdatedAt = Date.now();
    return result;
  }

  lastUpdatedAt() {
    return this.latestUpdatedAt || Date.now();
  }
}

async function countRecentCodexSessions(): Promise<{ today: number; week: number }> {
  const sessionsRoot = join(homedir(), '.codex', 'sessions');
  const now = new Date();
  let today = 0;
  let week = 0;

  for (let offset = 0; offset < 7; offset += 1) {
    const day = new Date(now.getTime() - offset * DAY_MS);
    const yyyy = String(day.getFullYear());
    const mm = String(day.getMonth() + 1).padStart(2, '0');
    const dd = String(day.getDate()).padStart(2, '0');
    try {
      const entries = await readdir(join(sessionsRoot, yyyy, mm, dd));
      const count = entries.filter((name) => name.endsWith('.jsonl')).length;
      if (offset === 0) today = count;
      week += count;
    } catch {
      // Directory for this day doesn't exist.
    }
  }

  return { today, week };
}

function buildCodexWindows(snapshot: CodexRateLimitsResponse): UsageWindowSummary[] {
  const primaryGroup = snapshot.rateLimits;
  const windows: UsageWindowSummary[] = [];

  const pushGroup = (prefix: string, group?: CodexRateLimitSnapshot | null) => {
    if (!group) return;
    if (group.primary && typeof group.primary.usedPercent === 'number') {
      const used = clampPercent(group.primary.usedPercent);
      windows.push({
        id: `${prefix}-primary`,
        label: prefix === 'codex'
          ? formatWindowLabel(group.primary.windowDurationMins, '5-hour limit')
          : `${group.limitName || prefix} · ${formatWindowLabel(group.primary.windowDurationMins, '5-hour limit')}`,
        usedPercent: used,
        remainingPercent: Math.max(0, 100 - used),
        windowMinutes: group.primary.windowDurationMins ?? null,
        resetsAt: normalizeEpochSeconds(group.primary.resetsAt),
      });
    }
    if (group.secondary && typeof group.secondary.usedPercent === 'number') {
      const used = clampPercent(group.secondary.usedPercent);
      windows.push({
        id: `${prefix}-secondary`,
        label: prefix === 'codex'
          ? formatWindowLabel(group.secondary.windowDurationMins, 'Weekly limit')
          : `${group.limitName || prefix} · ${formatWindowLabel(group.secondary.windowDurationMins, 'Weekly limit')}`,
        usedPercent: used,
        remainingPercent: Math.max(0, 100 - used),
        windowMinutes: group.secondary.windowDurationMins ?? null,
        resetsAt: normalizeEpochSeconds(group.secondary.resetsAt),
      });
    }
  };

  pushGroup('codex', primaryGroup);

  if (snapshot.rateLimitsByLimitId) {
    const primaryId = primaryGroup?.limitId ?? 'codex';
    for (const [limitId, group] of Object.entries(snapshot.rateLimitsByLimitId)) {
      if (limitId === primaryId || group.limitId === primaryId) continue;
      const hasUsage =
        (typeof group.primary?.usedPercent === 'number' && group.primary.usedPercent > 0) ||
        (typeof group.secondary?.usedPercent === 'number' && group.secondary.usedPercent > 0);
      if (hasUsage) pushGroup(limitId, group);
    }
  }

  return windows;
}

async function collectCodexUsage(
  tracker: CodexUsageTracker,
  binaryPath: string,
  env: NodeJS.ProcessEnv,
  forceRefresh: boolean,
): Promise<AgentUsageSummary> {
  const sessionStats = await countRecentCodexSessions();

  try {
    const snapshot = await tracker.read(binaryPath, env, forceRefresh);
    const rateLimits = snapshot.rateLimits;
    const windows = buildCodexWindows(snapshot);
    const percent = windows.length > 0 ? clampPercent(Math.min(...windows.map((w) => w.remainingPercent))) : null;
    const plan = rateLimits?.planType ? titleCase(rateLimits.planType) : undefined;

    const metrics: UsageMetricRow[] = [];

    const credits = rateLimits?.credits;
    if (credits?.unlimited) {
      metrics.push({ label: 'Credits', value: 'Unlimited' });
    } else if (credits?.hasCredits && credits.balance && credits.balance !== '0') {
      metrics.push({ label: 'Credits', value: String(credits.balance) });
    }

    if (snapshot.ordinaryUsageAllowed === false || rateLimits?.rateLimitReachedType) {
      metrics.push({
        label: 'Limit status',
        value: titleCase(rateLimits?.rateLimitReachedType ?? 'Reached'),
      });
    }

    if (windows.length === 0) {
      if (sessionStats.today > 0) {
        metrics.push({ label: 'Sessions today', value: String(sessionStats.today) });
      }
      if (sessionStats.week > sessionStats.today) {
        metrics.push({ label: 'Sessions (7d)', value: String(sessionStats.week) });
      }
    }

    return {
      provider: 'codex',
      label: 'Codex',
      installed: true,
      configured: Boolean(rateLimits),
      statusLabel: plan ?? (rateLimits ? 'Connected' : 'Not signed in'),
      plan,
      percent,
      windows,
      metrics,
      note: rateLimits ? undefined : 'Run codex login in a terminal to view live rate limits.',
      updatedAt: tracker.lastUpdatedAt(),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to read Codex rate limits.';
    const signedOut = /auth|login|unauthorized|sign in/i.test(message);
    return {
      provider: 'codex',
      label: 'Codex',
      installed: true,
      configured: false,
      statusLabel: signedOut ? 'Not signed in' : 'Unavailable',
      percent: null,
      windows: [],
      metrics: sessionStats.week > 0 ? [{ label: 'Sessions (7d)', value: String(sessionStats.week) }] : [],
      note: signedOut ? 'Run codex login in a terminal to view live rate limits.' : message,
      updatedAt: Date.now(),
    };
  }
}

interface ClaudeAuthStatus {
  loggedIn?: boolean;
  authMethod?: string;
  subscriptionType?: string;
  apiProvider?: string;
  email?: string;
  orgName?: string;
}

interface ClaudeStatsCache {
  totalSessions?: number;
  totalMessages?: number;
}

async function readClaudeAuthStatus(binaryPath: string, env: NodeJS.ProcessEnv): Promise<ClaudeAuthStatus> {
  try {
    const { stdout } = await run(binaryPath, ['auth', 'status', '--json'], { env, timeout: 4000 });
    return JSON.parse(stdout || '{}') as ClaudeAuthStatus;
  } catch (error) {
    const stdout = (error as { stdout?: string } | null)?.stdout;
    if (stdout) {
      try {
        return JSON.parse(stdout) as ClaudeAuthStatus;
      } catch {
        // Ignore malformed JSON from failing CLI.
      }
    }
    return { loggedIn: false };
  }
}

async function scanClaudeLocalUsage(loggedIn: boolean): Promise<{
  todayTokens: number;
  weekTokens: number;
  recentTurns: number;
  totalSessions: number | null;
  windows: UsageWindowSummary[];
}> {
  const claudeDir = join(homedir(), '.claude');
  let totalSessions: number | null = null;

  try {
    const rawCache = await readFile(join(claudeDir, 'stats-cache.json'), 'utf8');
    const parsed = JSON.parse(rawCache) as ClaudeStatsCache;
    if (typeof parsed.totalSessions === 'number') totalSessions = parsed.totalSessions;
  } catch {
    // Cache is optional.
  }

  const now = Date.now();
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const todayCutoff = startOfToday.getTime();
  const weekCutoff = now - WEEK_MS;

  const candidateFiles: Array<{ path: string; mtimeMs: number }> = [];
  const projectsDir = join(claudeDir, 'projects');

  try {
    const projectDirs = await readdir(projectsDir, { withFileTypes: true });
    for (const dir of projectDirs) {
      if (!dir.isDirectory()) continue;
      const absDir = join(projectsDir, dir.name);
      try {
        const files = await readdir(absDir);
        for (const file of files) {
          if (!file.endsWith('.jsonl')) continue;
          const filePath = join(absDir, file);
          try {
            const info = await stat(filePath);
            if (info.mtimeMs >= weekCutoff) {
              candidateFiles.push({ path: filePath, mtimeMs: info.mtimeMs });
            }
          } catch {
            // Skip vanished file.
          }
        }
      } catch {
        // Skip unreadable directory.
      }
    }
  } catch {
    // No Claude projects directory yet.
  }

  candidateFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const filesToInspect = candidateFiles.slice(0, 60);

  let todayTokens = 0;
  let weekTokens = 0;
  let recentTurns = 0;
  let latestRateLimitAt = 0;
  let latestWindows: UsageWindowSummary[] = [];

  for (const file of filesToInspect) {
    try {
      const content = await readFile(file.path, 'utf8');
      const lines = content.split('\n');
      for (const line of lines) {
        if (!line.trim()) continue;
        let entry: Record<string, unknown>;
        try {
          entry = JSON.parse(line) as Record<string, unknown>;
        } catch {
          continue;
        }

        const ts = typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : file.mtimeMs;
        if (Number.isNaN(ts) || ts < weekCutoff) continue;

        const message = entry.message as Record<string, unknown> | undefined;
        const usage = (message?.usage ?? entry.usage) as Record<string, unknown> | undefined;
        if (usage && typeof usage === 'object') {
          const input = Number(usage.input_tokens ?? 0);
          const output = Number(usage.output_tokens ?? 0);
          const cacheCreate = Number(usage.cache_creation_input_tokens ?? 0);
          const cacheRead = Number(usage.cache_read_input_tokens ?? 0);
          const tokens = [input, output, cacheCreate, cacheRead].reduce(
            (sum, n) => sum + (Number.isFinite(n) ? n : 0),
            0,
          );
          if (tokens > 0) {
            weekTokens += tokens;
            if (ts >= todayCutoff) todayTokens += tokens;
            recentTurns += 1;
          }
        }

        if (loggedIn && entry.rate_limits && typeof entry.rate_limits === 'object' && ts >= latestRateLimitAt) {
          const rl = entry.rate_limits as Record<string, Record<string, unknown> | undefined>;
          const extracted: UsageWindowSummary[] = [];
          const mapWindow = (id: string, label: string, windowMinutes: number, raw?: Record<string, unknown>) => {
            if (!raw) return;
            const rawPct = raw.used_percentage ?? raw.utilization ?? raw.usedPercent;
            if (typeof rawPct !== 'number') return;
            const used = rawPct <= 1 && raw.utilization !== undefined ? clampPercent(rawPct * 100) : clampPercent(rawPct);
            const resetsAt = normalizeEpochSeconds(raw.resets_at ?? raw.resetsAt);
            if (resetsAt && resetsAt * 1000 < now) return;
            extracted.push({
              id,
              label,
              usedPercent: used,
              remainingPercent: Math.max(0, 100 - used),
              windowMinutes,
              resetsAt,
            });
          };
          mapWindow('claude-5h', '5-hour limit', 300, rl.five_hour);
          mapWindow('claude-7d', 'Weekly limit', 10080, rl.seven_day);
          if (extracted.length > 0) {
            latestRateLimitAt = ts;
            latestWindows = extracted;
          }
        }
      }
    } catch {
      // Skip unreadable session log.
    }
  }

  return { todayTokens, weekTokens, recentTurns, totalSessions, windows: latestWindows };
}

async function collectClaudeUsage(binaryPath: string, env: NodeJS.ProcessEnv): Promise<AgentUsageSummary> {
  const auth = await readClaudeAuthStatus(binaryPath, env);
  const loggedIn = Boolean(auth.loggedIn);
  const local = await scanClaudeLocalUsage(loggedIn);

  const plan = loggedIn
    ? auth.subscriptionType
      ? titleCase(auth.subscriptionType)
      : auth.authMethod && auth.authMethod !== 'none'
        ? titleCase(auth.authMethod)
        : undefined
    : undefined;

  const statusLabel = loggedIn
    ? plan ?? 'Signed in'
    : 'Not signed in';

  const metrics: UsageMetricRow[] = [
    { label: 'Today tokens', value: formatCompactCount(local.todayTokens) },
    { label: '7-day tokens', value: formatCompactCount(local.weekTokens) },
  ];
  if (local.totalSessions !== null) {
    metrics.push({ label: 'Total sessions', value: String(local.totalSessions) });
  } else if (local.recentTurns > 0) {
    metrics.push({ label: 'Turns (7d)', value: String(local.recentTurns) });
  }

  const percent = local.windows.length > 0
    ? clampPercent(Math.min(...local.windows.map((w) => w.remainingPercent)))
    : null;

  return {
    provider: 'claude',
    label: 'Claude Code',
    installed: true,
    configured: loggedIn,
    statusLabel,
    plan,
    account: auth.email || auth.orgName || undefined,
    percent,
    windows: local.windows,
    metrics,
    note: !loggedIn
      ? 'Run claude auth login to track live subscription usage.'
      : local.windows.length === 0
        ? 'Live quota windows populate after a Claude Code turn.'
        : undefined,
    updatedAt: Date.now(),
  };
}

async function countRecentKiroSessions(): Promise<number> {
  const sessionsDir = join(homedir(), '.kiro', 'sessions', 'cli');
  const weekCutoff = Date.now() - WEEK_MS;
  try {
    const entries = await readdir(sessionsDir);
    let recent = 0;
    for (const entry of entries) {
      if (entry.endsWith('-lock')) continue;
      try {
        const info = await stat(join(sessionsDir, entry));
        if (info.mtimeMs >= weekCutoff) recent += 1;
      } catch {
        // Ignore transient lock files.
      }
    }
    return recent;
  } catch {
    return 0;
  }
}

async function collectKiroUsage(binaryPath: string, env: NodeJS.ProcessEnv): Promise<AgentUsageSummary> {
  let whoamiText = '';
  let loggedIn = false;

  try {
    const { stdout, stderr } = await run(binaryPath, ['whoami'], { env, timeout: 4000 });
    whoamiText = (stdout || stderr || '').trim();
    loggedIn = Boolean(whoamiText) && !/not logged in/i.test(whoamiText);
  } catch (error) {
    const err = error as { stdout?: string; stderr?: string } | null;
    whoamiText = ((err?.stdout ?? '') || (err?.stderr ?? '')).trim();
    loggedIn = Boolean(whoamiText) && !/not logged in/i.test(whoamiText);
  }

  const recentSessions = await countRecentKiroSessions();
  const account = loggedIn ? whoamiText.split('\n')[0]?.trim() : undefined;

  const metrics: UsageMetricRow[] = [];
  if (recentSessions > 0) {
    metrics.push({ label: 'Sessions (7d)', value: String(recentSessions) });
  }

  return {
    provider: 'kiro',
    label: 'Kiro',
    installed: true,
    configured: loggedIn,
    statusLabel: loggedIn ? 'Signed in' : 'Not signed in',
    account,
    percent: null,
    windows: [],
    metrics,
    note: loggedIn
      ? 'Kiro CLI does not expose quota percentages locally.'
      : 'Run kiro-cli login to connect your Kiro account.',
    updatedAt: Date.now(),
  };
}

export function agentUsage(): Plugin {
  const tracker = new CodexUsageTracker();
  let cachedResponse: { agents: AgentUsageSummary[]; updatedAt: number } | null = null;
  let inflight: Promise<{ agents: AgentUsageSummary[]; updatedAt: number }> | null = null;
  let generation = 0;

  const invalidate = () => {
    generation += 1;
    cachedResponse = null;
    inflight = null;
    tracker.invalidate();
  };

  async function collectAll(forceRefresh = false) {
    if (!forceRefresh && cachedResponse && Date.now() - cachedResponse.updatedAt < CACHE_TTL_MS) {
      return cachedResponse;
    }
    if (!forceRefresh && inflight) {
      return inflight;
    }

    const requestGen = generation;
    const work = (async () => {
      const env = agentEnv();
      const discovered = await Promise.all(
        PROVIDER_META.map(async (meta) => ({
          ...meta,
          path: await findExecutable(meta.bin, env),
        })),
      );

      const installed = discovered.filter((item): item is typeof item & { path: string } => Boolean(item.path));
      const agents = await Promise.all(
        installed.map(async (agent): Promise<AgentUsageSummary> => {
          if (agent.id === 'codex') return collectCodexUsage(tracker, agent.path, env, forceRefresh);
          if (agent.id === 'claude') return collectClaudeUsage(agent.path, env);
          if (agent.id === 'kiro') return collectKiroUsage(agent.path, env);
          return {
            provider: agent.id,
            label: agent.label,
            installed: true,
            configured: true,
            statusLabel: 'Installed',
            percent: null,
            windows: [],
            metrics: [],
            note: `${agent.label} CLI does not expose usage quota locally.`,
            updatedAt: Date.now(),
          };
        }),
      );

      const payload = { agents, updatedAt: Date.now() };
      if (requestGen === generation) {
        cachedResponse = payload;
      }
      return payload;
    })();

    inflight = work;
    try {
      return await work;
    } finally {
      if (inflight === work) inflight = null;
    }
  }

  function register(server: ViteDevServer | PreviewServer) {
    invalidators.add(invalidate);
    server.httpServer?.once('close', () => {
      invalidators.delete(invalidate);
      tracker.close();
    });

    server.middlewares.use('/api/agent-usage', async (request, response, next) => {
      if (!isWorkspaceRequest(request, 'agent-usage')) {
        sendJson(response, { error: 'Forbidden' }, 403);
        return;
      }

      const url = new URL(request.url ?? '/', 'http://localhost');

      if (request.method === 'GET' && url.pathname === '/') {
        const refresh = url.searchParams.get('refresh') === '1';
        try {
          const payload = await collectAll(refresh);
          sendJson(response, payload);
        } catch (error) {
          sendJson(response, { error: error instanceof Error ? error.message : 'Unable to read agent usage.' }, 500);
        }
        return;
      }

      if (request.method === 'POST' && url.pathname === '/refresh') {
        try {
          const payload = await collectAll(true);
          sendJson(response, payload);
        } catch (error) {
          sendJson(response, { error: error instanceof Error ? error.message : 'Unable to refresh agent usage.' }, 500);
        }
        return;
      }

      next();
    });
  }

  return {
    name: 'agent-usage',
    configureServer: register,
    configurePreviewServer: register,
  };
}
