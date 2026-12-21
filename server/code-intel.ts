import { readRepositoryBytes, readRepositoryText } from './repository-paths.ts';
import { execFile } from 'node:child_process';
import { readdir, realpath, stat } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, resolve } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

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

const CODE_FILE_EXTS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts',
  '.py', '.pyi', '.java', '.kt', '.kts', '.scala', '.go', '.rs',
  '.c', '.h', '.cc', '.cpp', '.hpp', '.cs', '.php', '.rb', '.swift',
  '.vue', '.svelte', '.astro', '.css', '.scss', '.sass', '.less', '.md', '.mdx',
]);

const SKIP_DIRS = new Set([
  '.git', 'node_modules', 'dist', 'build', '.next', '.nuxt',
  '.turbo', '.cache', 'coverage', 'target', '.venv', 'venv', '__pycache__',
]);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function gitCmd(root: string, args: string[]) {
  const { stdout } = await run('git', ['-C', root, '-c', 'core.fsmonitor=false', ...args], {
    timeout: 4000,
    maxBuffer: 2_000_000,
    encoding: 'utf8',
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
  });
  return stdout;
}

async function walkCodeFiles(root: string, includeNonProject: boolean, maxFiles = 8000): Promise<string[]> {
  const out: string[] = [];
  const queue = [''];
  while (queue.length > 0 && out.length < maxFiles) {
    const dirRel = queue.shift()!;
    const dirAbs = dirRel ? resolve(root, dirRel) : root;
    const entries = await readdir(dirAbs, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.name === '.git' || entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!includeNonProject && SKIP_DIRS.has(entry.name)) continue;
        queue.push(dirRel ? `${dirRel}/${entry.name}` : entry.name);
      } else if (entry.isFile() && CODE_FILE_EXTS.has(extname(entry.name).toLowerCase())) {
        out.push(dirRel ? `${dirRel}/${entry.name}` : entry.name);
        if (out.length >= maxFiles) break;
      }
    }
  }
  return out;
}

async function listCodeFiles(root: string, includeNonProject = false): Promise<string[]> {
  if (!includeNonProject) {
    try {
      const stdout = await gitCmd(root, ['ls-files', '-z', '-co', '--exclude-standard']);
      return stdout
        .split('\0')
        .filter((rel) => rel && !rel.startsWith('.git/') && CODE_FILE_EXTS.has(extname(rel).toLowerCase()))
        .slice(0, 12_000);
    } catch {
      // Non-git directory fallback
    }
  }
  return walkCodeFiles(root, includeNonProject);
}

interface WordMatch {
  path: string;
  line: number;
  text: string;
}

async function grepWordInRoot(root: string, word: string, maxHits = 250): Promise<WordMatch[]> {
  if (!word || !/^[A-Za-z_$][\w$]*$/.test(word)) return [];
  const matches: WordMatch[] = [];
  try {
    await gitCmd(root, ['rev-parse', '--is-inside-work-tree']);
    const { stdout } = await run(
      'git',
      ['-C', root, '-c', 'core.fsmonitor=false', 'grep', '-n', '-I', '--no-color', '-w', '-F', '-e', word],
      {
        timeout: 4000,
        maxBuffer: 2_500_000,
        encoding: 'utf8',
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
      },
    ).catch((err: { code?: number; stdout?: string }) => {
      if (err?.code === 1) return { stdout: '' };
      throw err;
    });
    for (const rawLine of stdout.split('\n')) {
      if (!rawLine) continue;
      const c1 = rawLine.indexOf(':');
      if (c1 <= 0) continue;
      const c2 = rawLine.indexOf(':', c1 + 1);
      if (c2 <= c1) continue;
      const relPath = rawLine.slice(0, c1);
      const lineNum = Number(rawLine.slice(c1 + 1, c2));
      const text = rawLine.slice(c2 + 1);
      if (!Number.isFinite(lineNum) || lineNum <= 0) continue;
      matches.push({ path: relPath, line: lineNum, text });
      if (matches.length >= maxHits) break;
    }
    return matches;
  } catch {
    // Non-git fallback scan
  }

  const wordRe = new RegExp(`\\b${escapeRegExp(word)}\\b`);
  const files = await listCodeFiles(root, false);
  for (const relPath of files.slice(0, 900)) {
    if (matches.length >= maxHits) break;
    const bytes = await readRepositoryBytes(root, relPath);
    if (!bytes) continue;
    const lines = bytes.toString('utf8').split(/\r?\n/);
    for (let idx = 0; idx < lines.length; idx += 1) {
      if (wordRe.test(lines[idx])) {
        matches.push({ path: relPath, line: idx + 1, text: lines[idx] });
        if (matches.length >= maxHits) break;
      }
    }
  }
  return matches;
}

