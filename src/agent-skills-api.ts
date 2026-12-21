export type SkillTarget = 'agents' | 'claude' | 'codex' | 'kiro';

export interface InstalledSkill {
  id: string;
  name: string;
  description: string;
  content: string;
  path: string;
  dirName: string;
  target: SkillTarget;
  targetLabel: string;
  scope: 'global' | 'project';
  enabled: boolean;
}

export interface DiscoveredGithubSkill {
  name: string;
  description: string;
  relPath: string;
  content: string;
}

export interface GithubInspectResult {
  importId: string;
  repo: string;
  ref?: string;
  skills: DiscoveredGithubSkill[];
}

async function request<T>(path = '', options?: RequestInit): Promise<T> {
  const response = await fetch(`/api/agent-skills${path}`, {
    ...options,
    headers: { 'X-SWE-Workspace': 'agent-skills', 'Content-Type': 'application/json', ...options?.headers },
  });
  if (!response.headers.get('Content-Type')?.includes('application/json')) {
    throw new Error('The local skills server is unavailable.');
  }
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? 'Skill operation failed.');
  return data;
}

function cwdQuery(cwd?: string) {
  return cwd ? `?${new URLSearchParams({ cwd })}` : '';
}

export async function listInstalledSkills(cwd?: string): Promise<InstalledSkill[]> {
  const result = await request<{ skills: InstalledSkill[] }>(cwdQuery(cwd));
  return result.skills;
}

export async function createManualSkill(name: string, content: string, target: SkillTarget = 'agents', scope: 'global' | 'project' = 'global', cwd?: string) {
  const result = await request<{ skills: InstalledSkill[] }>(cwdQuery(cwd), {
    method: 'POST',
    body: JSON.stringify({ name, content, target, scope }),
  });
  return result.skills;
}

export async function saveInstalledSkill(path: string, content: string, cwd?: string) {
  const result = await request<{ skills: InstalledSkill[] }>(`/save${cwdQuery(cwd)}`, {
    method: 'POST',
    body: JSON.stringify({ path, content }),
  });
  return result.skills;
}

export async function toggleInstalledSkill(path: string, enabled: boolean, cwd?: string) {
  const result = await request<{ skills: InstalledSkill[] }>(`/toggle${cwdQuery(cwd)}`, {
    method: 'POST',
    body: JSON.stringify({ path, enabled }),
  });
  return result.skills;
}

export async function removeInstalledSkill(path: string, cwd?: string) {
  const result = await request<{ skills: InstalledSkill[] }>(cwdQuery(cwd), {
    method: 'DELETE',
    body: JSON.stringify({ path }),
  });
  return result.skills;
}

export function inspectGithubSkills(source: string): Promise<GithubInspectResult> {
  return request<GithubInspectResult>('/github/inspect', {
    method: 'POST',
    body: JSON.stringify({ source }),
  });
}

export async function importGithubSkills(
  importId: string,
  paths: string[],
  targets: SkillTarget[],
  scope: 'global' | 'project' = 'global',
  cwd?: string,
) {
  const result = await request<{ installed: string[]; skills: InstalledSkill[] }>(`/github/import${cwdQuery(cwd)}`, {
    method: 'POST',
    body: JSON.stringify({ importId, paths, targets, scope }),
  });
  return result;
}
