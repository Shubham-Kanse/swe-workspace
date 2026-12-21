import { resolveRepositoryPath } from './repository-paths.ts';
import { isWorkspaceRequest } from './local-http.ts';
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import type { Plugin, PreviewServer, ViteDevServer } from 'vite';

const run = promisify(execFile);

export type McpTarget = 'codex' | 'claude' | 'kiro';
export type McpScope = 'global' | 'project';
export type McpTransport = 'stdio' | 'http' | 'sse';

export interface McpServerEntry {
  id: string;
  name: string;
  target: McpTarget;
  targetLabel: string;
  scope: McpScope;
  transport: McpTransport;
  enabled: boolean;
  command?: string;
  args?: string[];
  url?: string;
  bearerTokenEnvVar?: string;
  envKeys?: string[];
  headerKeys?: string[];
  cwd?: string;
  sourceLabel: string;
  summary: string;
  canToggle: boolean;
}

interface SaveMcpPayload {
  name?: string;
  targets?: McpTarget[];
  scope?: McpScope;
  transport?: McpTransport;
  command?: string;
  args?: string[];
  url?: string;
  bearerTokenEnvVar?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
  cwd?: string;
  projectPath?: string;
  enabled?: boolean;
  preserveExistingSecrets?: boolean;
  previousName?: string;
  previousTarget?: McpTarget;
  previousScope?: McpScope;
}

const TARGET_LABELS: Record<McpTarget, string> = {
  codex: 'Codex',
  claude: 'Claude Code',
  kiro: 'Kiro',
};

const TARGET_BINS: Record<McpTarget, string> = {
  codex: 'codex',
  claude: 'claude',
  kiro: 'kiro-cli',
};

const VALID_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function agentEnv(): NodeJS.ProcessEnv {
  const home = homedir();
  const extra = [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    join(home, '.local', 'bin'),
    join(home, '.opencode', 'bin'),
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
      // Keep searching PATH.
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

async function readJsonBody<T>(request: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > 256_000) throw new Error('Request payload is too large.');
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  return (text ? JSON.parse(text) : {}) as T;
}

async function resolveProjectPath(raw?: string): Promise<string | undefined> {
  if (!raw || typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || !isAbsolute(trimmed)) return undefined;
  try {
    const resolved = await realpath(trimmed);
    const info = await stat(resolved);
    if (info.isDirectory()) return resolved;
  } catch {
    // Ignore nonexistent project folder.
  }
  return undefined;
}

async function projectConfigPath(projectPath: string, ...segments: string[]): Promise<string> {
  return (await resolveRepositoryPath(projectPath, join(...segments), true)).abs;
}

function redactArg(arg: string): string {
  if (/bearer\s+\S+/i.test(arg)) {
    return arg.replace(/(bearer\s+)\S+/gi, '$1••••');
  }
  if (/^(authorization|x-api-key|api-key|token|secret)\s*[:=]/i.test(arg)) {
    return arg.replace(/([:=]\s*).+$/, '$1••••');
  }
  return arg;
}

function redactArgs(args?: string[]): string[] | undefined {
  if (!args?.length) return args;
  return args.map((arg, index) => {
    const prev = index > 0 ? args[index - 1] : '';
    if (prev === '--header' || prev === '-H') {
      return redactArg(arg);
    }
    return redactArg(arg);
  });
}

function buildSummary(transport: McpTransport, command?: string, args?: string[], url?: string): string {
  if (transport !== 'stdio' && url) return url;
  const parts = [command, ...(redactArgs(args) ?? [])].filter(Boolean);
  return parts.join(' ');
}

function formatTomlKey(name: string): string {
  return /^[A-Za-z0-9_-]+$/.test(name) ? name : JSON.stringify(name);
}

function formatTomlString(value: string): string {
  return JSON.stringify(value);
}

function parseTomlHeaderName(headerLine: string): { kind: 'main' | 'sub'; name: string; sub?: string } | null {
  const match = headerLine.trim().match(/^\[mcp_servers\.([^\]]+)\]$/);
  if (!match) return null;
  const rawPath = match[1].trim();
  const segments: string[] = [];
  let cursor = 0;
  while (cursor < rawPath.length) {
    while (cursor < rawPath.length && (rawPath[cursor] === '.' || rawPath[cursor] === ' ')) cursor += 1;
    if (cursor >= rawPath.length) break;
    if (rawPath[cursor] === '"' || rawPath[cursor] === "'") {
      const quote = rawPath[cursor];
      cursor += 1;
      let segment = '';
      while (cursor < rawPath.length && rawPath[cursor] !== quote) {
        if (rawPath[cursor] === '\\' && quote === '"' && cursor + 1 < rawPath.length) {
          cursor += 1;
        }
        segment += rawPath[cursor];
        cursor += 1;
      }
      cursor += 1;
      segments.push(segment);
    } else {
      const start = cursor;
      while (cursor < rawPath.length && rawPath[cursor] !== '.') cursor += 1;
      segments.push(rawPath.slice(start, cursor).trim());
    }
  }
  if (segments.length === 1) return { kind: 'main', name: segments[0] };
  if (segments.length === 2) return { kind: 'sub', name: segments[0], sub: segments[1] };
  return null;
}

