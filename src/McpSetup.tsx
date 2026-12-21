import { WorkspaceButton } from '@/components/ui/workspace-button';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Braces,
  Plug,
  RefreshCw,
  Terminal,
  Trash2,
} from 'lucide-react';
import { ChevronDown, Plus, X } from '@/components/icons';
import { AnimatedBadge } from '@/components/motion/animated-badge';
import { Button, StatefulButton } from '@/components/motion/button';
import {
  Card,
  CardAction,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/motion/card';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/motion/dropdown-menu';
import { WorkspaceInput as Input, WorkspaceTextarea } from '@/components/ui/workspace-input';
import { Loader } from '@/components/motion/loader';
import { Tabs, TabsList, TabsTrigger } from '@/components/motion/tabs';
import { Switch } from '@/components/motion/switch';
import { ProviderLogo } from '@/components/provider-logo';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useScrollMemory } from '@/lib/hooks/use-scroll-memory';
import { WorkspaceDialog } from '@/components/ui/workspace-dialog';
import { cn } from '@/lib/utils';
import type { AgentProvider } from './agent-session-api';
import {
  listMcpServers,
  removeMcpServer,
  saveMcpServer,
  toggleMcpServer,
} from './agent-mcp-api';
import type {
  McpScope,
  McpServerEntry,
  McpTarget,
  McpTransport,
  SaveMcpInput,
} from './agent-mcp-api';

const MCP_AGENTS: {
  id: McpTarget;
  label: string;
  prompt: (projectPath?: string) => string;
}[] = [
  {
    id: 'codex',
    label: 'Codex',
    prompt: (projectPath) =>
      `Help me set up and configure an MCP server for Codex (${projectPath ? `either globally in ~/.codex/config.toml or for this project in ${projectPath}/.codex/config.toml` : 'in ~/.codex/config.toml'}). Ask me which MCP server or service I want to connect, walk through any required API keys or OAuth login (\`codex mcp login <name>\`), and configure it cleanly.`,
  },
  {
    id: 'claude',
    label: 'Claude Code',
    prompt: (projectPath) =>
      `Help me set up and configure an MCP server for Claude Code using \`claude mcp add\` (${projectPath ? `either in user scope ~/.claude.json or project scope ${projectPath}/.mcp.json` : 'in user scope ~/.claude.json'}). Ask which MCP server I want to configure and help verify it connects cleanly.`,
  },
  {
    id: 'kiro',
    label: 'Kiro',
    prompt: (projectPath) =>
      `Help me set up and configure an MCP server for Kiro (${projectPath ? `either globally in ~/.kiro/settings/mcp.json or for this project in ${projectPath}/.kiro/settings/mcp.json` : 'in ~/.kiro/settings/mcp.json'}). Ask which MCP server I want to add and write the configuration cleanly.`,
  },
];

const TARGET_CHOICES: { id: McpTarget; label: string }[] = [
  { id: 'codex', label: 'Codex' },
  { id: 'claude', label: 'Claude Code' },
  { id: 'kiro', label: 'Kiro' },
];

function splitArgs(input: string): string[] {
  const result: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let escaping = false;

  for (const ch of input.trim()) {
    if (escaping) {
      current += ch;
      escaping = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      escaping = true;
      continue;
    }
    if ((ch === '"' || ch === "'") && (!quote || quote === ch)) {
      quote = quote ? null : ch;
      continue;
    }
    if (!quote && /\s/.test(ch)) {
      if (current) {
        result.push(current);
        current = '';
      }
      continue;
    }
    current += ch;
  }
  if (current) result.push(current);
  return result;
}

function joinArgs(args?: string[]): string {
  if (!args?.length) return '';
  return args
    .map((arg) => (/\s|["']/.test(arg) ? JSON.stringify(arg) : arg))
    .join(' ');
}

function parseEnvLines(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim();
    if (key && val) env[key] = val;
  }
  return env;
}

function parseHeaderLines(text: string): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const colon = line.indexOf(':');
    const eq = line.indexOf('=');
    const sep = colon > 0 ? colon : eq;
    if (sep <= 0) continue;
    const key = line.slice(0, sep).trim();
    const val = line.slice(sep + 1).trim();
    if (key && val) headers[key] = val;
  }
  return headers;
}

interface ParsedJsonServer {
  name: string;
  transport: McpTransport;
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
  bearerTokenEnvVar?: string;
  cwd?: string;
}

