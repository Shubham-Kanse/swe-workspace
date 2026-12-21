async function repoPost<T>(body: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/api/repository', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-SWE-Workspace': 'repository' },
    body: JSON.stringify(body),
    signal,
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? 'Operation failed.');
  return data as T;
}

export interface CodeVisionCount {
  usages: number;
  inheritors: number;
}

export function fetchCodeVision(root: string, path: string, symbols: string[], signal?: AbortSignal) {
  return repoPost<{ counts: Record<string, CodeVisionCount> }>({ action: 'code-vision', root, path, symbols }, signal);
}

export interface QuickDocResult {
  symbol: string;
  found: boolean;
  repoPath?: string;
  repoName?: string;
  path?: string;
  name?: string;
  line?: number;
  signature?: string;
  doc?: string;
}

export function fetchQuickDoc(root: string, path: string, symbol: string, signal?: AbortSignal) {
  return repoPost<QuickDocResult>({ action: 'quick-doc', root, path, symbol }, signal);
}

export interface HierarchyNode {
  repoPath: string;
  repoName: string;
  path: string;
  name: string;
  line: number;
  text: string;
  relation: string;
}

export interface HierarchyResult {
  symbol: string;
  mode: 'call' | 'type' | 'method' | 'implementations' | 'type-declaration' | 'super' | 'test';
  isTest?: boolean;
  items: HierarchyNode[];
  secondary: HierarchyNode[];
}

export function fetchHierarchy(
  root: string,
  path: string,
  symbol: string,
  mode: HierarchyResult['mode'],
  heritageHints?: string[],
  signal?: AbortSignal,
) {
  return repoPost<HierarchyResult>({ action: 'hierarchy', root, path, symbol, mode, heritageHints }, signal);
}

export interface DataFlowDepsResult {
  path: string;
  symbol: string;
  imports: { specifier: string; line: number; text: string }[];
  dependents: { repoPath: string; repoName: string; path: string; name: string; line: number; text: string }[];
  flow: { line: number; kind: 'origin' | 'write' | 'read' | 'return' | 'pass'; text: string }[];
}

export function fetchDataFlowAndDeps(root: string, path: string, symbol: string) {
  return repoPost<DataFlowDepsResult>({ action: 'dataflow-deps', root, path, symbol });
}

export interface StructuralHit {
  repoPath: string;
  repoName: string;
  path: string;
  name: string;
  line: number;
  text: string;
}

export function runStructuralSearch(root: string, pattern: string) {
  return repoPost<{ pattern: string; hits: StructuralHit[] }>({ action: 'structural-search', root, pattern });
}

export interface RefactorPreviewChange {
  repoPath: string;
  path: string;
  name: string;
  line: number;
  before: string;
  after: string;
}

export interface RefactorPreviewResult {
  symbol: string;
  newName: string;
  mode: 'rename' | 'safe-delete';
  total: number;
  changes: RefactorPreviewChange[];
}

export function previewRefactor(root: string, symbol: string, newName: string, mode: 'rename' | 'safe-delete') {
  return repoPost<RefactorPreviewResult>({ action: 'refactor-preview', root, symbol, newName, mode });
}

export function applyRefactor(root: string, symbol: string, newName: string, locations: { path: string; line: number }[]) {
  return repoPost<{ filesUpdated: number; linesUpdated: number }>({ action: 'refactor-apply', root, symbol, newName, locations });
}

export interface ProjectProblem {
  severity: 'error' | 'warning' | 'info';
  path: string;
  line: number;
  message: string;
  rule: string;
}

export function inspectProjectCode(root: string) {
  return repoPost<{ problems: ProjectProblem[]; scannedFiles: number }>({ action: 'inspect-code', root });
}

export interface BlameLine {
  line: number;
  hash: string;
  author: string;
  time: string;
  summary: string;
}

export interface GitGutterChanges {
  added: number[];
  modified: number[];
  deleted: number[];
}

export function fetchGitGutter(root: string, path: string, signal?: AbortSignal) {
  return repoPost<GitGutterChanges>({ action: 'git-gutter', root, path }, signal);
}