function removeCodexServerFromToml(content: string, name: string): string {
  const lines = content.split('\n');
  const kept: string[] = [];
  let skipping = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('[')) {
      const mcpHeader = parseTomlHeaderName(trimmed);
      if (mcpHeader && mcpHeader.name === name) {
        skipping = true;
        continue;
      }
      skipping = false;
    }
    if (!skipping) kept.push(line);
  }

  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

function toggleCodexServerInToml(content: string, name: string, enabled: boolean): { updated: string; found: boolean } {
  const lines = content.split('\n');
  let inTargetMain = false;
  let foundSection = false;
  let updatedEnabled = false;
  const output: string[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();

    if (trimmed.startsWith('[')) {
      if (inTargetMain && !updatedEnabled) {
        output.push(`enabled = ${enabled}`);
        updatedEnabled = true;
      }
      const header = parseTomlHeaderName(trimmed);
      inTargetMain = Boolean(header && header.kind === 'main' && header.name === name);
      if (inTargetMain) foundSection = true;
      output.push(line);
      continue;
    }

    if (inTargetMain && /^enabled\s*=/.test(trimmed)) {
      output.push(`enabled = ${enabled}`);
      updatedEnabled = true;
      continue;
    }

    output.push(line);
  }

  if (inTargetMain && !updatedEnabled) {
    output.push(`enabled = ${enabled}`);
  }

  return {
    updated: `${output.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`,
    found: foundSection,
  };
}