function parseMcpJsonSnippet(raw: string): ParsedJsonServer[] {
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Paste a JSON object with mcpServers or a server definition.');
  }

  const mapContainer =
    (parsed.mcpServers as Record<string, unknown> | undefined) ??
    (parsed.servers as Record<string, unknown> | undefined);

  const normalizeOne = (name: string, cfg: Record<string, unknown>): ParsedJsonServer => {
    const command = typeof cfg.command === 'string' ? cfg.command.trim() : undefined;
    const url = typeof cfg.url === 'string' ? cfg.url.trim() : undefined;
    const rawType = typeof cfg.type === 'string' ? cfg.type : undefined;
    const transport: McpTransport =
      rawType === 'sse'
        ? 'sse'
        : rawType === 'http' || rawType === 'streamable_http' || (url && !command)
          ? 'http'
          : 'stdio';
    const args = Array.isArray(cfg.args) ? cfg.args.map(String) : undefined;
    const env =
      cfg.env && typeof cfg.env === 'object' && !Array.isArray(cfg.env)
        ? Object.fromEntries(
            Object.entries(cfg.env as Record<string, unknown>).map(([k, v]) => [k, String(v ?? '')]),
          )
        : undefined;
    const headers =
      cfg.headers && typeof cfg.headers === 'object' && !Array.isArray(cfg.headers)
        ? Object.fromEntries(
            Object.entries(cfg.headers as Record<string, unknown>).map(([k, v]) => [k, String(v ?? '')]),
          )
        : undefined;
    return {
      name,
      transport,
      command,
      args,
      url,
      env,
      headers,
      bearerTokenEnvVar:
        typeof cfg.bearer_token_env_var === 'string'
          ? cfg.bearer_token_env_var
          : typeof cfg.bearerTokenEnvVar === 'string'
            ? cfg.bearerTokenEnvVar
            : undefined,
      cwd: typeof cfg.cwd === 'string' ? cfg.cwd : undefined,
    };
  };

  if (mapContainer && typeof mapContainer === 'object' && !Array.isArray(mapContainer)) {
    const entries = Object.entries(mapContainer)
      .filter(([, value]) => value && typeof value === 'object' && !Array.isArray(value))
      .map(([name, value]) => normalizeOne(name, value as Record<string, unknown>));
    if (!entries.length) throw new Error('No MCP servers found inside mcpServers.');
    return entries;
  }

  if (typeof parsed.command === 'string' || typeof parsed.url === 'string') {
    const fallbackName = typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name.trim() : 'mcp-server';
    return [normalizeOne(fallbackName, parsed)];
  }

  const entries = Object.entries(parsed)
    .filter(([, value]) => value && typeof value === 'object' && !Array.isArray(value))
    .map(([name, value]) => normalizeOne(name, value as Record<string, unknown>));
  if (!entries.length) {
    throw new Error('Could not recognize MCP server configuration JSON.');
  }
  return entries;
}

