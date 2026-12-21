import { readRepositoryBytes, resolveRepositoryPath } from './repository-paths.ts';
import { isWorkspaceRequest } from './local-http.ts';
import { execFile } from 'node:child_process';
import { readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import { basename, dirname, extname, isAbsolute, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { Plugin, PreviewServer, ViteDevServer } from 'vite';
import { inspectSymbolPayload, searchRepoSymbolsPayload } from './code-intel.ts';
import {
  aiQuickAsk,
  listQuickAiModels,
  analyzeDataFlowAndDeps,
  codeVisionBatch,
  createTestFileStub,
  createWorktreeWithSetup,
  evaluateExpression,
  getHierarchies,
  getQuickDoc,
  gitBlame,
  gitCommit,
  gitCommitDiff,
  gitCompareFiles,
  gitConflicts,
  gitFileDiff,
  gitFileGutterChanges,
  gitFileHistory,
  gitPush,
  gitRollback,
  inspectProjectCode,
  listProjectTasks,
  refactorApply,
  refactorPreview,
  runProjectCommand,
  structuralSearch,
} from './ide-services.ts';

const run = promisify(execFile);

async function resolveEntry(root: string, path: string) {
  return (await resolveRepositoryPath(root, path)).abs;
}

async function sourceTree(root: string, path: string) {
  const folder = await resolveEntry(root, path);
  const entries = await readdir(folder, { withFileTypes: true });
  return {
    path: relative(root, folder),
    parent: folder === root ? null : relative(root, dirname(folder)),
    entries: entries
      .filter(
        (entry) =>
          entry.name !== '.git' &&
          !entry.isSymbolicLink() &&
          (entry.isDirectory() || entry.isFile()),
      )
      .map((entry) => ({
        name: entry.name,
        path: relative(root, resolve(folder, entry.name)),
        kind: entry.isDirectory() ? 'directory' : 'file',
      }))
      .sort((a, b) =>
        a.kind === b.kind
          ? a.name.localeCompare(b.name, undefined, { numeric: true })
          : a.kind === 'directory'
            ? -1
            : 1,
      ),
  };
}

const imageMimes: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.avif': 'image/avif',
};

const audioMimes: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
};

const videoMimes: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.m4v': 'video/mp4',
};

const rawAssetMimes: Record<string, string> = {
  ...imageMimes,
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  ...audioMimes,
  ...videoMimes,
};