function extractCodexServerMapFromToml(content: string): Map<string, {
  command?: string;
  args?: string[];
  url?: string;
  bearerTokenEnvVar?: string;
  cwd?: string;
  enabled: boolean;
  env: Record<string, string>;
  httpHeaders: Record<string, string>;
}> {
  const servers = new Map<string, {
    command?: string;
    args?: string[];
    url?: string;
    bearerTokenEnvVar?: string;
    cwd?: string;
    enabled: boolean;
    env: Record<string, string>;
    httpHeaders: Record<string, string>;
  }>();

  let currentName: string | null = null;
  let currentSub: string | undefined;

  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (trimmed.startsWith('[')) {
      const header = parseTomlHeaderName(trimmed);
      if (header) {
        currentName = header.name;
        currentSub = header.kind === 'sub' ? header.sub : undefined;
        if (!servers.has(currentName)) {
          servers.set(currentName, { enabled: true, env: {}, httpHeaders: {} });
        }
      } else {
        currentName = null;
        currentSub = undefined;
      }
      continue;
    }

    if (!currentName) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) continue;
    const rawKey = trimmed.slice(0, eqIndex).trim().replace(/^["']|["']$/g, '');
    const rawVal = trimmed.slice(eqIndex + 1).trim();
    const target = servers.get(currentName)!;

    const parseStr = (v: string) => {
      if (v.startsWith('"') && v.endsWith('"')) {
        try {
          return JSON.parse(v) as string;
        } catch {
          return v.slice(1, -1);
        }
      }
      if (v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1);
      return v;
    };

    if (currentSub === 'env') {
      target.env[rawKey] = parseStr(rawVal);
      continue;
    }
    if (currentSub === 'http_headers') {
      target.httpHeaders[rawKey] = parseStr(rawVal);
      continue;
    }
    if (currentSub) continue;

    if (rawKey === 'enabled') target.enabled = rawVal !== 'false';
    else if (rawKey === 'command') target.command = parseStr(rawVal);
    else if (rawKey === 'url') target.url = parseStr(rawVal);
    else if (rawKey === 'bearer_token_env_var') target.bearerTokenEnvVar = parseStr(rawVal);
    else if (rawKey === 'cwd') target.cwd = parseStr(rawVal);
    else if (rawKey === 'args' && rawVal.startsWith('[')) {
      try {
        const parsed = JSON.parse(rawVal.replace(/'/g, '"')) as unknown;
        if (Array.isArray(parsed)) target.args = parsed.map(String);
      } catch {
        // Ignore complex multiline TOML array edge cases; codex mcp list --json covers these.
      }
    }
  }

  return servers;
}

function buildCodexTomlBlock(spec: {
  name: string;
  transport: McpTransport;
  command?: string;
  args?: string[];
  url?: string;
  bearerTokenEnvVar?: string;
  cwd?: string;
  enabled: boolean;
  env?: Record<string, string>;
  headers?: Record<string, string>;
}): string {
  const key = formatTomlKey(spec.name);
  const lines: string[] = [`[mcp_servers.${key}]`];

  if (spec.transport === 'stdio') {
    lines.push(`command = ${formatTomlString(spec.command ?? '')}`);
    if (spec.args?.length) {
      lines.push(`args = [${spec.args.map(formatTomlString).join(', ')}]`);
    }
    if (spec.cwd) {
      lines.push(`cwd = ${formatTomlString(spec.cwd)}`);
    }
  } else {
    lines.push(`url = ${formatTomlString(spec.url ?? '')}`);
    if (spec.bearerTokenEnvVar) {
      lines.push(`bearer_token_env_var = ${formatTomlString(spec.bearerTokenEnvVar)}`);
    }
  }

  if (!spec.enabled) {
    lines.push('enabled = false');
  }

  if (spec.transport === 'stdio' && spec.env && Object.keys(spec.env).length > 0) {
    lines.push('');
    lines.push(`[mcp_servers.${key}.env]`);
    for (const [k, v] of Object.entries(spec.env)) {
      lines.push(`${formatTomlKey(k)} = ${formatTomlString(v)}`);
    }
  }

  if (spec.transport !== 'stdio' && spec.headers && Object.keys(spec.headers).length > 0) {
    lines.push('');
    lines.push(`[mcp_servers.${key}.http_headers]`);
    for (const [k, v] of Object.entries(spec.headers)) {
      lines.push(`${formatTomlKey(k)} = ${formatTomlString(v)}`);
    }
  }

  return lines.join('\n');
}

function isBundledCodexInternal(name: string, command?: string): boolean {
  if (
    command &&
    (command.includes('/Applications/ChatGPT.app/') ||
      command.includes('.codex/plugins/cache/openai-bundled/') ||
      command.includes('SkyComputerUseClient'))
  ) {
    return true;
  }
  return ['codex_app', 'cua_repl', 'node_repl', 'computer-use'].includes(name) && Boolean(command);
}

interface CodexListItem {
  name: string;
  enabled?: boolean;
  transport?: {
    type?: string;
    url?: string;
    command?: string;
    args?: string[];
    env?: Record<string, string> | null;
    http_headers?: Record<string, string> | null;
    bearer_token_env_var?: string | null;
    cwd?: string | null;
  };
}

async function listCodexMcps(
  codexPath: string | null,
  env: NodeJS.ProcessEnv,
  projectPath?: string,
): Promise<McpServerEntry[]> {
  const globalTomlPath = join(homedir(), '.codex', 'config.toml');
  const projectTomlPath = projectPath ? await projectConfigPath(projectPath, '.codex', 'config.toml').catch(() => undefined) : undefined;

  let projectNames = new Set<string>();
  let globalTomlMap = new Map<string, ReturnType<typeof extractCodexServerMapFromToml> extends Map<string, infer V> ? V : never>();
  let projectTomlMap = new Map<string, ReturnType<typeof extractCodexServerMapFromToml> extends Map<string, infer V> ? V : never>();

  try {
    globalTomlMap = extractCodexServerMapFromToml(await readFile(globalTomlPath, 'utf8'));
  } catch {
    // Global config may not exist yet.
  }

  if (projectTomlPath) {
    try {
      projectTomlMap = extractCodexServerMapFromToml(await readFile(projectTomlPath, 'utf8'));
      projectNames = new Set(projectTomlMap.keys());
    } catch {
      // Project config is optional.
    }
  }

  if (codexPath) {
    try {
      const { stdout } = await run(codexPath, ['mcp', 'list', '--json'], {
        env,
        cwd: projectPath ?? homedir(),
        timeout: 4500,
      });
      const items = JSON.parse(stdout || '[]') as CodexListItem[];
      const entries: McpServerEntry[] = [];
      const seenProjectNames = new Set<string>();
      for (const item of items) {
        const transportRaw = item.transport;
        if (isBundledCodexInternal(item.name, transportRaw?.command)) continue;
        const scope: McpScope = projectNames.has(item.name) && !globalTomlMap.has(item.name) ? 'project' : 'global';
        if (scope === 'project') seenProjectNames.add(item.name);
        const transport: McpTransport =
          transportRaw?.type === 'stdio' ? 'stdio' : 'http';
        const command = transportRaw?.command;
        const args = redactArgs(transportRaw?.args);
        const url = transportRaw?.url;
        const envKeys = transportRaw?.env ? Object.keys(transportRaw.env) : [];
        const headerKeys = transportRaw?.http_headers ? Object.keys(transportRaw.http_headers) : [];
        entries.push({
          id: `codex:${scope}:${item.name}`,
          name: item.name,
          target: 'codex',
          targetLabel: TARGET_LABELS.codex,
          scope,
          transport,
          enabled: item.enabled !== false,
          command,
          args,
          url,
          bearerTokenEnvVar: transportRaw?.bearer_token_env_var ?? undefined,
          envKeys,
          headerKeys,
          cwd: transportRaw?.cwd ?? undefined,
          sourceLabel: scope === 'project' ? '.codex/config.toml' : '~/.codex/config.toml',
          summary: buildSummary(transport, command, transportRaw?.args, url),
          canToggle: true,
        });
      }
      if (projectPath) {
        for (const [name, cfg] of projectTomlMap.entries()) {
          if (seenProjectNames.has(name) || isBundledCodexInternal(name, cfg.command)) continue;
          const transport: McpTransport = cfg.url ? 'http' : 'stdio';
          entries.push({
            id: `codex:project:${name}`,
            name,
            target: 'codex',
            targetLabel: TARGET_LABELS.codex,
            scope: 'project',
            transport,
            enabled: cfg.enabled,
            command: cfg.command,
            args: redactArgs(cfg.args),
            url: cfg.url,
            bearerTokenEnvVar: cfg.bearerTokenEnvVar,
            envKeys: Object.keys(cfg.env),
            headerKeys: Object.keys(cfg.httpHeaders),
            cwd: cfg.cwd,
            sourceLabel: '.codex/config.toml',
            summary: buildSummary(transport, cfg.command, cfg.args, cfg.url),
            canToggle: true,
          });
        }
      }
      return entries;
    } catch {
      // Fall back to direct TOML parsing if CLI fails.
    }
  }

  const fallback: McpServerEntry[] = [];
  const pushFromMap = (map: typeof globalTomlMap, scope: McpScope, sourceLabel: string) => {
    for (const [name, cfg] of map.entries()) {
      if (isBundledCodexInternal(name, cfg.command)) continue;
      const transport: McpTransport = cfg.url ? 'http' : 'stdio';
      fallback.push({
        id: `codex:${scope}:${name}`,
        name,
        target: 'codex',
        targetLabel: TARGET_LABELS.codex,
        scope,
        transport,
        enabled: cfg.enabled,
        command: cfg.command,
        args: redactArgs(cfg.args),
        url: cfg.url,
        bearerTokenEnvVar: cfg.bearerTokenEnvVar,
        envKeys: Object.keys(cfg.env),
        headerKeys: Object.keys(cfg.httpHeaders),
        cwd: cfg.cwd,
        sourceLabel,
        summary: buildSummary(transport, cfg.command, cfg.args, cfg.url),
        canToggle: true,
      });
    }
  };
  pushFromMap(globalTomlMap, 'global', '~/.codex/config.toml');
  if (projectPath) pushFromMap(projectTomlMap, 'project', '.codex/config.toml');
  return fallback;
}

interface RawJsonMcpServer {
  type?: string;
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
  cwd?: string;
  disabled?: boolean;
}

function mapJsonMcpRecord(
  record: Record<string, RawJsonMcpServer> | undefined,
  target: McpTarget,
  scope: McpScope,
  sourceLabel: string,
  disabledNames?: Set<string>,
): McpServerEntry[] {
  if (!record || typeof record !== 'object') return [];
  const entries: McpServerEntry[] = [];

  for (const [name, cfg] of Object.entries(record)) {
    if (!cfg || typeof cfg !== 'object') continue;
    const transport: McpTransport =
      cfg.type === 'sse'
        ? 'sse'
        : cfg.type === 'http' || (cfg.url && !cfg.command)
          ? 'http'
          : 'stdio';
    const command = typeof cfg.command === 'string' ? cfg.command : undefined;
    const rawArgs = Array.isArray(cfg.args) ? cfg.args.map(String) : undefined;
    const url = typeof cfg.url === 'string' ? cfg.url : undefined;
    const envKeys = cfg.env && typeof cfg.env === 'object' ? Object.keys(cfg.env) : [];
    const headerKeys = cfg.headers && typeof cfg.headers === 'object' ? Object.keys(cfg.headers) : [];
    const disabledByList = disabledNames?.has(name) ?? false;
    const enabled = cfg.disabled === true || disabledByList ? false : true;

    entries.push({
      id: `${target}:${scope}:${name}`,
      name,
      target,
      targetLabel: TARGET_LABELS[target],
      scope,
      transport,
      enabled,
      command,
      args: redactArgs(rawArgs),
      url,
      envKeys,
      headerKeys,
      cwd: typeof cfg.cwd === 'string' ? cfg.cwd : undefined,
      sourceLabel,
      summary: buildSummary(transport, command, rawArgs, url),
      canToggle: target === 'kiro' || (target === 'claude' && sourceLabel === '.mcp.json'),
    });
  }

  return entries;
}

async function listClaudeMcps(projectPath?: string): Promise<McpServerEntry[]> {
  const claudeFile = join(homedir(), '.claude.json');
  const entries: McpServerEntry[] = [];
  let disabledMcpjson = new Set<string>();

  try {
    const raw = JSON.parse(await readFile(claudeFile, 'utf8')) as {
      mcpServers?: Record<string, RawJsonMcpServer>;
      projects?: Record<string, {
        mcpServers?: Record<string, RawJsonMcpServer>;
        disabledMcpjsonServers?: string[];
      }>;
    };
    entries.push(...mapJsonMcpRecord(raw.mcpServers, 'claude', 'global', '~/.claude.json'));
    if (projectPath && raw.projects?.[projectPath]) {
      const proj = raw.projects[projectPath];
      disabledMcpjson = new Set(proj.disabledMcpjsonServers ?? []);
      entries.push(...mapJsonMcpRecord(proj.mcpServers, 'claude', 'project', '~/.claude.json (local)'));
    }
  } catch {
    // ~/.claude.json is optional.
  }

  if (projectPath) {
    try {
      const projFile = JSON.parse(await readFile(await projectConfigPath(projectPath, '.mcp.json'), 'utf8')) as {
        mcpServers?: Record<string, RawJsonMcpServer>;
      };
      entries.push(...mapJsonMcpRecord(projFile.mcpServers, 'claude', 'project', '.mcp.json', disabledMcpjson));
    } catch {
      // .mcp.json is optional.
    }
  }

  return entries;
}

async function listKiroMcps(projectPath?: string): Promise<McpServerEntry[]> {
  const entries: McpServerEntry[] = [];
  try {
    const globalFile = JSON.parse(await readFile(join(homedir(), '.kiro', 'settings', 'mcp.json'), 'utf8')) as {
      mcpServers?: Record<string, RawJsonMcpServer>;
    };
    entries.push(...mapJsonMcpRecord(globalFile.mcpServers, 'kiro', 'global', '~/.kiro/settings/mcp.json'));
  } catch {
    // ~/.kiro/settings/mcp.json is optional.
  }

  if (projectPath) {
    try {
      const projectFile = JSON.parse(await readFile(await projectConfigPath(projectPath, '.kiro', 'settings', 'mcp.json'), 'utf8')) as {
        mcpServers?: Record<string, RawJsonMcpServer>;
      };
      entries.push(...mapJsonMcpRecord(projectFile.mcpServers, 'kiro', 'project', '.kiro/settings/mcp.json'));
    } catch {
      // Project .kiro/settings/mcp.json is optional.
    }
  }

  return entries;
}

async function listAllMcps(projectPath?: string) {
  const env = agentEnv();
  const [codexBin, claudeBin, kiroBin] = await Promise.all([
    findExecutable(TARGET_BINS.codex, env),
    findExecutable(TARGET_BINS.claude, env),
    findExecutable(TARGET_BINS.kiro, env),
  ]);

  const [codex, claude, kiro] = await Promise.all([
    listCodexMcps(codexBin, env, projectPath),
    listClaudeMcps(projectPath),
    listKiroMcps(projectPath),
  ]);

  const installedTargets: McpTarget[] = [];
  if (codexBin) installedTargets.push('codex');
  if (claudeBin) installedTargets.push('claude');
  if (kiroBin) installedTargets.push('kiro');

  const servers = [...codex, ...claude, ...kiro].sort((a, b) => {
    if (a.scope !== b.scope) return a.scope === 'project' ? -1 : 1;
    const byName = a.name.localeCompare(b.name);
    return byName !== 0 ? byName : a.target.localeCompare(b.target);
  });

  return { servers, installedTargets };
}

function cleanRecord(input?: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  if (!input || typeof input !== 'object') return out;
  for (const [k, v] of Object.entries(input)) {
    const key = k.trim();
    const val = typeof v === 'string' ? v.trim() : '';
    if (key && val) out[key] = val;
  }
  return out;
}

function mergePreservedSecrets(
  existing: Record<string, string> | undefined,
  incoming: Record<string, string>,
  preserveExisting: boolean,
): Record<string, string> {
  if (!preserveExisting || !existing) return incoming;
  return { ...existing, ...incoming };
}

async function saveCodexMcp(
  env: NodeJS.ProcessEnv,
  spec: {
    name: string;
    scope: McpScope;
    transport: McpTransport;
    command?: string;
    args?: string[];
    url?: string;
    bearerTokenEnvVar?: string;
    env: Record<string, string>;
    headers: Record<string, string>;
    cwd?: string;
    enabled: boolean;
    preserveExistingSecrets: boolean;
    previousName?: string;
  },
  projectPath?: string,
) {
  const tomlPath =
    spec.scope === 'project' && projectPath
      ? await projectConfigPath(projectPath, '.codex', 'config.toml')
      : join(homedir(), '.codex', 'config.toml');

  let content = '';
  try {
    content = await readFile(tomlPath, 'utf8');
  } catch {
    content = '';
  }

  const existingMap = extractCodexServerMapFromToml(content);
  const prevKey = spec.previousName || spec.name;
  const existing = existingMap.get(prevKey);

  const mergedEnv = mergePreservedSecrets(existing?.env, spec.env, spec.preserveExistingSecrets);
  const mergedHeaders = mergePreservedSecrets(existing?.httpHeaders, spec.headers, spec.preserveExistingSecrets);

  const codexBin = await findExecutable('codex', env);
  const canUseCli =
    Boolean(codexBin) &&
    spec.scope === 'global' &&
    spec.enabled &&
    !spec.cwd &&
    Object.keys(mergedHeaders).length === 0;

  if (spec.previousName && spec.previousName !== spec.name) {
    content = removeCodexServerFromToml(content, spec.previousName);
  }

  if (canUseCli && codexBin) {
    // Remove old entry first if re-adding so codex mcp add replaces cleanly.
    if (existing) {
      try {
        await run(codexBin, ['mcp', 'remove', spec.name], { env, timeout: 4500 });
      } catch {
        // Ignore if not present.
      }
    }
    const cliArgs = ['mcp', 'add', spec.name];
    if (spec.transport === 'stdio') {
      for (const [k, v] of Object.entries(mergedEnv)) {
        cliArgs.push('--env', `${k}=${v}`);
      }
      cliArgs.push('--', spec.command ?? '', ...(spec.args ?? []));
    } else {
      cliArgs.push('--url', spec.url ?? '');
      if (spec.bearerTokenEnvVar) {
        cliArgs.push('--bearer-token-env-var', spec.bearerTokenEnvVar);
      }
    }
    await run(codexBin, cliArgs, { env, timeout: 5000 });
    return;
  }

  let updated = removeCodexServerFromToml(content, spec.name);
  const block = buildCodexTomlBlock({
    name: spec.name,
    transport: spec.transport,
    command: spec.command,
    args: spec.args,
    url: spec.url,
    bearerTokenEnvVar: spec.bearerTokenEnvVar,
    cwd: spec.cwd,
    enabled: spec.enabled,
    env: mergedEnv,
    headers: mergedHeaders,
  });

  updated = updated.trim() ? `${updated.trimEnd()}\n\n${block}\n` : `${block}\n`;
  await mkdir(dirname(tomlPath), { recursive: true });
  await writeFile(tomlPath, updated, 'utf8');
}

async function saveClaudeMcp(
  env: NodeJS.ProcessEnv,
  spec: {
    name: string;
    scope: McpScope;
    transport: McpTransport;
    command?: string;
    args?: string[];
    url?: string;
    env: Record<string, string>;
    headers: Record<string, string>;
    preserveExistingSecrets: boolean;
    previousName?: string;
  },
  projectPath?: string,
) {
  const filePath =
    spec.scope === 'project' && projectPath
      ? await projectConfigPath(projectPath, '.mcp.json')
      : join(homedir(), '.claude.json');

  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(await readFile(filePath, 'utf8')) as Record<string, unknown>;
  } catch {
    json = {};
  }

  const mcpServers = ((json.mcpServers as Record<string, RawJsonMcpServer> | undefined) ?? {});
  const prevKey = spec.previousName || spec.name;
  const existing = mcpServers[prevKey];

  const mergedEnv = mergePreservedSecrets(existing?.env, spec.env, spec.preserveExistingSecrets);
  const mergedHeaders = mergePreservedSecrets(existing?.headers, spec.headers, spec.preserveExistingSecrets);

  const nextEntry: RawJsonMcpServer =
    spec.transport === 'stdio'
      ? {
          type: 'stdio',
          command: spec.command,
          ...(spec.args?.length ? { args: spec.args } : {}),
          ...(Object.keys(mergedEnv).length ? { env: mergedEnv } : {}),
        }
      : {
          type: spec.transport,
          url: spec.url,
          ...(Object.keys(mergedHeaders).length ? { headers: mergedHeaders } : {}),
        };

  const claudeBin = await findExecutable('claude', env);
  if (claudeBin) {
    const cliScope = spec.scope === 'project' ? 'project' : 'user';
    if (spec.previousName && spec.previousName !== spec.name) {
      await run(claudeBin, ['mcp', 'remove', '-s', cliScope, spec.previousName], {
        env,
        cwd: projectPath ?? homedir(),
        timeout: 4500,
      }).catch(() => {});
    }
    if (existing) {
      await run(claudeBin, ['mcp', 'remove', '-s', cliScope, spec.name], {
        env,
        cwd: projectPath ?? homedir(),
        timeout: 4500,
      }).catch(() => {});
    }

    await run(claudeBin, ['mcp', 'add-json', '-s', cliScope, spec.name, JSON.stringify(nextEntry)], {
      env,
      cwd: projectPath ?? homedir(),
      timeout: 5000,
    });
    return;
  }

  if (spec.previousName && spec.previousName !== spec.name) {
    delete mcpServers[spec.previousName];
  }
  mcpServers[spec.name] = nextEntry;
  json.mcpServers = mcpServers;
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(json, null, 2)}\n`, 'utf8');
}

async function saveKiroMcp(
  spec: {
    name: string;
    scope: McpScope;
    transport: McpTransport;
    command?: string;
    args?: string[];
    url?: string;
    env: Record<string, string>;
    headers: Record<string, string>;
    enabled: boolean;
    preserveExistingSecrets: boolean;
    previousName?: string;
  },
  projectPath?: string,
) {
  const filePath =
    spec.scope === 'project' && projectPath
      ? await projectConfigPath(projectPath, '.kiro', 'settings', 'mcp.json')
      : join(homedir(), '.kiro', 'settings', 'mcp.json');

  let json: { mcpServers?: Record<string, RawJsonMcpServer>; [k: string]: unknown } = {};
  try {
    json = JSON.parse(await readFile(filePath, 'utf8')) as typeof json;
  } catch {
    json = {};
  }

  const mcpServers = { ...(json.mcpServers ?? {}) };
  const prevKey = spec.previousName || spec.name;
  const existing = mcpServers[prevKey];

  const mergedEnv = mergePreservedSecrets(existing?.env, spec.env, spec.preserveExistingSecrets);
  const mergedHeaders = mergePreservedSecrets(existing?.headers, spec.headers, spec.preserveExistingSecrets);

  if (spec.previousName && spec.previousName !== spec.name) {
    delete mcpServers[spec.previousName];
  }

  const nextEntry: RawJsonMcpServer =
    spec.transport === 'stdio'
      ? {
          command: spec.command,
          ...(spec.args?.length ? { args: spec.args } : {}),
          ...(Object.keys(mergedEnv).length ? { env: mergedEnv } : {}),
          ...(spec.enabled ? {} : { disabled: true }),
        }
      : {
          url: spec.url,
          ...(Object.keys(mergedHeaders).length ? { headers: mergedHeaders } : {}),
          ...(spec.enabled ? {} : { disabled: true }),
        };

  mcpServers[spec.name] = nextEntry;
  json.mcpServers = mcpServers;
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(json, null, 2)}\n`, 'utf8');
}