function McpServerDialog({
  editing,
  initialMode,
  installedTargets,
  projectPath,
  onClose,
  onSaved,
  onRequestDelete,
}: {
  editing: McpServerEntry | null;
  initialMode: 'form' | 'json';
  installedTargets: McpTarget[];
  projectPath?: string;
  onClose: () => void;
  onSaved: (servers: McpServerEntry[]) => void;
  onRequestDelete?: (server: McpServerEntry) => void;
}) {
  const [mode, setMode] = useState<'form' | 'json'>(editing ? 'form' : initialMode);
  const [name, setName] = useState(editing?.name ?? '');
  const [targets, setTargets] = useState<McpTarget[]>(() => {
    if (editing) return [editing.target];
    return installedTargets.length ? [installedTargets[0]] : ['codex'];
  });
  const [scope, setScope] = useState<McpScope>(editing?.scope ?? 'global');
  const [transport, setTransport] = useState<McpTransport>(editing?.transport ?? 'stdio');
  const [command, setCommand] = useState(editing?.command ?? 'npx');
  const [argsText, setArgsText] = useState(joinArgs(editing?.args));
  const [url, setUrl] = useState(editing?.url ?? '');
  const [bearerTokenEnvVar, setBearerTokenEnvVar] = useState(editing?.bearerTokenEnvVar ?? '');
  const [envText, setEnvText] = useState('');
  const [headersText, setHeadersText] = useState('');
  const [cwd, setCwd] = useState(editing?.cwd ?? '');
  const [jsonText, setJsonText] = useState(
    '{\n  "mcpServers": {\n    "context7": {\n      "command": "npx",\n      "args": ["-y", "@upstash/context7-mcp"]\n    }\n  }\n}',
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  let parsedJsonPreview: ParsedJsonServer[] | null = null;
  let parsedJsonError = '';
  if (mode === 'json') {
    try {
      parsedJsonPreview = parseMcpJsonSnippet(jsonText);
    } catch (problem) {
      parsedJsonError = problem instanceof Error ? problem.message : 'Invalid JSON';
    }
  }

  function toggleTarget(target: McpTarget) {
    if (editing) {
      setTargets([target]);
      return;
    }
    setTargets((previous) =>
      previous.includes(target)
        ? previous.length > 1
          ? previous.filter((item) => item !== target)
          : previous
        : [...previous, target],
    );
  }

  async function handleSave() {
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      if (mode === 'json') {
        const items = parseMcpJsonSnippet(jsonText);
        let latest = null;
        for (const item of items) {
          latest = await saveMcpServer({
            name: item.name,
            targets,
            scope,
            transport: item.transport,
            command: item.command,
            args: item.args,
            url: item.url,
            bearerTokenEnvVar: item.bearerTokenEnvVar,
            env: item.env,
            headers: item.headers,
            cwd: item.cwd,
            projectPath,
          });
        }
        if (latest) onSaved(latest.servers);
        onClose();
        return;
      }

      const payload: SaveMcpInput = {
        name: name.trim(),
        targets,
        scope,
        transport,
        command: transport === 'stdio' ? command.trim() : undefined,
        args: transport === 'stdio' ? splitArgs(argsText) : undefined,
        url: transport !== 'stdio' ? url.trim() : undefined,
        bearerTokenEnvVar: transport !== 'stdio' ? bearerTokenEnvVar.trim() || undefined : undefined,
        env: transport === 'stdio' ? parseEnvLines(envText) : undefined,
        headers: transport !== 'stdio' ? parseHeaderLines(headersText) : undefined,
        cwd: transport === 'stdio' ? cwd.trim() || undefined : undefined,
        projectPath,
        enabled: editing?.enabled ?? true,
        preserveExistingSecrets: Boolean(editing),
        previousName: editing?.name,
        previousTarget: editing?.target,
        previousScope: editing?.scope,
      };
      const result = await saveMcpServer(payload);
      onSaved(result.servers);
      onClose();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Unable to save MCP configuration.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <WorkspaceDialog
      className="skill-import-dialog"
      aria-labelledby="mcp-dialog-title"
      dismissible={!saving}
      onClose={onClose}
    >
      <div className="folder-dialog-content">
        <header className="folder-dialog-header">
          <div className="folder-dialog-title">
            <Plug size={18} />
            <h2 id="mcp-dialog-title">{editing ? `Configure ${editing.name}` : 'Add MCP server'}</h2>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            title="Close"
            aria-label="Close MCP configuration"
            disabled={saving}
            onClick={onClose}
          >
            <X size={17} />
          </Button>
        </header>

        <form
          className="skill-import-form max-h-[75dvh] overflow-y-auto"
          onSubmit={(event) => {
            event.preventDefault();
            void handleSave();
          }}
        >
          {!editing && (
            <Tabs<'form' | 'json'> value={mode} onValueChange={setMode} className="px-1 pb-1">
              <TabsList aria-label="MCP entry mode" className="gap-0.5 bg-transparent p-0">
                <TabsTrigger value="form" icon={<Terminal size={12} />} className="px-2.5 py-1 text-xs">Form</TabsTrigger>
                <TabsTrigger value="json" icon={<Braces size={12} />} className="px-2.5 py-1 text-xs">Paste JSON</TabsTrigger>
              </TabsList>
            </Tabs>
          )}

          {mode === 'json' ? (
            <div className="setup-form px-1">
              <label htmlFor="mcp-json-input">Server JSON (<code>mcpServers</code> or single object)</label>
              <WorkspaceTextarea
                id="mcp-json-input"
                value={jsonText}
                spellCheck={false}
                rows={8}
                onChange={(event) => setJsonText(event.target.value)}
              />
              {parsedJsonPreview ? (
                <p className="skill-import-hint">
                  Ready to configure {parsedJsonPreview.length} server
                  {parsedJsonPreview.length === 1 ? '' : 's'}:{' '}
                  <strong>{parsedJsonPreview.map((item) => item.name).join(', ')}</strong>
                </p>
              ) : (
                parsedJsonError && <p className="text-xs text-destructive px-1">{parsedJsonError}</p>
              )}
            </div>
          ) : (
            <div className="setup-form px-1">
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div className="flex flex-col gap-1">
                  <label htmlFor="mcp-name">Server name</label>
                  <Input
                    id="mcp-name"
                    placeholder="github, sentry, context7"
                    value={name}
                    spellCheck={false}
                    autoComplete="off"
                    autoFocus
                    disabled={saving}
                    onChange={setName}
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label>Transport</label>
                  <div className="flex items-center gap-1 pt-0.5">
                    {(['stdio', 'http', 'sse'] as const).map((kind) => (
                      <Button
                        key={kind}
                        type="button"
                        variant={transport === kind ? 'secondary' : 'ghost'}
                        size="sm"
                        className={cn(
                          'h-8 border-0 px-3 text-xs uppercase',
                          transport === kind && 'bg-muted text-foreground',
                        )}
                        disabled={saving}
                        onClick={() => setTransport(kind)}
                      >
                        {kind}
                      </Button>
                    ))}
                  </div>
                </div>
              </div>

              {transport === 'stdio' ? (
                <>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                    <div className="flex flex-col gap-1">
                      <label htmlFor="mcp-command">Command</label>
                      <Input
                        id="mcp-command"
                        placeholder="npx, uvx, node"
                        value={command}
                        spellCheck={false}
                        autoComplete="off"
                        disabled={saving}
                        onChange={setCommand}
                      />
                    </div>
                    <div className="flex flex-col gap-1 sm:col-span-2">
                      <label htmlFor="mcp-args">Arguments</label>
                      <Input
                        id="mcp-args"
                        placeholder="-y @modelcontextprotocol/server-github"
                        value={argsText}
                        spellCheck={false}
                        autoComplete="off"
                        disabled={saving}
                        onChange={setArgsText}
                      />
                    </div>
                  </div>
                  <div className="flex flex-col gap-1">
                    <label htmlFor="mcp-env">
                      Environment variables (<code>KEY=VALUE</code> per line)
                    </label>
                    <WorkspaceTextarea
                      id="mcp-env"
                      rows={3}
                      style={{ minHeight: 72 }}
                      placeholder={
                        editing?.envKeys?.length
                          ? `Stored keys: ${editing.envKeys.join(', ')} (add or override KEY=VALUE)`
                          : 'GITHUB_PERSONAL_ACCESS_TOKEN=...'
                      }
                      value={envText}
                      spellCheck={false}
                      disabled={saving}
                      onChange={(event) => setEnvText(event.target.value)}
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <label htmlFor="mcp-cwd">Working directory (optional)</label>
                    <Input
                      id="mcp-cwd"
                      placeholder={projectPath ?? '/path/to/workspace'}
                      value={cwd}
                      spellCheck={false}
                      disabled={saving}
                      onChange={setCwd}
                    />
                  </div>
                </>
              ) : (
                <>
                  <div className="flex flex-col gap-1">
                    <label htmlFor="mcp-url">Server URL</label>
                    <Input
                      id="mcp-url"
                      placeholder="https://mcp.example.com/mcp"
                      value={url}
                      spellCheck={false}
                      autoComplete="off"
                      disabled={saving}
                      onChange={setUrl}
                    />
                  </div>
                  {targets.includes('codex') && (
                    <div className="flex flex-col gap-1">
                      <label htmlFor="mcp-bearer-env">Bearer token env var (optional, Codex)</label>
                      <Input
                        id="mcp-bearer-env"
                        placeholder="MCP_API_TOKEN"
                        value={bearerTokenEnvVar}
                        spellCheck={false}
                        autoComplete="off"
                        disabled={saving}
                        onChange={setBearerTokenEnvVar}
                      />
                    </div>
                  )}
                  <div className="flex flex-col gap-1">
                    <label htmlFor="mcp-headers">
                      HTTP headers (<code>Name: value</code> per line)
                    </label>
                    <WorkspaceTextarea
                      id="mcp-headers"
                      rows={3}
                      style={{ minHeight: 72 }}
                      placeholder={
                        editing?.headerKeys?.length
                          ? `Stored headers: ${editing.headerKeys.join(', ')} (add or override)`
                          : 'Authorization: Bearer ...'
                      }
                      value={headersText}
                      spellCheck={false}
                      disabled={saving}
                      onChange={(event) => setHeadersText(event.target.value)}
                    />
                  </div>
                </>
              )}
            </div>
          )}

          <div className="skill-import-targets">
            <div className="skill-import-target-pills">
              <span className="skill-import-targets-label">Agent{editing ? '' : 's'}</span>
              {TARGET_CHOICES.map((choice) => {
                const active = targets.includes(choice.id);
                return (
                  <Button
                    key={choice.id}
                    type="button"
                    variant={active ? 'secondary' : 'ghost'}
                    size="sm"
                    className={cn(
                      'h-7 gap-1.5 border-0 px-2.5 text-xs',
                      active && 'bg-muted text-foreground',
                    )}
                    disabled={saving}
                    onClick={() => toggleTarget(choice.id)}
                  >
                    <ProviderLogo provider={choice.id} size={12} />
                    <span>{choice.label}</span>
                  </Button>
                );
              })}
            </div>

            <div className="skill-import-scope">
              {(['global', 'project'] as const).map((choice) => {
                const active = scope === choice;
                const disabled = (choice === 'project' && !projectPath) || saving;
                return (
                  <Button
                    key={choice}
                    type="button"
                    variant={active ? 'secondary' : 'ghost'}
                    size="sm"
                    className={cn('h-7 border-0 px-2.5 text-xs', active && 'bg-muted text-foreground')}
                    disabled={disabled}
                    title={
                      choice === 'project' && !projectPath
                        ? 'Open a repository first to save project-scoped MCP servers'
                        : undefined
                    }
                    onClick={() => setScope(choice)}
                  >
                    {choice === 'global' ? 'Global' : 'Project'}
                  </Button>
                );
              })}
            </div>
          </div>

          {error && <p className="session-error" role="alert">{error}</p>}

          <div className="flex items-center justify-between gap-2 px-1 pt-2">
            <div>
              {editing && onRequestDelete && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-8 gap-1.5 px-2.5 text-xs text-destructive hover:text-destructive"
                  disabled={saving}
                  onClick={() => onRequestDelete(editing)}
                >
                  <Trash2 size={13} />
                  <span>Remove</span>
                </Button>
              )}
            </div>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 px-3 text-xs"
                disabled={saving}
                onClick={onClose}
              >
                Cancel
              </Button>
              <StatefulButton
                type="submit"
                size="sm"
                className="h-8 px-4 text-xs"
                state={saving ? 'loading' : 'idle'}
                loadingText="Saving…"
                disabled={mode === 'json' ? !parsedJsonPreview?.length : !name.trim()}
              >
                {editing ? 'Save changes' : 'Save MCP'}
              </StatefulButton>
            </div>
          </div>
        </form>
      </div>
    </WorkspaceDialog>
  );
}

