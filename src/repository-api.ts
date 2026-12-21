import { useEffect, useState } from 'react';

export interface TreeResult {
  path: string;
  parent: string | null;
  entries: { name: string; path: string; kind: 'directory' | 'file' }[];
}

export async function fetchRepositoryTree(root: string, path = '', signal?: AbortSignal): Promise<TreeResult> {
  const query = new URLSearchParams({ root, action: 'tree', path });
  const response = await fetch(`/api/repository?${query}`, {
    headers: { 'X-SWE-Workspace': 'repository' },
    signal,
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? 'Could not load repository.');
  return data as TreeResult;
}
export function useRepository<T>(root: string, action: string, path = '') {
  const [revision, setRevision] = useState(0);
  const key = JSON.stringify([root, action, path, revision]);
  const [result, setResult] = useState<{ key: string; data?: T; error?: string } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ root, action, path });
    async function read() {
      try {
        const response = await fetch(`/api/repository?${query}`, {
          headers: { 'X-SWE-Workspace': 'repository' },
          signal: controller.signal,
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error ?? 'Could not load repository.');
        if (!controller.signal.aborted) setResult({ key, data });
      } catch (error) {
        if (!controller.signal.aborted)
          setResult({
            key,
            error: error instanceof Error ? error.message : 'Could not load repository.',
          });
      }
    }
    void read();
    return () => controller.abort();
  }, [root, action, path, revision, key]);

  return {
    data: result?.key === key ? result.data : undefined,
    error: result?.key === key ? result.error : undefined,
    refresh: () => setRevision((value) => value + 1),
  };
}

export async function createWorktree(root: string, branch: string) {
  const response = await fetch('/api/repository', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-SWE-Workspace': 'repository' },
    body: JSON.stringify({ root, action: 'create-worktree', branch }),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? 'Could not create worktree.');
  return data.worktree as { name: string; path: string; branch: string };
}

export async function saveRepositoryFile(root: string, path: string, content: string) {
  const response = await fetch('/api/repository', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-SWE-Workspace': 'repository' },
    body: JSON.stringify({ root, action: 'save-file', path, content }),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? 'Could not save file.');
  return data as { name: string; path: string };
}

export interface RepoFileHit {
  kind: 'file';
  repoPath: string;
  repoName: string;
  path: string;
  name: string;
  score: number;
}

export interface RepoTextHit {
  kind: 'text';
  repoPath: string;
  repoName: string;
  path: string;
  name: string;
  line: number;
  text: string;
  score: number;
}

export interface RepoWorktreeHit {
  repoPath: string;
  repoName: string;
  path: string;
  name: string;
  branch: string;
}

export interface WorkspaceSymbolHit {
  kind: 'symbol';
  symbolKind: string;
  name: string;
  repoPath: string;
  repoName: string;
  path: string;
  fileName: string;
  line: number;
  text: string;
  score: number;
}

export interface RepoSearchResult {
  query: string;
  files: RepoFileHit[];
  text: RepoTextHit[];
  worktrees: RepoWorktreeHit[];
  symbols?: WorkspaceSymbolHit[];
}

export async function searchRepositories(
  roots: { path: string; name: string }[],
  query: string,
  mode: 'all' | 'files' | 'text' | 'repos' | 'symbols',
  includeNonProject: boolean,
  signal?: AbortSignal,
  regex = false,
): Promise<RepoSearchResult> {
  if (!roots.length) return { query, files: [], text: [], worktrees: [], symbols: [] };
  const response = await fetch('/api/repository', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-SWE-Workspace': 'repository' },
    body: JSON.stringify({ action: 'search', roots, query, mode, includeNonProject, regex }),
    signal,
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? 'Could not search repositories.');
  return data as RepoSearchResult;
}

export type SemanticRefKind = 'definition' | 'parent' | 'import' | 'extends' | 'call' | 'type' | 'reference';

export interface SemanticLocation {
  repoPath: string;
  repoName: string;
  path: string;
  name: string;
  line: number;
  text: string;
  kind: SemanticRefKind;
  symbolKind?: string;
}

export interface SymbolInspectResult {
  symbol: string;
  definitions: SemanticLocation[];
  parents: SemanticLocation[];
  usages: SemanticLocation[];
  totalUsages: number;
}

export async function inspectRepositorySymbol(
  params: {
    root: string;
    path: string;
    symbol: string;
    heritageHints?: string[];
    roots?: { path: string; name: string }[];
  },
  signal?: AbortSignal,
): Promise<SymbolInspectResult> {
  const response = await fetch('/api/repository', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-SWE-Workspace': 'repository' },
    body: JSON.stringify({ action: 'symbol-inspect', ...params }),
    signal,
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? 'Could not inspect symbol.');
  return data as SymbolInspectResult;
}

export interface RepoFilePreview {
  name: string;
  path: string;
  kind: 'text' | 'image' | 'pdf' | 'audio' | 'video' | 'binary';
  content?: string;
  dataUrl?: string;
  size?: number;
  extension?: string;
  mime?: string;
}

export function rawRepositoryFileUrl(root: string, path: string): string {
  const query = new URLSearchParams({ root, action: 'raw', path });
  return `/api/repository?${query}`;
}

export async function fetchRepositoryFile(
  root: string,
  path: string,
  signal?: AbortSignal,
): Promise<RepoFilePreview> {
  const query = new URLSearchParams({ root, action: 'file', path });
  const response = await fetch(`/api/repository?${query}`, {
    headers: { 'X-SWE-Workspace': 'repository' },
    signal,
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? 'Could not preview file.');
  return data as RepoFilePreview;
}