async function rawImageFile(root: string, requestedPath: string) {
  const clean = requestedPath.split(/[?#]/)[0].replace(/^\/+/, '');
  if (!clean) throw new Error('File path is missing.');
  const mime = rawAssetMimes[extname(clean).toLowerCase()];
  if (!mime) throw new Error('This file type cannot be streamed raw.');

  let file: string;
  try {
    file = await resolveEntry(root, clean);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT' && requestedPath.startsWith('/')) {
      file = await resolveEntry(root, `public/${clean}`);
    } else {
      throw error;
    }
  }

  const info = await stat(file);
  if (!info.isFile() || info.size > 30_000_000) {
    throw new Error('This file is too large to preview.');
  }
  return { mime, bytes: await readFile(file) };
}

async function sourceFile(root: string, path: string) {
  const file = await resolveEntry(root, path);
  const info = await stat(file);
  if (!info.isFile()) throw new Error('Only files can be previewed.');
  const ext = extname(file).toLowerCase();
  const rel = relative(root, file);
  const name = basename(file);

  const imageMime = imageMimes[ext];
  if (imageMime) {
    if (info.size > 5_000_000) throw new Error('This image is too large to preview.');
    const bytes = await readFile(file);
    return {
      name,
      path: rel,
      kind: 'image' as const,
      dataUrl: `data:${imageMime};base64,${bytes.toString('base64')}`,
    };
  }
  if (ext === '.pdf') {
    return { name, path: rel, kind: 'pdf' as const, size: info.size };
  }
  if (audioMimes[ext]) {
    return { name, path: rel, kind: 'audio' as const, mime: audioMimes[ext], size: info.size };
  }
  if (videoMimes[ext]) {
    return { name, path: rel, kind: 'video' as const, mime: videoMimes[ext], size: info.size };
  }
  if (info.size > 1_000_000) {
    return { name, path: rel, kind: 'binary' as const, extension: ext, size: info.size };
  }
  const bytes = await readFile(file);
  if (bytes.includes(0)) {
    return { name, path: rel, kind: 'binary' as const, extension: ext, size: info.size };
  }
  try {
    return {
      name,
      path: rel,
      kind: 'text' as const,
      content: new TextDecoder('utf-8', { fatal: true }).decode(bytes),
    };
  } catch {
    return { name, path: rel, kind: 'binary' as const, extension: ext, size: info.size };
  }
}

async function saveSourceFile(root: string, path: unknown, content: unknown) {
  if (typeof path !== 'string' || !path) throw new Error('Select a file to save.');
  if (typeof content !== 'string' || content.length > 2_000_000) {
    throw new Error('This file is too large to save.');
  }
  const file = await resolveEntry(root, path);
  const info = await stat(file);
  if (!info.isFile()) throw new Error('Only existing files can be edited.');
  await writeFile(file, content, 'utf8');
  return { name: basename(file), path: relative(root, file) };
}

async function readmeFile(root: string) {
  const entries = await readdir(root, { withFileTypes: true });
  const match =
    entries.find((entry) => entry.isFile() && entry.name === 'README.md') ??
    entries.find((entry) => entry.isFile() && entry.name.toLowerCase() === 'readme.md');
  if (!match) return { found: false as const };
  const file = await sourceFile(root, match.name);
  if (file.kind !== 'text') return { found: false as const };
  return { found: true as const, name: file.name, path: file.path, content: file.content };
}

async function git(root: string, args: string[]) {
  const { stdout } = await run('git', ['-C', root, '-c', 'core.fsmonitor=false', ...args], {
    timeout: 5000,
    maxBuffer: 2_000_000,
    encoding: 'utf8',
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
  });
  return stdout;
}

async function gitView(root: string, action: string) {
  try {
    await git(root, ['rev-parse', '--is-inside-work-tree']);
  } catch {
    return { available: false, message: 'This folder is not a Git repository.' };
  }
  if (action === 'commits') {
    const text = await git(root, ['log', '-40', '--format=%h%x1f%s%x1f%an%x1f%ar']).catch(() => '');
    return {
      available: true,
      commits: text
        .split('\n')
        .filter(Boolean)
        .map((line) => {
          const [hash, subject, author, date] = line.split('\x1f');
          return { hash, subject, author, date };
        }),
    };
  }
  if (action === 'worktrees') {
    const text = await git(root, ['worktree', 'list', '--porcelain', '-z']);
    return {
      available: true,
      worktrees: text
        .split('\0\0')
        .filter(Boolean)
        .flatMap((record) => {
          const fields = record.split('\0');
          const path = fields.find((field) => field.startsWith('worktree '))?.slice(9);
          if (!path) return [];
          const branch =
            fields
              .find((field) => field.startsWith('branch '))
              ?.slice(7)
              .replace(/^refs\/heads\//, '') ?? 'Detached HEAD';
          return [{ path, name: basename(path), branch }];
        }),
    };
  }
  const [status, staged, unstaged] = await Promise.all([
    git(root, ['status', '--porcelain=v1', '-z', '-uall']),
    git(root, ['diff', '--cached', '--no-color', '--no-ext-diff', '--no-textconv']),
    git(root, ['diff', '--no-color', '--no-ext-diff', '--no-textconv']),
  ]);
  const records = status.split('\0').filter(Boolean);
  const statusFiles: { code: string; path: string }[] = [];
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (record.length < 4) continue;
    const code = record.slice(0, 2);
    statusFiles.push({ code: code.trim() || 'M', path: record.slice(3) });
    // In porcelain -z format, renamed/copied entries put the source path next.
    if (/[RC]/.test(code)) index += 1;
  }
  return { available: true, status: statusFiles.map(({ code, path }) => `${code} ${path}`).join('\n'), statusFiles, staged, unstaged };
}

async function readJson(request: IncomingMessage) {
  let body = '';
  request.setEncoding('utf8');
  for await (const chunk of request) {
    body += chunk;
    if (body.length > 2_500_000) throw new Error('Repository request is too large.');
  }
  return JSON.parse(body);
}

async function createWorktree(root: string, rawBranch: unknown) {
  if (typeof rawBranch !== 'string' || !rawBranch.trim()) {
    throw new Error('Enter a branch name for the new worktree.');
  }
  const branch = rawBranch.trim();
  try {
    await git(root, ['rev-parse', '--is-inside-work-tree']);
  } catch {
    throw new Error('This folder is not a Git repository.');
  }
  try {
    await git(root, ['check-ref-format', '--branch', branch]);
  } catch {
    throw new Error('Enter a valid Git branch name.');
  }
  const slug = branch.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  if (!slug) throw new Error('Enter a valid Git branch name.');
  const targetPath = resolve(dirname(root), `${basename(root)}-${slug}`);
  try {
    await stat(targetPath);
    throw new Error('A folder for this worktree already exists.');
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
  }
  let branchExists = false;
  try {
    await git(root, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]);
    branchExists = true;
  } catch {
    branchExists = false;
  }
  await git(root, branchExists ? ['worktree', 'add', targetPath, branch] : ['worktree', 'add', '-b', branch, targetPath]);
  const realTarget = await realpath(targetPath);
  return { worktree: { path: realTarget, name: basename(realTarget), branch } };
}