async function toggleMcpServer(
  target: McpTarget,
  scope: McpScope,
  name: string,
  enabled: boolean,
  projectPath?: string,
) {
  if (target === 'codex') {
    const tomlPath =
      scope === 'project' && projectPath
        ? await projectConfigPath(projectPath, '.codex', 'config.toml')
        : join(homedir(), '.codex', 'config.toml');
    const content = await readFile(tomlPath, 'utf8');
    const result = toggleCodexServerInToml(content, name, enabled);
    if (!result.found) throw new Error(`Codex MCP "${name}" was not found in ${tomlPath}.`);
    await writeFile(tomlPath, result.updated, 'utf8');
    return;
  }

  if (target === 'kiro') {
    const filePath =
      scope === 'project' && projectPath
        ? await projectConfigPath(projectPath, '.kiro', 'settings', 'mcp.json')
        : join(homedir(), '.kiro', 'settings', 'mcp.json');
    const json = JSON.parse(await readFile(filePath, 'utf8')) as {
      mcpServers?: Record<string, RawJsonMcpServer>;
      [k: string]: unknown;
    };
    const server = json.mcpServers?.[name];
    if (!server) throw new Error(`Kiro MCP "${name}" was not found.`);
    if (enabled) delete server.disabled;
    else server.disabled = true;
    await writeFile(filePath, `${JSON.stringify(json, null, 2)}\n`, 'utf8');
    return;
  }

  if (target === 'claude' && projectPath) {
    const claudeFile = join(homedir(), '.claude.json');
    let json: {
      projects?: Record<string, { disabledMcpjsonServers?: string[]; [k: string]: unknown }>;
      [k: string]: unknown;
    } = {};
    try {
      json = JSON.parse(await readFile(claudeFile, 'utf8')) as typeof json;
    } catch {
      json = {};
    }
    json.projects ??= {};
    json.projects[projectPath] ??= {};
    const current = new Set(json.projects[projectPath].disabledMcpjsonServers ?? []);
    if (enabled) current.delete(name);
    else current.add(name);
    json.projects[projectPath].disabledMcpjsonServers = [...current];
    await writeFile(claudeFile, `${JSON.stringify(json, null, 2)}\n`, 'utf8');
    return;
  }

  throw new Error(`${TARGET_LABELS[target]} does not support toggling this MCP scope.`);
}