function classifyDefinitionLine(lineText: string, symbol: string): string | null {
  const s = escapeRegExp(symbol);
  const t = lineText.trim();
  if (!t || t.startsWith('//') || t.startsWith('#') || t.startsWith('*') || t.startsWith('/*')) return null;

  if (new RegExp(`^(?:export\\s+)?(?:default\\s+)?(?:abstract\\s+|final\\s+|public\\s+|private\\s+|protected\\s+|static\\s+|pub\\s+)*(?:class|record)\\s+${s}\\b`).test(t)) return 'class';
  if (new RegExp(`^(?:export\\s+)?(?:pub\\s+)?(?:interface|protocol)\\s+${s}\\b`).test(t)) return 'interface';
  if (new RegExp(`^(?:pub\\s+)?(?:struct|impl\\b.*\\bfor\\s+${s}|struct)\\s*`).test(t) && new RegExp(`\\bstruct\\s+${s}\\b`).test(t)) return 'struct';
  if (new RegExp(`^(?:pub\\s+)?trait\\s+${s}\\b`).test(t)) return 'trait';
  if (new RegExp(`^(?:export\\s+)?(?:pub\\s+)?enum\\s+${s}\\b`).test(t)) return 'enum';
  if (new RegExp(`^(?:export\\s+)?type\\s+${s}\\b`).test(t)) return 'type';
  if (new RegExp(`^(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?function\\s*\\*?\\s*${s}\\s*(?:<|\\()`).test(t)) return 'function';
  if (new RegExp(`^(?:async\\s+)?def\\s+${s}\\s*\\(`).test(t)) return 'function';
  if (new RegExp(`^(?:pub(?:\\([^)]*\\))?\\s+)?(?:async\\s+|unsafe\\s+|const\\s+)?fn\\s+${s}\\s*(?:<|\\()`).test(t)) return 'function';
  if (new RegExp(`^func\\s+(?:\\([^)]*\\)\\s+)?${s}\\s*(?:\\[|\\()`).test(t)) return 'function';
  if (new RegExp(`^(?:export\\s+)?(?:const|let|var)\\s+${s}\\b\\s*(?::[^=]+)?=\\s*(?:async\\s+)?(?:\\(|[A-Za-z_$]|function\\b|class\\b|createContext\\b|memo\\b|forwardRef\\b|lazy\\b)`).test(t)) return 'function';
  if (new RegExp(`^(?:export\\s+)?(?:const|let|var)\\s+${s}\\b\\s*(?::[^=]+)?=`).test(t)) return 'variable';
  // Method definition (TS/JS/Java/C#/Kotlin/Swift/PHP)
  if (
    !/^(?:if|for|while|switch|catch|return|await|throw|new|else|elif|match)\b/.test(t) &&
    new RegExp(`^(?:(?:public|private|protected|override|open|suspend|async|static|virtual|final)\\s+)*(?:[A-Za-z_$][\\w$<>\\[\\],\\s]*\\s+)?${s}\\s*\\([^;]*\\)\\s*(?::\\s*[^{]+)?\\s*\\{`).test(t)
  ) {
    return 'method';
  }
  return null;
}