async function listGitWorktrees(root: string): Promise<{ path: string; name: string; branch: string }[]> {
  try {
    await git(root, ['rev-parse', '--is-inside-work-tree']);
    const text = await git(root, ['worktree', 'list', '--porcelain', '-z']);
    return text
      .split('\0\0')
      .filter(Boolean)
      .flatMap((record) => {
        const fields = record.split('\0');
        const path = fields.find((field) => field.startsWith('worktree '))?.slice(9);
        if (!path) return [];
        const branch =
          fields
            .find((field) => field.startsWith('branch '))
            ?.slice(7)
            .replace(/^refs\/heads\//, '') ?? 'Detached HEAD';
        return [{ path, name: basename(path), branch }];
      });
  } catch {
    return [];
  }
}

const SKIP_DIRS_DEFAULT = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
  'coverage',
  'target',
  '.venv',
  'venv',
  '__pycache__',
]);

async function walkFiles(root: string, includeNonProject: boolean, maxFiles = 12_000): Promise<string[]> {
  const results: string[] = [];
  const queue: string[] = [''];
  while (queue.length > 0 && results.length < maxFiles) {
    const dirRel = queue.shift()!;
    const dirAbs = dirRel ? resolve(root, dirRel) : root;
    const entries = await readdir(dirAbs, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.name === '.git' || entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!includeNonProject && SKIP_DIRS_DEFAULT.has(entry.name)) continue;
        queue.push(dirRel ? `${dirRel}/${entry.name}` : entry.name);
      } else if (entry.isFile()) {
        results.push(dirRel ? `${dirRel}/${entry.name}` : entry.name);
        if (results.length >= maxFiles) break;
      }
    }
  }
  return results;
}

async function listRepoFiles(root: string, includeNonProject: boolean): Promise<string[]> {
  if (!includeNonProject) {
    try {
      const stdout = await git(root, ['ls-files', '-z', '-co', '--exclude-standard']);
      const files = stdout.split('\0').filter((item) => item && !item.startsWith('.git/'));
      return files.slice(0, 20_000);
    } catch {
      // Fall back to filesystem walk for non-git directories.
    }
  }
  return walkFiles(root, includeNonProject);
}

function subsequenceScore(needle: string, haystack: string): number {
  if (needle.length < 2 || needle.length > haystack.length) return 0;
  let matched = 0;
  for (const ch of haystack) {
    if (ch === needle[matched]) {
      matched += 1;
      if (matched === needle.length) return 180;
    }
  }
  return 0;
}