async function removeMcpServer(
  env: NodeJS.ProcessEnv,
  target: McpTarget,
  scope: McpScope,
  name: string,
  sourceLabel?: string,
  projectPath?: string,
) {
  if (target === 'codex') {
    const codexBin = await findExecutable('codex', env);
    if (scope === 'global' && codexBin) {
      try {
        await run(codexBin, ['mcp', 'remove', name], { env, timeout: 4500 });
        return;
      } catch {
        // Fall through to TOML removal if CLI removal failed.
      }
    }
    const tomlPath =
      scope === 'project' && projectPath
        ? await projectConfigPath(projectPath, '.codex', 'config.toml')
        : join(homedir(), '.codex', 'config.toml');
    const content = await readFile(tomlPath, 'utf8');
    await writeFile(tomlPath, removeCodexServerFromToml(content, name), 'utf8');
    return;
  }

  if (target === 'claude') {
    const claudeBin = await findExecutable('claude', env);
    const cliScope =
      sourceLabel === '~/.claude.json (local)' ? 'local' : scope === 'project' ? 'project' : 'user';
    if (claudeBin) {
      try {
        await run(claudeBin, ['mcp', 'remove', '-s', cliScope, name], {
          env,
          cwd: projectPath ?? homedir(),
          timeout: 4500,
        });
        return;
      } catch {
        // Fall through to direct JSON removal.
      }
    }
    if (cliScope === 'project' && projectPath) {
      const filePath = await projectConfigPath(projectPath, '.mcp.json');
      const json = JSON.parse(await readFile(filePath, 'utf8')) as { mcpServers?: Record<string, unknown> };
      if (json.mcpServers) delete json.mcpServers[name];
      await writeFile(filePath, `${JSON.stringify(json, null, 2)}\n`, 'utf8');
      return;
    }
    const claudeFile = join(homedir(), '.claude.json');
    const json = JSON.parse(await readFile(claudeFile, 'utf8')) as {
      mcpServers?: Record<string, unknown>;
      projects?: Record<string, { mcpServers?: Record<string, unknown> }>;
    };
    if (cliScope === 'local' && projectPath && json.projects?.[projectPath]?.mcpServers) {
      delete json.projects[projectPath].mcpServers![name];
    } else if (json.mcpServers) {
      delete json.mcpServers[name];
    }
    await writeFile(claudeFile, `${JSON.stringify(json, null, 2)}\n`, 'utf8');
    return;
  }

  const filePath =
    scope === 'project' && projectPath
      ? await projectConfigPath(projectPath, '.kiro', 'settings', 'mcp.json')
      : join(homedir(), '.kiro', 'settings', 'mcp.json');
  const json = JSON.parse(await readFile(filePath, 'utf8')) as { mcpServers?: Record<string, unknown> };
  if (json.mcpServers) delete json.mcpServers[name];
  await writeFile(filePath, `${JSON.stringify(json, null, 2)}\n`, 'utf8');
}