function classifyUsageKind(lineText: string, symbol: string): SemanticRefKind {
  const s = escapeRegExp(symbol);
  const t = lineText.trim();
  if (/^(?:import|from|use|require|#include|package)\b/.test(t) || new RegExp(`\\bfrom\\s+['"][^'"]+['"]`).test(t)) {
    return 'import';
  }
  if (new RegExp(`\\b(?:extends|implements)\\b[^\\n]*\\b${s}\\b`).test(t) || new RegExp(`\\bclass\\s+\\w+\\([^)]*\\b${s}\\b`).test(t) || new RegExp(`\\bimpl\\b[^\\n]*\\b${s}\\b`).test(t)) {
    return 'extends';
  }
  if (new RegExp(`(?:\\bnew\\s+${s}|\\b${s}\\s*\\(|<${s}[\\s/>])`).test(t)) {
    return 'call';
  }
  if (new RegExp(`(?::\\s*(?:[\\w$]+\\.)*${s}\\b|<${s}>|\\bas\\s+${s}\\b)`).test(t)) {
    return 'type';
  }
  return 'reference';
}

function extractHeritageFromLine(lineText: string): string[] {
  const out: string[] = [];
  for (const m of lineText.matchAll(/\b(?:extends|implements)\s+([^{]+)/g)) {
    for (const part of m[1].split(',')) {
      const clean = part.trim().replace(/[<({\s].*$/, '');
      if (clean && /^[A-Za-z_$][\w$]*$/.test(clean)) out.push(clean);
    }
  }
  const py = /\bclass\s+[A-Za-z_]\w*\s*\(([^)]+)\)/.exec(lineText);
  if (py) {
    for (const part of py[1].split(',')) {
      const clean = part.trim().replace(/[[\s=].*$/, '').split('.').pop();
      if (clean && clean !== 'object' && /^[A-Za-z_]\w*$/.test(clean)) out.push(clean);
    }
  }
  const rust = /\bimpl\b(?:<[^>]*>)?\s+([A-Za-z_]\w*)(?:<[^>]*>)?\s+for\s+([A-Za-z_]\w*)/.exec(lineText);
  if (rust) out.push(rust[1], rust[2]);
  return [...new Set(out)];
}

function extractImportedPathHints(content: string, currentPath: string, symbol: string): Set<string> {
  const hinted = new Set<string>();
  const s = escapeRegExp(symbol);
  const currentDir = dirname(currentPath);

  for (const line of content.split(/\r?\n/)) {
    if (!new RegExp(`\\b${s}\\b`).test(line)) continue;
    const jsMatch = /from\s+['"]([^'"]+)['"]/.exec(line) ?? /require\(['"]([^'"]+)['"]\)/.exec(line);
    if (jsMatch) {
      const spec = jsMatch[1].replace(/^@\//, 'src/');
      const resolved = spec.startsWith('.')
        ? resolve('/', currentDir === '.' ? '' : currentDir, spec).slice(1)
        : spec;
      hinted.add(resolved.replace(/\.(?:ts|tsx|js|jsx|mjs|cjs)$/, ''));
    }
    const pyMatch = /^\s*from\s+([\w.]+)\s+import\b/.exec(line);
    if (pyMatch) {
      hinted.add(pyMatch[1].replace(/^\.+/, '').replace(/\./g, '/'));
    }
  }
  return hinted;
}

export async function inspectSymbolPayload(body: Record<string, unknown>) {
  const rawRoot = typeof body.root === 'string' ? body.root : '';
  const currentPath = typeof body.path === 'string' ? body.path : '';
  const symbol = typeof body.symbol === 'string' ? body.symbol.trim() : '';
  const heritageHints = Array.isArray(body.heritageHints)
    ? body.heritageHints.filter((h): h is string => typeof h === 'string' && /^[A-Za-z_$][\w$]*$/.test(h))
    : [];

  if (!isAbsolute(rawRoot) || !symbol || !/^[A-Za-z_$][\w$]*$/.test(symbol)) {
    throw new Error('Select a valid symbol to inspect.');
  }
  const primaryRoot = await realpath(rawRoot);
  const rootInfo = await stat(primaryRoot).catch(() => null);
  if (!rootInfo?.isDirectory()) throw new Error('Repository folder unavailable.');

  const repoRoots: { path: string; name: string }[] = [
    { path: primaryRoot, name: basename(primaryRoot) },
  ];
  const rawExtraRoots = Array.isArray(body.roots) ? body.roots : [];
  for (const item of rawExtraRoots.slice(0, 12)) {
    const obj = item && typeof item === 'object' ? (item as Record<string, unknown>) : null;
    if (!obj || typeof obj.path !== 'string' || !isAbsolute(obj.path)) continue;
    const resolved = await realpath(obj.path).catch(() => null);
    if (!resolved || repoRoots.some((r) => r.path === resolved)) continue;
    repoRoots.push({
      path: resolved,
      name: typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : basename(resolved),
    });
  }

  let importedHints = new Set<string>();
  if (currentPath) {
    const currentText = await readRepositoryText(primaryRoot, currentPath);
    if (currentText) importedHints = extractImportedPathHints(currentText, currentPath, symbol);
  }

  const definitions: SemanticLocation[] = [];
  const usages: SemanticLocation[] = [];
  const discoveredHeritage = new Set<string>(heritageHints);
  const defKeys = new Set<string>();

  await Promise.all(
    repoRoots.map(async ({ path: rPath, name: rName }) => {
      const matches = await grepWordInRoot(rPath, symbol, 220);
      for (const match of matches) {
        const cleanText = match.text.trim();
        const defKind = classifyDefinitionLine(cleanText, symbol);
        const key = `${rPath}:${match.path}:${match.line}`;
        if (defKind) {
          defKeys.add(key);
          for (const h of extractHeritageFromLine(cleanText)) discoveredHeritage.add(h);
          definitions.push({
            repoPath: rPath,
            repoName: rName,
            path: match.path,
            name: basename(match.path),
            line: match.line,
            text: cleanText.slice(0, 160),
            kind: 'definition',
            symbolKind: defKind,
          });
        } else {
          usages.push({
            repoPath: rPath,
            repoName: rName,
            path: match.path,
            name: basename(match.path),
            line: match.line,
            text: cleanText.slice(0, 160),
            kind: classifyUsageKind(cleanText, symbol),
          });
        }
      }
    }),
  );

  // Rank definitions: current file > imported module > same repo > other repos
  const isImportedPath = (p: string) => {
    const noExt = p.replace(/\.(?:ts|tsx|js|jsx|mjs|cjs|py)$/, '');
    for (const hint of importedHints) {
      if (noExt === hint || noExt.endsWith(`/${hint}`) || noExt.endsWith(`/${hint}/index`)) return true;
    }
    return false;
  };

  definitions.sort((a, b) => {
    const score = (loc: SemanticLocation) => {
      let s = 0;
      if (loc.repoPath === primaryRoot) s += 500;
      if (loc.path === currentPath) s += 1000;
      else if (isImportedPath(loc.path)) s += 800;
      if (loc.symbolKind === 'class' || loc.symbolKind === 'interface' || loc.symbolKind === 'function') s += 100;
      return s;
    };
    return score(b) - score(a) || a.path.localeCompare(b.path) || a.line - b.line;
  });

  // Resolve parent / supertype definitions (extends / implements / Python base / Rust trait)
  const parents: SemanticLocation[] = [];
  const parentNames = [...discoveredHeritage].filter((name) => name !== symbol).slice(0, 6);
  if (parentNames.length > 0) {
    await Promise.all(
      parentNames.map(async (parentSym) => {
        for (const { path: rPath, name: rName } of repoRoots.slice(0, 4)) {
          const pMatches = await grepWordInRoot(rPath, parentSym, 60);
          for (const pm of pMatches) {
            const clean = pm.text.trim();
            const defKind = classifyDefinitionLine(clean, parentSym);
            if (!defKind) continue;
            const key = `${rPath}:${pm.path}:${pm.line}`;
            if (defKeys.has(key)) continue;
            defKeys.add(key);
            parents.push({
              repoPath: rPath,
              repoName: rName,
              path: pm.path,
              name: basename(pm.path),
              line: pm.line,
              text: clean.slice(0, 160),
              kind: 'parent',
              symbolKind: `${defKind} ${parentSym}`,
            });
          }
        }
      }),
    );
  }

  // Rank usages: current repo first, calls/extends/imports ahead of plain references
  const refWeight: Record<SemanticRefKind, number> = {
    definition: 100,
    parent: 90,
    extends: 80,
    call: 70,
    import: 60,
    type: 50,
    reference: 40,
  };
  usages.sort((a, b) => {
    const aScore = (a.repoPath === primaryRoot ? 500 : 0) + (a.path === currentPath ? 200 : 0) + refWeight[a.kind];
    const bScore = (b.repoPath === primaryRoot ? 500 : 0) + (b.path === currentPath ? 200 : 0) + refWeight[b.kind];
    return bScore - aScore || a.path.localeCompare(b.path) || a.line - b.line;
  });

  return {
    symbol,
    definitions: definitions.slice(0, 30),
    parents: parents.slice(0, 20),
    usages: usages.slice(0, 120),
    totalUsages: usages.length,
  };
}

const SYMBOL_DECL_PATTERNS: { re: RegExp; kind: string }[] = [
  { re: /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+|final\s+|public\s+|private\s+|protected\s+|pub\s+)*class\s+([A-Za-z_$][\w$]*)/, kind: 'class' },
  { re: /^\s*(?:export\s+)?(?:pub\s+)?interface\s+([A-Za-z_$][\w$]*)/, kind: 'interface' },
  { re: /^\s*(?:pub\s+)?struct\s+([A-Za-z_]\w*)/, kind: 'struct' },
  { re: /^\s*(?:pub\s+)?trait\s+([A-Za-z_]\w*)/, kind: 'trait' },
  { re: /^\s*(?:export\s+)?(?:pub\s+)?enum\s+([A-Za-z_$][\w$]*)/, kind: 'enum' },
  { re: /^\s*(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*(?:=|<|struct|interface)/, kind: 'type' },
  { re: /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*(?:<|\()/, kind: 'function' },
  { re: /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/, kind: 'function' },
  { re: /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)/, kind: 'function' },
  { re: /^\s*func\s+(?:\([^)]*\)\s+)?([A-Za-z_]\w*)\s*(?:\[|\()/, kind: 'function' },
  { re: /^\s*(?:export\s+)?const\s+([A-Z][A-Za-z0-9_$]*)\s*=\s*(?:async\s+)?(?:\(|memo|forwardRef|lazy|function)/, kind: 'function' },
];

export async function searchRepoSymbolsPayload(body: Record<string, unknown>): Promise<WorkspaceSymbolHit[]> {
  const rawRoots = Array.isArray(body.roots) ? body.roots : [];
  const rawQuery = typeof body.query === 'string' ? body.query.trim().slice(0, 120) : '';
  const qLower = rawQuery.toLowerCase();
  const tokens = [...new Set(qLower.split(/\s+/).filter(Boolean))].slice(0, 4);
  const includeNonProject = Boolean(body.includeNonProject);

  const validRoots: { path: string; name: string }[] = [];
  const seen = new Set<string>();
  for (const item of rawRoots.slice(0, 16)) {
    const obj = item && typeof item === 'object' ? (item as Record<string, unknown>) : null;
    if (!obj || typeof obj.path !== 'string' || !isAbsolute(obj.path)) continue;
    const resolved = await realpath(obj.path).catch(() => null);
    if (!resolved || seen.has(resolved)) continue;
    seen.add(resolved);
    validRoots.push({
      path: resolved,
      name: typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : basename(resolved),
    });
  }

  const hits: WorkspaceSymbolHit[] = [];
  await Promise.all(
    validRoots.map(async ({ path: rPath, name: rName }) => {
      const files = await listCodeFiles(rPath, includeNonProject);
      const scanList = files
        .filter((f) => /\.(?:ts|tsx|js|jsx|py|java|go|rs|kt|swift|rb|php|cpp|cc|c|h)$/i.test(f))
        .slice(0, 450);

      for (const relPath of scanList) {
        if (hits.length >= 160) break;
        const content = await readRepositoryText(rPath, relPath, 220_000);
        if (!content) continue;
        const lines = content.split(/\r?\n/);
        for (let idx = 0; idx < lines.length; idx += 1) {
          const line = lines[idx];
          for (const { re, kind } of SYMBOL_DECL_PATTERNS) {
            const m = re.exec(line);
            if (!m) continue;
            const symName = m[1];
            const symLower = symName.toLowerCase();
            let score = 300;
            if (tokens.length > 0) {
              const target = `${symLower} ${relPath.toLowerCase()}`;
              if (!tokens.every((t) => target.includes(t))) break;
              if (symLower === qLower) score += 10_000;
              else if (symLower.startsWith(qLower)) score += 4_000;
              else if (tokens.every((t) => symLower.includes(t))) score += 2_000;
              else score += 500;
            } else {
              if (kind === 'class' || kind === 'interface' || kind === 'struct') score += 200;
            }
            hits.push({
              kind: 'symbol',
              symbolKind: kind,
              name: symName,
              repoPath: rPath,
              repoName: rName,
              path: relPath,
              fileName: basename(relPath),
              line: idx + 1,
              text: line.trim().slice(0, 140),
              score,
            });
            break;
          }
        }
      }
    }),
  );

  hits.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  return hits.slice(0, 50);
}