function scoreFilePath(relPath: string, queryLower: string, tokens: string[]): number {
  const name = basename(relPath);
  const nameLower = name.toLowerCase();
  const pathLower = relPath.toLowerCase();
  const depth = relPath.split('/').length;

  if (tokens.length === 0) {
    let base = 500 - depth * 40;
    if (/^(agents|readme|claude)\.md$/i.test(name)) base += 300;
    if (/^package\.json$/i.test(name)) base += 200;
    return base;
  }

  if (tokens.length === 1 && !pathLower.includes(tokens[0])) {
    const fuzzy = subsequenceScore(tokens[0], nameLower);
    return fuzzy > 0 ? fuzzy - depth * 4 : 0;
  }
  if (!tokens.every((token) => pathLower.includes(token))) return 0;

  let score = 400;
  if (nameLower === queryLower) score += 10_000;
  else if (nameLower.startsWith(queryLower)) score += 4_500;
  else if (tokens.every((token) => nameLower.includes(token))) score += 2_200;
  else if (tokens.some((token) => nameLower.includes(token))) score += 900;

  score -= depth * 12;
  score -= Math.min(relPath.length, 160);
  return score;
}

async function searchTextInRoot(
  root: string,
  repoName: string,
  files: string[],
  tokens: string[],
  queryLower: string,
  includeNonProject: boolean,
  maxHits = 25,
  rawQuery = '',
  useRegex = false,
): Promise<{ kind: 'text'; repoPath: string; repoName: string; path: string; name: string; line: number; text: string; score: number }[]> {
  if (!tokens.length && !rawQuery) return [];
  const hits: { kind: 'text'; repoPath: string; repoName: string; path: string; name: string; line: number; text: string; score: number }[] = [];
  if (!includeNonProject || useRegex) {
    try {
      const inGit = await git(root, ['rev-parse', '--is-inside-work-tree']).then(() => true, () => false);
      if (!inGit && !useRegex) throw new Error('Use filesystem search.');
      const primary = useRegex ? rawQuery : tokens[0];
      const grepArgs = ['-C', root, '-c', 'core.fsmonitor=false', 'grep', ...(!inGit || includeNonProject ? ['--no-index'] : []), '-n', '-I', '--no-color', useRegex ? '-E' : '-F', '-i', '-m', '6', '-e', primary];
      const { stdout } = await run(
        'git',
        grepArgs,
        {
          timeout: 3500,
          maxBuffer: 2_000_000,
          encoding: 'utf8',
          env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
        },
      ).catch((error: { code?: number; stdout?: string }) => {
        if (error?.code === 1) return { stdout: '' };
        throw error;
      });
      for (const rawLine of stdout.split('\n')) {
        if (!rawLine) continue;
        const firstColon = rawLine.indexOf(':');
        if (firstColon <= 0) continue;
        const secondColon = rawLine.indexOf(':', firstColon + 1);
        if (secondColon <= firstColon) continue;
        const filePath = rawLine.slice(0, firstColon);
        const lineNum = Number(rawLine.slice(firstColon + 1, secondColon));
        const content = rawLine.slice(secondColon + 1);
        if (!Number.isFinite(lineNum) || lineNum <= 0) continue;
        const lower = content.toLowerCase();
        if (!useRegex && !tokens.every((token) => lower.includes(token))) continue;
        const trimmed = content.trim();
        const snippet = trimmed.length > 160 ? `${trimmed.slice(0, 159)}…` : trimmed;
        const score = (lower.includes(queryLower) ? 1200 : 700) - Math.min(filePath.length, 100);
        hits.push({
          kind: 'text',
          repoPath: root,
          repoName,
          path: filePath,
          name: basename(filePath),
          line: lineNum,
          text: snippet,
          score,
        });
        if (hits.length >= maxHits) break;
      }
      return hits;
    } catch {
      // Never run unbounded user-supplied regular expressions on the server event loop.
      if (useRegex) return [];
    }
  }

  for (const relPath of files.slice(0, 800)) {
    if (hits.length >= maxHits) break;
    const bytes = await readRepositoryBytes(root, relPath);
    if (!bytes) continue;
    const lines = bytes.toString('utf8').split(/\r?\n/);
    for (let idx = 0; idx < lines.length; idx += 1) {
      const lineText = lines[idx];
      const lower = lineText.toLowerCase();
      if (!tokens.every((token) => lower.includes(token))) continue;
      const trimmed = lineText.trim();
      const snippet = trimmed.length > 160 ? `${trimmed.slice(0, 159)}…` : trimmed;
      hits.push({
        kind: 'text',
        repoPath: root,
        repoName,
        path: relPath,
        name: basename(relPath),
        line: idx + 1,
        text: snippet,
        score: lower.includes(queryLower) ? 1100 : 650,
      });
      if (hits.length >= maxHits) break;
    }
  }
  return hits;
}