export function agentMcp(): Plugin {
  function register(server: ViteDevServer | PreviewServer) {
    server.middlewares.use('/api/agent-mcp', async (request, response, next) => {
      if (!isWorkspaceRequest(request, 'agent-mcp')) {
        sendJson(response, { error: 'Forbidden' }, 403);
        return;
      }

      const url = new URL(request.url ?? '/', 'http://localhost');

      if (request.method === 'GET' && url.pathname === '/') {
        const projectPath = await resolveProjectPath(url.searchParams.get('cwd') ?? undefined);
        try {
          sendJson(response, await listAllMcps(projectPath));
        } catch (error) {
          sendJson(response, { error: error instanceof Error ? error.message : 'Unable to load MCP servers.' }, 500);
        }
        return;
      }

      if (request.method === 'POST' && url.pathname === '/') {
        try {
          const body = await readJsonBody<SaveMcpPayload>(request);
          const name = (body.name ?? '').trim();
          if (!VALID_NAME_RE.test(name)) {
            sendJson(response, { error: 'Server name must start with a letter/number and use only letters, numbers, ., _, or -.' }, 400);
            return;
          }

          const targets = Array.isArray(body.targets)
            ? body.targets.filter((t): t is McpTarget => t === 'codex' || t === 'claude' || t === 'kiro')
            : [];
          if (!targets.length) {
            sendJson(response, { error: 'Choose at least one target agent.' }, 400);
            return;
          }

          const projectPath = await resolveProjectPath(body.projectPath);
          const scope: McpScope = body.scope === 'project' && projectPath ? 'project' : 'global';
          if (body.scope === 'project' && !projectPath) {
            sendJson(response, { error: 'Open a repository first to configure project-scoped MCP servers.' }, 400);
            return;
          }

          const transport: McpTransport =
            body.transport === 'http' || body.transport === 'sse' ? body.transport : 'stdio';
          const command = (body.command ?? '').trim();
          const args = Array.isArray(body.args) ? body.args.map((item) => String(item).trim()).filter(Boolean) : [];
          const serverUrl = (body.url ?? '').trim();
          if (transport === 'stdio' && !command) {
            sendJson(response, { error: 'Command is required for stdio MCP servers.' }, 400);
            return;
          }
          if (transport !== 'stdio') {
            let parsed: URL;
            try {
              parsed = new URL(serverUrl);
            } catch {
              sendJson(response, { error: 'Enter a valid HTTP or HTTPS server URL.' }, 400);
              return;
            }
            if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
              sendJson(response, { error: 'MCP server URL must use http:// or https://.' }, 400);
              return;
            }
          }

          const envVars = cleanRecord(body.env);
          const headers = cleanRecord(body.headers);
          const bearerTokenEnvVar = (body.bearerTokenEnvVar ?? '').trim() || undefined;
          const serverCwd = (body.cwd ?? '').trim() || undefined;
          const enabled = body.enabled !== false;
          const preserveExistingSecrets = Boolean(body.preserveExistingSecrets);
          const env = agentEnv();

          if (body.previousTarget && body.previousScope && body.previousName && !targets.includes(body.previousTarget)) {
            await removeMcpServer(env, body.previousTarget, body.previousScope, body.previousName, undefined, projectPath);
          }

          for (const target of targets) {
            const prevName = body.previousTarget === target ? body.previousName : undefined;
            if (
              body.previousTarget === target &&
              body.previousScope &&
              body.previousScope !== scope &&
              prevName
            ) {
              await removeMcpServer(env, target, body.previousScope, prevName, undefined, projectPath);
            }
            if (target === 'codex') {
              await saveCodexMcp(
                env,
                {
                  name,
                  scope,
                  transport,
                  command,
                  args,
                  url: serverUrl,
                  bearerTokenEnvVar,
                  env: envVars,
                  headers,
                  cwd: serverCwd,
                  enabled,
                  preserveExistingSecrets,
                  previousName: prevName,
                },
                projectPath,
              );
            } else if (target === 'claude') {
              await saveClaudeMcp(
                env,
                {
                  name,
                  scope,
                  transport,
                  command,
                  args,
                  url: serverUrl,
                  env: envVars,
                  headers,
                  preserveExistingSecrets,
                  previousName: prevName,
                },
                projectPath,
              );
            } else {
              await saveKiroMcp(
                {
                  name,
                  scope,
                  transport,
                  command,
                  args,
                  url: serverUrl,
                  env: envVars,
                  headers,
                  enabled,
                  preserveExistingSecrets,
                  previousName: prevName,
                },
                projectPath,
              );
            }
          }

          sendJson(response, await listAllMcps(projectPath));
        } catch (error) {
          sendJson(response, { error: error instanceof Error ? error.message : 'Unable to save MCP server.' }, 500);
        }
        return;
      }

      if (request.method === 'POST' && url.pathname === '/toggle') {
        try {
          const body = await readJsonBody<{
            target?: McpTarget;
            scope?: McpScope;
            name?: string;
            enabled?: boolean;
            projectPath?: string;
          }>(request);
          if (!body.target || !body.name || typeof body.enabled !== 'boolean') {
            sendJson(response, { error: 'Missing MCP toggle parameters.' }, 400);
            return;
          }
          const projectPath = await resolveProjectPath(body.projectPath);
          await toggleMcpServer(body.target, body.scope === 'project' ? 'project' : 'global', body.name, body.enabled, projectPath);
          sendJson(response, await listAllMcps(projectPath));
        } catch (error) {
          sendJson(response, { error: error instanceof Error ? error.message : 'Unable to toggle MCP server.' }, 500);
        }
        return;
      }

      if (request.method === 'DELETE' && url.pathname === '/') {
        try {
          const body = await readJsonBody<{
            target?: McpTarget;
            scope?: McpScope;
            name?: string;
            sourceLabel?: string;
            projectPath?: string;
          }>(request);
          if (!body.target || !body.name) {
            sendJson(response, { error: 'Missing MCP server target or name.' }, 400);
            return;
          }
          const projectPath = await resolveProjectPath(body.projectPath);
          await removeMcpServer(
            agentEnv(),
            body.target,
            body.scope === 'project' ? 'project' : 'global',
            body.name,
            body.sourceLabel,
            projectPath,
          );
          sendJson(response, await listAllMcps(projectPath));
        } catch (error) {
          sendJson(response, { error: error instanceof Error ? error.message : 'Unable to remove MCP server.' }, 500);
        }
        return;
      }

      next();
    });
  }

  return {
    name: 'agent-mcp',
    configureServer: register,
    configurePreviewServer: register,
  };
}
