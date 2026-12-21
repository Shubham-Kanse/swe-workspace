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

export interface McpListPayload {
  servers: McpServerEntry[];
  installedTargets: McpTarget[];
}

export interface SaveMcpInput {
  name: string;
  targets: McpTarget[];
  scope: McpScope;
  transport: McpTransport;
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

async function request<T>(path = '', options?: RequestInit): Promise<T> {
  const response = await fetch(`/api/agent-mcp${path}`, {
    ...options,
    headers: {
      'X-SWE-Workspace': 'agent-mcp',
      'Content-Type': 'application/json',
      ...options?.headers,
    },
  });
  if (!response.headers.get('Content-Type')?.includes('application/json')) {
    throw new Error('The local MCP server manager is unavailable.');
  }
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? 'MCP operation failed.');
  return data as T;
}

export function listMcpServers(cwd?: string): Promise<McpListPayload> {
  const query = cwd ? `?${new URLSearchParams({ cwd })}` : '';
  return request<McpListPayload>(query);
}

export function saveMcpServer(input: SaveMcpInput): Promise<McpListPayload> {
  return request<McpListPayload>('', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function toggleMcpServer(
  target: McpTarget,
  scope: McpScope,
  name: string,
  enabled: boolean,
  projectPath?: string,
): Promise<McpListPayload> {
  return request<McpListPayload>('/toggle', {
    method: 'POST',
    body: JSON.stringify({ target, scope, name, enabled, projectPath }),
  });
}

export function removeMcpServer(
  target: McpTarget,
  scope: McpScope,
  name: string,
  sourceLabel?: string,
  projectPath?: string,
): Promise<McpListPayload> {
  return request<McpListPayload>('', {
    method: 'DELETE',
    body: JSON.stringify({ target, scope, name, sourceLabel, projectPath }),
  });
}