export default function McpSetup({
  providers = [],
  projectPath,
  onCreateAgentSession,
}: {
  providers?: AgentProvider[];
  projectPath?: string;
  onCreateAgentSession?: (provider: string, name: string, initialPrompt: string) => Promise<void>;
}) {
  const [servers, setServers] = useState<McpServerEntry[]>([]);
  const [installedTargets, setInstalledTargets] = useState<McpTarget[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [dialogState, setDialogState] = useState<{
    open: boolean;
    editing: McpServerEntry | null;
    mode: 'form' | 'json';
  }>({ open: false, editing: null, mode: 'form' });
  const [togglingIds, setTogglingIds] = useState<Record<string, boolean>>({});
  const [launchingAgent, setLaunchingAgent] = useState<McpTarget | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<McpServerEntry | null>(null);
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);
  useScrollMemory(scrollRef, `swe-mcp-scroll-${projectPath ?? 'global'}`);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const payload = await listMcpServers(projectPath);
      setServers(payload.servers);
      setInstalledTargets(payload.installedTargets);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Could not load configured MCP servers.');
    } finally {
      setLoading(false);
    }
  }, [projectPath]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function handleToggle(server: McpServerEntry, enabled: boolean) {
    if (togglingIds[server.id]) return;
    setError('');
    setTogglingIds((prev) => ({ ...prev, [server.id]: true }));
    setServers((prev) => prev.map((item) => (item.id === server.id ? { ...item, enabled } : item)));
    try {
      const payload = await toggleMcpServer(server.target, server.scope, server.name, enabled, projectPath);
      setServers(payload.servers);
    } catch (problem) {
      setServers((prev) =>
        prev.map((item) => (item.id === server.id ? { ...item, enabled: server.enabled } : item)),
      );
      setError(problem instanceof Error ? problem.message : `Could not update ${server.name}.`);
    } finally {
      setTogglingIds((prev) => {
        const next = { ...prev };
        delete next[server.id];
        return next;
      });
    }
  }

  async function startAgentMcpSession(target: McpTarget) {
    const config = MCP_AGENTS.find((item) => item.id === target);
    if (!config || !onCreateAgentSession || launchingAgent) return;
    setLaunchingAgent(target);
    setError('');
    try {
      await onCreateAgentSession(target, `MCP setup · ${config.label}`, config.prompt(projectPath));
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : `Could not start ${config.label} MCP setup session.`);
    } finally {
      setLaunchingAgent(null);
    }
  }

  async function confirmRemoveServer() {
    if (!confirmDelete || removing) return;
    setRemoving(true);
    setRemoveError('');
    try {
      const payload = await removeMcpServer(
        confirmDelete.target,
        confirmDelete.scope,
        confirmDelete.name,
        confirmDelete.sourceLabel,
        projectPath,
      );
      setServers(payload.servers);
      setConfirmDelete(null);
      setDialogState((prev) => (prev.editing?.id === confirmDelete.id ? { ...prev, open: false, editing: null } : prev));
    } catch (problem) {
      setRemoveError(problem instanceof Error ? problem.message : 'Could not remove MCP server.');
    } finally {
      setRemoving(false);
    }
  }

  return (
    <div className="content-view">
      <header className="content-heading">
        <div>
          <h2>MCP</h2>
          <p>Configure or set up MCP servers for Codex, Claude Code, and Kiro</p>
        </div>
        <div className="setup-header-actions">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8 rounded-full"
            title="Refresh MCP servers"
            aria-label="Refresh MCP servers"
            onClick={() => void refresh()}
          >
            <RefreshCw size={14} className={loading ? 'folder-loading' : undefined} />
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger>
              <Button type="button" variant="secondary" size="sm" className="h-8 gap-1.5 border-0 bg-muted px-3.5 text-[13px] font-medium">
                <Plus size={14} />
                <span>Add MCP</span>
                <ChevronDown size={13} />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              sideOffset={6}
              className="w-60 border-0 bg-popover shadow-[var(--shadow-float),0_0_0_1px_var(--border-subtle)]"
            >
              <DropdownMenuItem
                textValue="Add MCP server"
                onSelect={() => setDialogState({ open: true, editing: null, mode: 'form' })}
              >
                <Plug size={14} />
                <span>Add MCP server</span>
              </DropdownMenuItem>
              <DropdownMenuItem
                textValue="Paste MCP JSON"
                onSelect={() => setDialogState({ open: true, editing: null, mode: 'json' })}
              >
                <Braces size={14} />
                <span>Paste MCP JSON</span>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              {MCP_AGENTS.map((agent) => {
                const installed =
                  providers.some((item) => item.id === agent.id) || installedTargets.includes(agent.id);
                return (
                  <DropdownMenuItem
                    key={agent.id}
                    textValue={`Set up with ${agent.label}`}
                    disabled={!installed || Boolean(launchingAgent)}
                    onSelect={() => void startAgentMcpSession(agent.id)}
                  >
                    <ProviderLogo provider={agent.id} size={14} />
                    <span>Set up with {agent.label}</span>
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      {error && <p className="session-error" role="alert">{error}</p>}

      <div ref={scrollRef} className="setup-skills-scroll">
        <section className="setup-create-strip" aria-label="Set up MCP server">
          <div className="setup-create-group">
            <span className="setup-create-label">Set up with agent</span>
            <div className="setup-create-buttons">
              {MCP_AGENTS.map((agent) => {
                const installed =
                  providers.some((item) => item.id === agent.id) || installedTargets.includes(agent.id);
                const busy = launchingAgent === agent.id;
                return (
                  <Button
                    key={agent.id}
                    type="button"
                    variant="secondary"
                    size="sm"
                    className="h-8 gap-1.5 border-0 bg-muted px-3 text-xs font-medium hover:opacity-85"
                    disabled={!installed || Boolean(launchingAgent)}
                    title={installed ? `Start a ${agent.label} MCP setup session` : `${agent.label} CLI is not installed`}
                    onClick={() => void startAgentMcpSession(agent.id)}
                  >
                    {busy ? <Loader variant="spinner" size={13} /> : <ProviderLogo provider={agent.id} size={13} />}
                    <span>{agent.label}</span>
                  </Button>
                );
              })}
            </div>
          </div>
          <div className="setup-create-group">
            <span className="setup-create-label">Configure manually</span>
            <div className="setup-create-buttons">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="h-8 gap-1.5 border-0 bg-muted px-3 text-xs font-medium hover:opacity-85"
                onClick={() => setDialogState({ open: true, editing: null, mode: 'form' })}
              >
                <Plug size={13} />
                <span>Add MCP server</span>
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 gap-1.5 px-3 text-xs"
                onClick={() => setDialogState({ open: true, editing: null, mode: 'json' })}
              >
                <Braces size={13} />
                <span>Paste JSON</span>
              </Button>
            </div>
          </div>
        </section>

        <section className="setup-subsection">
          <h3 className="setup-subsection-title">Configured servers</h3>
          {loading && !servers.length ? (
            <div className="view-empty">
              <Loader variant="spinner" size={20} />
              <p>Loading MCP servers…</p>
            </div>
          ) : servers.length ? (
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
              {servers.map((server) => {
                const badgeLabel = server.scope === 'project' ? `Project · ${server.targetLabel}` : server.targetLabel;
                return (
                  <Card
                    key={server.id}
                    variant="muted"
                    size="compact"
                    className={cn('justify-between gap-2.5 py-3 transition-opacity', !server.enabled && 'opacity-60')}
                  >
                    <CardHeader className="gap-1">
                      <CardTitle className="min-w-0 truncate text-[13px] leading-snug">
                        <WorkspaceButton
                          type="button"
                          className="max-w-full truncate text-left underline-offset-4 hover:underline"
                          onClick={() => setDialogState({ open: true, editing: server, mode: 'form' })}
                        >
                          {server.name}
                        </WorkspaceButton>
                      </CardTitle>
                      {server.summary && (
                        <CardDescription className="line-clamp-1 text-xs leading-snug">
                          {server.summary}
                        </CardDescription>
                      )}
                      {server.canToggle && (
                        <CardAction>
                          <Switch
                            checked={server.enabled}
                            disabled={Boolean(togglingIds[server.id])}
                            onCheckedChange={(next) => void handleToggle(server, next)}
                            ariaLabel={`${server.enabled ? 'Disable' : 'Enable'} ${server.name}`}
                            className="origin-right scale-[0.76]"
                          />
                        </CardAction>
                      )}
                    </CardHeader>
                    <CardFooter className="justify-between gap-2 pt-0">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <AnimatedBadge
                          size="sm"
                          status="neutral"
                          className="border-0 bg-foreground/[0.06]"
                          showIcon
                          icon={<ProviderLogo provider={server.target} size={11} />}
                        >
                          {badgeLabel}
                        </AnimatedBadge>
                        <span className="text-[11px] uppercase text-muted-foreground">
                          {server.transport}
                        </span>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-6 px-2 text-xs"
                        onClick={() => setDialogState({ open: true, editing: server, mode: 'form' })}
                      >
                        Configure
                      </Button>
                    </CardFooter>
                  </Card>
                );
              })}
            </div>
          ) : (
            <div className="view-empty">
              <Plug size={24} strokeWidth={1.5} />
              <p>No MCP servers configured yet</p>
            </div>
          )}
        </section>
      </div>

      {dialogState.open && (
        <McpServerDialog
          editing={dialogState.editing}
          initialMode={dialogState.mode}
          installedTargets={installedTargets}
          projectPath={projectPath}
          onClose={() => setDialogState({ open: false, editing: null, mode: 'form' })}
          onSaved={(next) => setServers(next)}
          onRequestDelete={(server) => {
            setRemoveError('');
            setConfirmDelete(server);
          }}
        />
      )}

      {confirmDelete && (
        <ConfirmDialog
          title="Remove MCP server?"
          icon={<Trash2 size={17} />}
          description={`Remove “${confirmDelete.name}” from ${confirmDelete.targetLabel} (${confirmDelete.sourceLabel})?`}
          confirmLabel="Remove"
          loadingText="Removing…"
          pending={removing}
          error={removeError}
          onConfirm={confirmRemoveServer}
          onClose={() => setConfirmDelete(null)}
        />
      )}
    </div>
  );
}