async function searchRepositoriesPayload(body: Record<string, unknown>) {
  const rawRoots = Array.isArray(body.roots) ? body.roots : [];
  const rawQuery = typeof body.query === 'string' ? body.query.trim().slice(0, 200) : '';
  const queryLower = rawQuery.toLowerCase();
  const tokens = [...new Set(queryLower.split(/\s+/).filter(Boolean))].slice(0, 6);
  const mode =
    body.mode === 'files' || body.mode === 'text' || body.mode === 'repos' || body.mode === 'symbols'
      ? body.mode
      : 'all';
  const includeNonProject = Boolean(body.includeNonProject);
  const useRegex = Boolean(body.regex);

  const validRoots: { path: string; name: string }[] = [];
  const seenRoots = new Set<string>();
  for (const item of rawRoots.slice(0, 20)) {
    const candidate = item && typeof item === 'object' ? (item as Record<string, unknown>) : null;
    if (!candidate || typeof candidate.path !== 'string' || !isAbsolute(candidate.path)) continue;
    const resolved = await realpath(candidate.path).catch(() => null);
    if (!resolved || seenRoots.has(resolved)) continue;
    const info = await stat(resolved).catch(() => null);
    if (!info?.isDirectory()) continue;
    seenRoots.add(resolved);
    validRoots.push({
      path: resolved,
      name: typeof candidate.name === 'string' && candidate.name.trim() ? candidate.name.trim() : basename(resolved),
    });
  }

  const allFiles: { kind: 'file'; repoPath: string; repoName: string; path: string; name: string; score: number }[] = [];
  const allText: { kind: 'text'; repoPath: string; repoName: string; path: string; name: string; line: number; text: string; score: number }[] = [];
  const allWorktrees: { repoPath: string; repoName: string; path: string; name: string; branch: string }[] = [];

  await Promise.all(
    validRoots.map(async ({ path: root, name: repoName }) => {
      const needFiles = mode === 'all' || mode === 'files' || (mode === 'text' && tokens.length > 0);
      const [files, worktrees] = await Promise.all([
        needFiles ? listRepoFiles(root, includeNonProject) : Promise.resolve([]),
        mode === 'all' || mode === 'repos' ? listGitWorktrees(root) : Promise.resolve([]),
      ]);

      for (const wt of worktrees) {
        allWorktrees.push({ repoPath: root, repoName, ...wt });
      }

      if (mode === 'all' || mode === 'files') {
        const matchedFiles: { kind: 'file'; repoPath: string; repoName: string; path: string; name: string; score: number }[] = [];
        for (const relPath of files) {
          const score = scoreFilePath(relPath, queryLower, tokens);
          if (score > 0) {
            matchedFiles.push({
              kind: 'file',
              repoPath: root,
              repoName,
              path: relPath,
              name: basename(relPath),
              score,
            });
          }
        }
        matchedFiles.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
        allFiles.push(...matchedFiles.slice(0, 40));
      }

      const minTextLen = mode === 'text' ? 1 : 2;
      if ((mode === 'all' || mode === 'text') && rawQuery.length >= minTextLen && (tokens.length > 0 || useRegex)) {
        const textHits = await searchTextInRoot(root, repoName, files, tokens, queryLower, includeNonProject, 25, rawQuery, useRegex);
        allText.push(...textHits);
      }
    }),
  );

  allFiles.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  allText.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));

  const symbols =
    mode === 'symbols' || (mode === 'all' && tokens.length > 0)
      ? await searchRepoSymbolsPayload(body)
      : [];

  return {
    query: rawQuery,
    files: allFiles.slice(0, 50),
    text: allText.slice(0, 50),
    worktrees: allWorktrees,
    symbols,
  };
}