export function fetchGitBlame(root: string, path: string) {
  return repoPost<{ path: string; lines: BlameLine[] }>({ action: 'git-blame', root, path });
}

export interface FileCommit {
  shortHash: string;
  hash: string;
  subject: string;
  author: string;
  date: string;
}

export function fetchFileHistory(root: string, path: string) {
  return repoPost<{ path: string; commits: FileCommit[] }>({ action: 'file-history', root, path });
}

export function fetchCommitDiff(root: string, hash: string) {
  return repoPost<{ hash: string; diff: string }>({ action: 'commit-diff', root, hash });
}

export function fetchFileDiff(root: string, path: string, ignoreWhitespace = false, ref?: string) {
  return repoPost<{ path: string; original: string; modified: string; unified: string }>({
    action: 'file-diff',
    root,
    path,
    ignoreWhitespace,
    ref,
  });
}

export function fetchCompareFiles(root: string, pathA: string, pathB: string) {
  return repoPost<{ pathA: string; pathB: string; original: string; modified: string }>({
    action: 'compare-files',
    root,
    pathA,
    pathB,
  });
}

export function gitCommitChanges(root: string, message: string, files?: string[]) {
  return repoPost<{ ok: boolean; output: string }>({ action: 'git-commit', root, message, files });
}

export function gitPushChanges(root: string) {
  return repoPost<{ ok: boolean; output: string }>({ action: 'git-push', root });
}

export function gitRollbackChanges(root: string, path?: string) {
  return repoPost<{ ok: boolean; path?: string }>({ action: 'git-rollback', root, path });
}

export function fetchGitConflicts(root: string) {
  return repoPost<{ files: string[] }>({ action: 'git-conflicts', root });
}

export function createWorktreeWithSetup(root: string, branch: string, copySetup: boolean, initScript?: string) {
  return repoPost<{ worktree: { path: string; name: string; branch: string }; copied: string[]; initOutput: string }>({
    action: 'create-worktree',
    root,
    branch,
    copySetup,
    initScript,
  });
}

export interface ProjectTask {
  id: string;
  label: string;
  command: string;
  kind: 'run' | 'build' | 'test' | 'task';
}

export interface ProjectDependency {
  ecosystem: string;
  name: string;
  version: string;
  section: string;
}

export function fetchProjectTasks(root: string) {
  return repoPost<{ tasks: ProjectTask[]; dependencies: ProjectDependency[] }>({ action: 'project-tasks', root });
}

export interface RunResult {
  command: string;
  exitCode: number;
  durationMs: number;
  output: string;
  stackFrames: { path: string; line: number; text: string }[];
  tests: { name: string; status: 'passed' | 'failed' | 'skipped' }[];
}

export function runProjectCommand(root: string, command: string) {
  return repoPost<RunResult>({ action: 'run-command', root, command });
}

export function evalRuntimeExpression(root: string, expression: string, runtime: 'node' | 'python' = 'node') {
  return repoPost<{ ok: boolean; result: string }>({ action: 'eval-expression', root, expression, runtime });
}

export function createTestFile(root: string, path: string) {
  return repoPost<{ path: string; name: string; created: boolean }>({ action: 'create-test', root, path });
}

export interface AiQuickAskResult {
  ok: boolean;
  provider: string;
  answer: string;
  error?: string;
}

export interface QuickAiModelOption {
  id: string;
  label: string;
  defaultEffort?: string;
  efforts: string[];
}

export function fetchQuickAiModels(provider: string, signal?: AbortSignal) {
  return repoPost<{ provider: string; models: QuickAiModelOption[] }>({ action: 'ai-models', provider }, signal);
}

export function askAiInline(
  root: string,
  prompt: string,
  provider?: string,
  signal?: AbortSignal,
  model?: string,
  effort?: string,
) {
  return repoPost<AiQuickAskResult>({ action: 'ai-quick-ask', root, prompt, provider, model, effort }, signal);
}