export function localRepositories(): Plugin {
  function configure(server: ViteDevServer | PreviewServer) {
    server.middlewares.use(async (request, response, next) => {
      const url = new URL(request.url ?? '/', 'http://localhost');
      if (url.pathname !== '/api/repository') return next();
      response.setHeader('Content-Type', 'application/json; charset=utf-8');
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('X-Content-Type-Options', 'nosniff');
      const actionParam = url.searchParams.get('action');
      const isRawAsset = request.method === 'GET' && actionParam === 'raw';
      if (
        !['GET', 'POST'].includes(request.method ?? '') ||
        !isWorkspaceRequest(request, isRawAsset ? undefined : 'repository')
      ) {
        response.statusCode = 403;
        response.end(
          JSON.stringify({ error: 'Repository browsing is available from the local workspace.' }),
        );
        return;
      }
      try {
        if (request.method === 'POST') {
          const body = await readJson(request);
          if (body?.action === 'search') {
            const result = await searchRepositoriesPayload(body);
            response.end(JSON.stringify(result));
            return;
          }
          if (body?.action === 'ai-models') {
            const result = await listQuickAiModels(String(body.provider ?? 'codex'));
            response.end(JSON.stringify(result));
            return;
          }
          if (body?.action === 'symbol-inspect') {
            const result = await inspectSymbolPayload(body);
            response.end(JSON.stringify(result));
            return;
          }
          if (typeof body?.root !== 'string' || !isAbsolute(body.root)) {
            throw new Error('Select a repository first.');
          }
          const root = await realpath(body.root);
          if (!(await stat(root)).isDirectory()) throw new Error('Select a repository folder.');
          if (body.action === 'create-worktree') {
            const result = body.copySetup || body.initScript
              ? await createWorktreeWithSetup(root, String(body.branch ?? ''), Boolean(body.copySetup), typeof body.initScript === 'string' ? body.initScript : undefined)
              : await createWorktree(root, body.branch);
            response.statusCode = 201;
            response.end(JSON.stringify(result));
            return;
          }
          if (body.action === 'save-file') {
            const result = await saveSourceFile(root, body.path, body.content);
            response.end(JSON.stringify(result));
            return;
          }
          if (body.action === 'code-vision') {
            const result = await codeVisionBatch(root, String(body.path ?? ''), Array.isArray(body.symbols) ? body.symbols : []);
            response.end(JSON.stringify(result));
            return;
          }
          if (body.action === 'quick-doc') {
            const result = await getQuickDoc(root, String(body.path ?? ''), String(body.symbol ?? ''));
            response.end(JSON.stringify(result));
            return;
          }
          if (body.action === 'hierarchy') {
            const mode = ['call', 'type', 'method', 'implementations', 'type-declaration', 'super', 'test'].includes(body.mode)
              ? body.mode
              : 'call';
            const result = await getHierarchies(root, String(body.path ?? ''), String(body.symbol ?? ''), mode, Array.isArray(body.heritageHints) ? body.heritageHints : []);
            response.end(JSON.stringify(result));
            return;
          }
          if (body.action === 'dataflow-deps') {
            const result = await analyzeDataFlowAndDeps(root, String(body.path ?? ''), String(body.symbol ?? ''));
            response.end(JSON.stringify(result));
            return;
          }
          if (body.action === 'structural-search') {
            const result = await structuralSearch(root, String(body.pattern ?? ''));
            response.end(JSON.stringify(result));
            return;
          }
          if (body.action === 'refactor-preview') {
            const mode = body.mode === 'safe-delete' ? 'safe-delete' : 'rename';
            const result = await refactorPreview(root, String(body.symbol ?? ''), String(body.newName ?? ''), mode);
            response.end(JSON.stringify(result));
            return;
          }
          if (body.action === 'refactor-apply') {
            const result = await refactorApply(
              root,
              String(body.symbol ?? ''),
              String(body.newName ?? ''),
              Array.isArray(body.locations) ? body.locations : [],
            );
            response.end(JSON.stringify(result));
            return;
          }
          if (body.action === 'inspect-code') {
            const result = await inspectProjectCode(root);
            response.end(JSON.stringify(result));
            return;
          }
          if (body.action === 'git-gutter') {
            const result = await gitFileGutterChanges(root, String(body.path ?? ''));
            response.end(JSON.stringify(result));
            return;
          }
          if (body.action === 'git-blame') {
            const result = await gitBlame(root, String(body.path ?? ''));
            response.end(JSON.stringify(result));
            return;
          }
          if (body.action === 'file-history') {
            const result = await gitFileHistory(root, String(body.path ?? ''));
            response.end(JSON.stringify(result));
            return;
          }
          if (body.action === 'commit-diff') {
            const result = await gitCommitDiff(root, String(body.hash ?? ''));
            response.end(JSON.stringify(result));
            return;
          }
          if (body.action === 'file-diff') {
            const result = await gitFileDiff(root, String(body.path ?? ''), Boolean(body.ignoreWhitespace), typeof body.ref === 'string' ? body.ref : undefined);
            response.end(JSON.stringify(result));
            return;
          }
          if (body.action === 'compare-files') {
            const result = await gitCompareFiles(root, String(body.pathA ?? ''), String(body.pathB ?? ''));
            response.end(JSON.stringify(result));
            return;
          }
          if (body.action === 'git-commit') {
            const result = await gitCommit(root, String(body.message ?? ''), Array.isArray(body.files) ? body.files : undefined);
            response.end(JSON.stringify(result));
            return;
          }
          if (body.action === 'git-push') {
            const result = await gitPush(root);
            response.end(JSON.stringify(result));
            return;
          }
          if (body.action === 'git-rollback') {
            const result = await gitRollback(root, typeof body.path === 'string' && body.path ? body.path : undefined);
            response.end(JSON.stringify(result));
            return;
          }
          if (body.action === 'git-conflicts') {
            const result = await gitConflicts(root);
            response.end(JSON.stringify(result));
            return;
          }
          if (body.action === 'project-tasks') {
            const result = await listProjectTasks(root);
            response.end(JSON.stringify(result));
            return;
          }
          if (body.action === 'run-command') {
            const result = await runProjectCommand(root, String(body.command ?? ''));
            response.end(JSON.stringify(result));
            return;
          }
          if (body.action === 'eval-expression') {
            const result = await evaluateExpression(root, String(body.expression ?? ''), body.runtime === 'python' ? 'python' : 'node');
            response.end(JSON.stringify(result));
            return;
          }
          if (body.action === 'create-test') {
            const result = await createTestFileStub(root, String(body.path ?? ''));
            response.end(JSON.stringify(result));
            return;
          }
          if (body.action === 'ai-quick-ask') {
            const result = await aiQuickAsk(
              root,
              String(body.prompt ?? ''),
              typeof body.provider === 'string' ? body.provider : undefined,
              typeof body.model === 'string' ? body.model : undefined,
              typeof body.effort === 'string' ? body.effort : undefined,
            );
            response.end(JSON.stringify(result));
            return;
          }
          throw new Error('Unknown repository operation.');
        }
        const requestedRoot = url.searchParams.get('root') ?? '';
        if (!isAbsolute(requestedRoot)) throw new Error('Select a repository first.');
        const root = await realpath(requestedRoot);
        if (!(await stat(root)).isDirectory()) throw new Error('Select a repository folder.');
        const path = url.searchParams.get('path') ?? '';
        const action = actionParam;
        if (action === 'raw') {
          const { mime, bytes } = await rawImageFile(root, path);
          response.setHeader('Content-Type', mime);
          const csp =
            mime === 'application/pdf'
              ? "default-src 'self'; object-src 'self'; style-src 'unsafe-inline'"
              : mime.startsWith('audio/') || mime.startsWith('video/')
                ? "default-src 'none'; media-src 'self'"
                : "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'";
          response.setHeader('Content-Security-Policy', mime === 'image/svg+xml' ? `sandbox; ${csp}` : csp);
          response.end(bytes);
          return;
        }
        const result =
          action === 'tree'
            ? await sourceTree(root, path)
            : action === 'file'
              ? await sourceFile(root, path)
              : action === 'readme'
                ? await readmeFile(root)
                : ['commits', 'worktrees', 'changes'].includes(action ?? '')
                  ? await gitView(root, action!)
                  : null;
        if (!result) throw new Error('Unknown repository operation.');
        response.end(JSON.stringify(result));
      } catch (error) {
        response.statusCode = 400;
        response.end(
          JSON.stringify({
            error: error instanceof Error ? error.message : 'Repository operation failed.',
          }),
        );
      }
    });
  }
  return {
    name: 'swe-local-repositories',
    configureServer: configure,
    configurePreviewServer: configure,
  };
}
