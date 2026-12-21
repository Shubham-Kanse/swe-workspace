import { constants } from 'node:fs';
import { readRepositoryText, resolveRepositoryPath } from './repository-paths.ts';
import { quoteShellArg } from '../src/shell-args.ts';
import { execFile, spawn } from 'node:child_process';
import { copyFile, mkdir, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, resolve } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function git(root: string, args: string[], timeout = 6000): Promise<string> {
  const { stdout } = await run('git', ['-C', root, '-c', 'core.fsmonitor=false', ...args], {
    timeout,
    maxBuffer: 4_000_000,
    encoding: 'utf8',
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
  });
  return stdout;
}

const CODE_EXTS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts',
  '.py', '.pyi', '.java', '.kt', '.kts', '.scala', '.go', '.rs',
  '.c', '.h', '.cc', '.cpp', '.hpp', '.cs', '.php', '.rb', '.swift',
  '.vue', '.svelte', '.astro', '.css', '.scss', '.less', '.html', '.sql', '.sh',
]);

async function listCodeFiles(root: string, maxFiles = 2000): Promise<string[]> {
  try {
    const out = await git(root, ['ls-files', '-z', '-co', '--exclude-standard']);
    return out
      .split('\0')
      .filter((f) => f && !f.startsWith('.git/') && CODE_EXTS.has(extname(f).toLowerCase()))
      .slice(0, maxFiles);
  } catch {
    const out: string[] = [];
    const queue = [''];
    const skip = new Set(['.git', 'node_modules', 'dist', 'build', '.next', 'target', '.venv', '__pycache__']);
    while (queue.length && out.length < maxFiles) {
      const dir = queue.shift()!;
      const entries = await readdir(dir ? resolve(root, dir) : root, { withFileTypes: true }).catch(() => []);
      for (const e of entries) {
        if (e.isSymbolicLink() || skip.has(e.name)) continue;
        const rel = dir ? `${dir}/${e.name}` : e.name;
        if (e.isDirectory()) queue.push(rel);
        else if (e.isFile() && CODE_EXTS.has(extname(e.name).toLowerCase())) out.push(rel);
      }
    }
    return out;
  }
}

async function gitGrepWord(root: string, word: string, maxHits = 200) {
  if (!word || !/^[A-Za-z_$][\w$]*$/.test(word)) return [];
  const hits: { path: string; line: number; text: string }[] = [];
  try {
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
    for (const line of stdout.split('\n')) {
      if (!line) continue;
      const c1 = line.indexOf(':');
      const c2 = c1 > 0 ? line.indexOf(':', c1 + 1) : -1;
      if (c1 <= 0 || c2 <= c1) continue;
      const num = Number(line.slice(c1 + 1, c2));
      if (!Number.isFinite(num) || num <= 0) continue;
      hits.push({ path: line.slice(0, c1), line: num, text: line.slice(c2 + 1) });
      if (hits.length >= maxHits) break;
    }
    return hits;
  } catch {
    const re = new RegExp(`\\b${escapeRegExp(word)}\\b`);
    const files = await listCodeFiles(root, 400);
    for (const rel of files) {
      if (hits.length >= maxHits) break;
      const content = await readRepositoryText(root, rel);
      if (!content || content.length > 220_000) continue;
      const lines = content.split(/\r?\n/);
      for (let i = 0; i < lines.length; i += 1) {
        if (re.test(lines[i])) {
          hits.push({ path: rel, line: i + 1, text: lines[i] });
          if (hits.length >= maxHits) break;
        }
      }
    }
    return hits;
  }
}

export async function codeVisionBatch(root: string, relPath: string, symbols: string[]) {
  const unique = [...new Set(symbols.filter((s) => /^[A-Za-z_$][\w$]*$/.test(s) && s.length >= 2))].slice(0, 32);
  const result: Record<string, { usages: number; inheritors: number }> = {};
  if (!unique.length) return { counts: result };

  await Promise.all(
    unique.map(async (name) => {
      const hits = await gitGrepWord(root, name, 120);
      let usages = 0;
      let inheritors = 0;
      const inheritRe = new RegExp(`\\b(?:extends|implements)\\s+[^{;]*\\b${escapeRegExp(name)}\\b|\\bclass\\s+\\w+\\([^)]*\\b${escapeRegExp(name)}\\b|\\bimpl\\b[^{]*\\b${escapeRegExp(name)}\\b`);
      for (const h of hits) {
        const t = h.text.trim();
        if (t.startsWith('//') || t.startsWith('*') || t.startsWith('#')) continue;
        const isSelfDecl =
          h.path === relPath &&
          new RegExp(`^(?:export\\s+)?(?:default\\s+)?(?:abstract\\s+|async\\s+|pub\\s+|public\\s+|private\\s+|protected\\s+|static\\s+)*(?:class|interface|type|enum|struct|trait|function|def|fn|func|const|let|var)\\s+${escapeRegExp(name)}\\b`).test(t);
        if (isSelfDecl) continue;
        usages += 1;
        if (inheritRe.test(t)) inheritors += 1;
      }
      result[name] = { usages, inheritors };
    }),
  );
  return { counts: result };
}

export async function getQuickDoc(root: string, relPath: string, symbol: string) {
  if (!symbol || !/^[A-Za-z_$][\w$]*$/.test(symbol)) throw new Error('Invalid symbol.');
  const hits = await gitGrepWord(root, symbol, 80);
  const defRe = new RegExp(
    `^(?:export\\s+)?(?:default\\s+)?(?:abstract\\s+|async\\s+|pub(?:\\([^)]*\\))?\\s+|public\\s+|private\\s+|protected\\s+|static\\s+|final\\s+)*(?:class|interface|type|enum|struct|trait|record|function\\s*\\*?|def|fn|func|const|let|var)\\s+${escapeRegExp(symbol)}\\b`,
  );
  const ranked = hits
    .filter((h) => defRe.test(h.text.trim()))
    .sort((a, b) => (a.path === relPath ? -1 : b.path === relPath ? 1 : a.path.localeCompare(b.path)));
  const target = ranked[0] ?? hits.find((h) => h.path === relPath) ?? hits[0];
  if (!target) return { symbol, found: false as const };

  const content = await readRepositoryText(root, target.path);
  const lines = content.split(/\r?\n/);
  const idx = Math.max(0, Math.min(target.line - 1, lines.length - 1));
  const signatureLines: string[] = [];
  for (let i = idx; i < Math.min(lines.length, idx + 8); i += 1) {
    signatureLines.push(lines[i]);
    if (/[{;:]\s*$/.test(lines[i].trim()) && i >= idx) break;
  }

  // Extract preceding JSDoc / block comment / line comments
  const docLines: string[] = [];
  let cursor = idx - 1;
  while (cursor >= 0 && lines[cursor].trim() === '') cursor -= 1;
  if (cursor >= 0 && lines[cursor].trim().endsWith('*/')) {
    while (cursor >= 0) {
      docLines.unshift(lines[cursor]);
      if (lines[cursor].trim().startsWith('/*')) break;
      cursor -= 1;
      if (docLines.length > 40) break;
    }
  } else if (cursor >= 0 && /^\s*(?:\/\/|#)/.test(lines[cursor])) {
    while (cursor >= 0 && /^\s*(?:\/\/|#)/.test(lines[cursor]) && docLines.length < 25) {
      docLines.unshift(lines[cursor]);
      cursor -= 1;
    }
  }
  // Python docstring immediately below def/class
  if (!docLines.length && idx + 1 < lines.length && /^\s*(?:"""|''')/.test(lines[idx + 1])) {
    for (let i = idx + 1; i < Math.min(lines.length, idx + 30); i += 1) {
      docLines.push(lines[i]);
      if (i > idx + 1 && /(?:"""|''')\s*$/.test(lines[i].trim())) break;
      if (lines[i].trim().length > 6 && (lines[i].match(/"""/g)?.length === 2 || lines[i].match(/'''/g)?.length === 2)) break;
    }
  }

  const cleanedDoc = docLines
    .map((l) => l.replace(/^\s*(?:\/\*\*?|\*\/?|\*|\/\/+|#+|"""|''')\s?/, '').replace(/\s*(?:\*\/|"""|''')\s*$/, ''))
    .join('\n')
    .trim();

  return {
    symbol,
    found: true as const,
    repoPath: root,
    repoName: basename(root),
    path: target.path,
    name: basename(target.path),
    line: target.line,
    signature: signatureLines.join('\n').trim(),
    doc: cleanedDoc,
  };
}

export async function getHierarchies(
  root: string,
  relPath: string,
  symbol: string,
  mode: 'call' | 'type' | 'method' | 'implementations' | 'type-declaration' | 'super' | 'test',
  heritageHints: string[] = [],
) {
  const repoName = basename(root);
  if (mode === 'test') {
    const base = basename(relPath).replace(/\.[^.]+$/, '');
    const isTest = /\.(?:test|spec)$|_test$|^test_/i.test(base);
    const stripped = base.replace(/\.(?:test|spec)$/i, '').replace(/_test$/i, '').replace(/^test_/i, '');
    const allFiles = await listCodeFiles(root, 4000);
    const matches = allFiles
      .filter((f) => {
        if (f === relPath) return false;
        const fb = basename(f).replace(/\.[^.]+$/, '');
        if (isTest) return fb.toLowerCase() === stripped.toLowerCase();
        return (
          fb.toLowerCase() === `${stripped}.test`.toLowerCase() ||
          fb.toLowerCase() === `${stripped}.spec`.toLowerCase() ||
          fb.toLowerCase() === `test_${stripped}`.toLowerCase() ||
          fb.toLowerCase() === `${stripped}_test`.toLowerCase() ||
          fb.toLowerCase() === `${stripped}test`.toLowerCase()
        );
      })
      .slice(0, 20)
      .map((p) => ({
        repoPath: root,
        repoName,
        path: p,
        name: basename(p),
        line: 1,
        text: isTest ? `Production file for ${basename(relPath)}` : `Test file for ${basename(relPath)}`,
        relation: isTest ? 'production' : 'test',
      }));
    return { symbol: stripped, mode, isTest, items: matches, secondary: [] };
  }

  if (!symbol || !/^[A-Za-z_$][\w$]*$/.test(symbol)) {
    return { symbol, mode, items: [], secondary: [] };
  }

  const hits = await gitGrepWord(root, symbol, 200);
  const s = escapeRegExp(symbol);

  if (mode === 'implementations') {
    const re = new RegExp(`\\b(?:extends|implements)\\b[^{;]*\\b${s}\\b|\\bclass\\s+([A-Za-z_]\\w*)\\([^)]*\\b${s}\\b|\\bimpl\\b[^{]*\\b${s}\\b|\\boverride\\b[^\\n]*\\b${s}\\b`);
    const items = hits
      .filter((h) => re.test(h.text.trim()))
      .map((h) => ({ repoPath: root, repoName, path: h.path, name: basename(h.path), line: h.line, text: h.text.trim().slice(0, 160), relation: 'implementation' }));
    return { symbol, mode, items, secondary: [] };
  }

  if (mode === 'type-declaration') {
    const fileText = await readRepositoryText(root, relPath);
    const typeMatch = new RegExp(`\\b${s}\\s*(?:\\?)?\\s*:\\s*(?:readonly\\s+|Array<|Promise<)?([A-Z][A-Za-z0-9_$]*)`).exec(fileText)
      ?? new RegExp(`\\bnew\\s+([A-Z][A-Za-z0-9_$]*)\\b`).exec(fileText);
    const typeName = typeMatch?.[1] ?? symbol;
    const typeHits = await gitGrepWord(root, typeName, 100);
    const defRe = new RegExp(`^(?:export\\s+)?(?:default\\s+)?(?:pub\\s+|abstract\\s+)*(?:class|interface|type|enum|struct|trait|record)\\s+${escapeRegExp(typeName)}\\b`);
    const items = typeHits
      .filter((h) => defRe.test(h.text.trim()))
      .map((h) => ({ repoPath: root, repoName, path: h.path, name: basename(h.path), line: h.line, text: h.text.trim().slice(0, 160), relation: `type ${typeName}` }));
    return { symbol: typeName, mode, items, secondary: [] };
  }

  if (mode === 'super' || mode === 'type') {
    const supertypes: { repoPath: string; repoName: string; path: string; name: string; line: number; text: string; relation: string }[] = [];
    const subtypes: { repoPath: string; repoName: string; path: string; name: string; line: number; text: string; relation: string }[] = [];

    const parentNames = new Set(heritageHints.filter((h) => h && h !== symbol));
    const subRe = new RegExp(`\\b(?:extends|implements)\\b[^{;]*\\b${s}\\b|\\bclass\\s+([A-Za-z_]\\w*)\\([^)]*\\b${s}\\b|\\bimpl\\b[^{]*\\b${s}\\b`);
    for (const h of hits) {
      const t = h.text.trim();
      if (new RegExp(`\\bclass\\s+${s}\\b|\\binterface\\s+${s}\\b`).test(t)) {
        for (const m of t.matchAll(/\b(?:extends|implements)\s+([^{]+)/g)) {
          for (const p of m[1].split(',')) {
            const clean = p.trim().replace(/[<({\s].*$/, '');
            if (clean && clean !== symbol && /^[A-Za-z_$][\w$]*$/.test(clean)) parentNames.add(clean);
          }
        }
        const py = /\bclass\s+\w+\s*\(([^)]+)\)/.exec(t);
        if (py) {
          for (const p of py[1].split(',')) {
            const clean = p.trim().replace(/[[\s=].*$/, '').split('.').pop();
            if (clean && clean !== 'object' && clean !== symbol) parentNames.add(clean);
          }
        }
      }
      if (subRe.test(t)) {
        subtypes.push({ repoPath: root, repoName, path: h.path, name: basename(h.path), line: h.line, text: t.slice(0, 160), relation: 'subtype' });
      }
    }
    await Promise.all(
      [...parentNames].slice(0, 8).map(async (pName) => {
        const pHits = await gitGrepWord(root, pName, 60);
        const defRe = new RegExp(`^(?:export\\s+)?(?:default\\s+)?(?:abstract\\s+|pub\\s+)*(?:class|interface|type|struct|trait|record)\\s+${escapeRegExp(pName)}\\b`);
        for (const ph of pHits) {
          if (defRe.test(ph.text.trim())) {
            supertypes.push({ repoPath: root, repoName, path: ph.path, name: basename(ph.path), line: ph.line, text: ph.text.trim().slice(0, 160), relation: `super ${pName}` });
          }
        }
      }),
    );
    return { symbol, mode, items: supertypes, secondary: subtypes };
  }

  if (mode === 'method') {
    const overrides: { repoPath: string; repoName: string; path: string; name: string; line: number; text: string; relation: string }[] = [];
    const overriddenBy: { repoPath: string; repoName: string; path: string; name: string; line: number; text: string; relation: string }[] = [];
    const methRe = new RegExp(`(?:override\\s+|def\\s+|fn\\s+|func\\s+|public\\s+|private\\s+|protected\\s+|async\\s+)?${s}\\s*\\(`);
    for (const h of hits) {
      const t = h.text.trim();
      if (t.startsWith('//') || t.startsWith('#') || t.startsWith('import')) continue;
      if (methRe.test(t) && (t.includes('{') || t.endsWith(':') || /\boverride\b/.test(t))) {
        const target = h.path === relPath ? overrides : overriddenBy;
        target.push({ repoPath: root, repoName, path: h.path, name: basename(h.path), line: h.line, text: t.slice(0, 160), relation: /\boverride\b/.test(t) ? 'override' : 'method' });
      }
    }
    return { symbol, mode, items: overrides, secondary: overriddenBy };
  }

  // mode === 'call': callers (incoming) + callees (outgoing from symbol's body)
  const callRe = new RegExp(`\\b${s}\\s*\\(`);
  const declRe = new RegExp(`\\b(?:function|def|fn|func)\\s+${s}\\b|\\b(?:const|let|var)\\s+${s}\\s*=`);
  const callers = hits
    .filter((h) => {
      const t = h.text.trim();
      return !t.startsWith('//') && !t.startsWith('#') && !t.startsWith('import') && callRe.test(t) && !declRe.test(t);
    })
    .slice(0, 60)
    .map((h) => ({ repoPath: root, repoName, path: h.path, name: basename(h.path), line: h.line, text: h.text.trim().slice(0, 160), relation: 'caller' }));

  const callees: { repoPath: string; repoName: string; path: string; name: string; line: number; text: string; relation: string }[] = [];
  const fileText = await readRepositoryText(root, relPath);
  if (fileText) {
    const lines = fileText.split(/\r?\n/);
    const startIdx = lines.findIndex((l) => declRe.test(l) || new RegExp(`^\\s*(?:(?:public|private|protected|async|static|override)\\s+)*${s}\\s*\\(`).test(l));
    if (startIdx >= 0) {
      const bodyLines = lines.slice(startIdx + 1, startIdx + 80);
      const seenCalls = new Set<string>([symbol, 'if', 'for', 'while', 'switch', 'catch', 'return', 'new', 'typeof', 'await', 'console', 'Array', 'Object', 'String', 'Number', 'Boolean', 'Math', 'Promise', 'JSON', 'Set', 'Map', 'RegExp']);
      for (let offset = 0; offset < bodyLines.length; offset += 1) {
        const lineText = bodyLines[offset];
        for (const m of lineText.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(/g)) {
          const fnName = m[1];
          if (seenCalls.has(fnName) || fnName.length < 2) continue;
          seenCalls.add(fnName);
          callees.push({
            repoPath: root,
            repoName,
            path: relPath,
            name: basename(relPath),
            line: startIdx + 2 + offset,
            text: `${fnName}(…) — ${lineText.trim().slice(0, 120)}`,
            relation: 'callee',
          });
          if (callees.length >= 40) break;
        }
        if (callees.length >= 40) break;
      }
    }
  }
  return { symbol, mode, items: callers, secondary: callees };
}

export async function analyzeDataFlowAndDeps(root: string, relPath: string, symbol: string) {
  const { abs, rel } = await resolveRepositoryPath(root, relPath);
  const content = await readFile(abs, 'utf8').catch(() => '');
  const lines = content.split(/\r?\n/);
  const imports: { specifier: string; line: number; text: string }[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const l = lines[i];
    const m = /from\s+['"]([^'"]+)['"]|require\(\s*['"]([^'"]+)['"]\s*\)|^\s*import\s+['"]([^'"]+)['"]|^\s*(?:from|import)\s+([\w.]+)/.exec(l);
    if (m) {
      imports.push({ specifier: m[1] || m[2] || m[3] || m[4], line: i + 1, text: l.trim().slice(0, 140) });
    }
  }

  const baseName = basename(rel).replace(/\.[^.]+$/, '');
  const dependents = await gitGrepWord(root, baseName, 60).then((hits) =>
    hits
      .filter((h) => h.path !== rel && /\b(?:import|from|require|use)\b/.test(h.text))
      .map((h) => ({ repoPath: root, repoName: basename(root), path: h.path, name: basename(h.path), line: h.line, text: h.text.trim().slice(0, 140) })),
  );

  const flow: { line: number; kind: 'origin' | 'write' | 'read' | 'return' | 'pass'; text: string }[] = [];
  if (symbol && /^[A-Za-z_$][\w$]*$/.test(symbol)) {
    const s = escapeRegExp(symbol);
    const re = new RegExp(`\\b${s}\\b`);
    for (let i = 0; i < lines.length; i += 1) {
      const l = lines[i];
      if (!re.test(l)) continue;
      const t = l.trim();
      let kind: 'origin' | 'write' | 'read' | 'return' | 'pass' = 'read';
      if (new RegExp(`\\b(?:const|let|var|def|function|param|import)\\b.*\\b${s}\\b`).test(t)) kind = 'origin';
      else if (new RegExp(`\\breturn\\b.*\\b${s}\\b`).test(t)) kind = 'return';
      else if (new RegExp(`\\b${s}\\s*(?:=|\\+=|-=|\\+\\+|--)[^=]`).test(t)) kind = 'write';
      else if (new RegExp(`\\([^)]*\\b${s}\\b[^)]*\\)`).test(t)) kind = 'pass';
      flow.push({ line: i + 1, kind, text: t.slice(0, 140) });
      if (flow.length >= 80) break;
    }
  }
  return { path: rel, symbol, imports, dependents, flow };
}

export async function structuralSearch(root: string, pattern: string) {
  const trimmed = pattern.trim();
  if (!trimmed || trimmed.length < 2) return { pattern, hits: [] };
  // Convert $VAR metavariables into regex capture groups
  const tokens = trimmed.split(/(\$[A-Za-z_]\w*)/g);
  const regexSrc = tokens
    .map((tok) => (/^\$[A-Za-z_]\w*$/.test(tok) ? '([\\w$.<>]+)' : escapeRegExp(tok).replace(/\s+/g, '\\s+')))
    .join('');
  let re: RegExp;
  try {
    re = new RegExp(regexSrc);
  } catch {
    throw new Error('Invalid structural pattern.');
  }
  const files = await listCodeFiles(root, 600);
  const hits: { repoPath: string; repoName: string; path: string; name: string; line: number; text: string }[] = [];
  const repoName = basename(root);
  for (const rel of files) {
    if (hits.length >= 100) break;
    const content = await readRepositoryText(root, rel);
    if (!content || content.length > 260_000) continue;
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      if (re.test(lines[i])) {
        hits.push({ repoPath: root, repoName, path: rel, name: basename(rel), line: i + 1, text: lines[i].trim().slice(0, 160) });
        if (hits.length >= 100) break;
      }
    }
  }
  return { pattern: trimmed, hits };
}

export async function refactorPreview(
  root: string,
  symbol: string,
  newName: string,
  mode: 'rename' | 'safe-delete',
) {
  if (!symbol || !/^[A-Za-z_$][\w$]*$/.test(symbol)) throw new Error('Select a valid symbol.');
  if (mode === 'rename' && (!newName || !/^[A-Za-z_$][\w$]*$/.test(newName))) {
    throw new Error('Enter a valid identifier name.');
  }
  const hits = await gitGrepWord(root, symbol, 200);
  const re = new RegExp(`\\b${escapeRegExp(symbol)}\\b`, 'g');
  const changes = hits.map((h) => ({
    repoPath: root,
    path: h.path,
    name: basename(h.path),
    line: h.line,
    before: h.text,
    after: mode === 'rename' ? h.text.replace(re, newName) : '',
  }));
  return { symbol, newName, mode, total: changes.length, changes };
}

export async function refactorApply(
  root: string,
  symbol: string,
  newName: string,
  selectedLocations: { path: string; line: number }[],
) {
  if (!symbol || !newName || !/^[A-Za-z_$][\w$]*$/.test(symbol) || !/^[A-Za-z_$][\w$]*$/.test(newName)) {
    throw new Error('Invalid rename identifiers.');
  }
  const byFile = new Map<string, Set<number>>();
  for (const loc of selectedLocations) {
    if (!byFile.has(loc.path)) byFile.set(loc.path, new Set());
    byFile.get(loc.path)!.add(loc.line);
  }
  const re = new RegExp(`\\b${escapeRegExp(symbol)}\\b`, 'g');
  let filesUpdated = 0;
  let linesUpdated = 0;
  for (const [relPath, lineSet] of byFile) {
    const { abs } = await resolveRepositoryPath(root, relPath);
    const raw = await readFile(abs, 'utf8');
    const lines = raw.split('\n');
    let changed = false;
    for (const lineNum of lineSet) {
      const idx = lineNum - 1;
      if (idx >= 0 && idx < lines.length) {
        const next = lines[idx].replace(re, newName);
        if (next !== lines[idx]) {
          lines[idx] = next;
          linesUpdated += 1;
          changed = true;
        }
      }
    }
    if (changed) {
      await writeFile(abs, lines.join('\n'), 'utf8');
      filesUpdated += 1;
    }
  }
  return { filesUpdated, linesUpdated };
}

export async function inspectProjectCode(root: string) {
  const problems: { severity: 'error' | 'warning' | 'info'; path: string; line: number; message: string; rule: string }[] = [];
  const files = await listCodeFiles(root, 400);
  for (const rel of files) {
    if (problems.length >= 250) break;
    const content = await readRepositoryText(root, rel);
    if (!content || content.length > 200_000) continue;
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const l = lines[i];
      if (/\bdebugger\s*;?/.test(l) && !/^\s*\/\//.test(l)) {
        problems.push({ severity: 'warning', path: rel, line: i + 1, message: 'Debugger statement left in code', rule: 'no-debugger' });
      }
      if (/\bconsole\.log\(/.test(l) && !/^\s*\/\//.test(l)) {
        problems.push({ severity: 'info', path: rel, line: i + 1, message: 'console.log call', rule: 'no-console' });
      }
      if (/catch\s*\([^)]*\)\s*\{\s*\}/.test(l)) {
        problems.push({ severity: 'warning', path: rel, line: i + 1, message: 'Empty catch block swallows errors', rule: 'no-empty-catch' });
      }
      if (/(?:TODO|FIXME|HACK|BUG)\b/.test(l)) {
        problems.push({ severity: 'info', path: rel, line: i + 1, message: l.trim().slice(0, 120), rule: 'todo' });
      }
      if (/\b(?:eval|new\s+Function)\s*\(/.test(l) && !/^\s*\/\//.test(l)) {
        problems.push({ severity: 'warning', path: rel, line: i + 1, message: 'Dynamic code execution detected', rule: 'security' });
      }
      if (problems.length >= 250) break;
    }
  }
  return { problems, scannedFiles: files.length };
}

export async function gitBlame(root: string, relPath: string) {
  const { rel } = await resolveRepositoryPath(root, relPath);
  const raw = await git(root, ['blame', '--line-porcelain', '--', rel], 8000);
  const lines: { line: number; hash: string; author: string; time: string; summary: string }[] = [];
  let hash = '';
  let author = '';
  let time = '';
  let summary = '';
  let finalLine = 0;
  for (const row of raw.split('\n')) {
    const header = /^([0-9a-f]{40})\s+\d+\s+(\d+)/.exec(row);
    if (header) {
      hash = header[1].slice(0, 8);
      finalLine = Number(header[2]);
      continue;
    }
    if (row.startsWith('author ')) author = row.slice(7);
    else if (row.startsWith('author-time ')) {
      const ts = Number(row.slice(12)) * 1000;
      time = Number.isFinite(ts) ? new Date(ts).toISOString().slice(0, 10) : '';
    } else if (row.startsWith('summary ')) summary = row.slice(8);
    else if (row.startsWith('\t')) {
      lines.push({ line: finalLine, hash, author, time, summary });
    }
  }
  return { path: rel, lines };
}

export async function gitFileHistory(root: string, relPath: string) {
  const { rel } = await resolveRepositoryPath(root, relPath);
  const raw = await git(root, ['log', '-40', '--format=%h%x1f%H%x1f%s%x1f%an%x1f%ar', '--', rel]);
  const commits = raw
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [shortHash, hash, subject, author, date] = line.split('\x1f');
      return { shortHash, hash, subject, author, date };
    });
  return { path: rel, commits };
}

export async function gitFileGutterChanges(root: string, relPath: string) {
  try {
    const { rel } = await resolveRepositoryPath(root, relPath);
    const out = await git(root, ['diff', '-U0', '--no-color', '--no-ext-diff', '--no-textconv', 'HEAD', '--', rel], 4000);
    const added: number[] = [];
    const modified: number[] = [];
    const deleted: number[] = [];
    for (const line of out.split('\n')) {
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (!m) continue;
      const oldCount = m[2] === undefined ? 1 : Number(m[2]);
      const newStart = Number(m[3]);
      const newCount = m[4] === undefined ? 1 : Number(m[4]);
      if (newCount === 0) {
        deleted.push(Math.max(1, newStart));
      } else if (oldCount === 0) {
        for (let i = 0; i < newCount; i += 1) added.push(newStart + i);
      } else {
        for (let i = 0; i < newCount; i += 1) modified.push(newStart + i);
      }
    }
    return { added: added.slice(0, 500), modified: modified.slice(0, 500), deleted: deleted.slice(0, 200) };
  } catch {
    return { added: [], modified: [], deleted: [] };
  }
}

export async function gitCommitDiff(root: string, hash: string) {
  if (!/^[0-9a-fA-F]{6,40}$/.test(hash)) throw new Error('Invalid commit hash.');
  const diff = await git(root, ['show', '--stat', '--patch', '--no-color', '--no-ext-diff', '--no-textconv', hash]);
  return { hash, diff };
}

export async function gitFileDiff(root: string, relPath: string, ignoreWhitespace = false, ref?: string) {
  const { abs, rel } = await resolveRepositoryPath(root, relPath, true);
  const modified = await readFile(abs, 'utf8').catch(() => '');
  const commit = ref
    ? (await git(root, ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`])).trim()
    : 'HEAD';
  const original = await git(root, ['show', `${commit}:${rel}`]).catch(() => '');
  const diffArgs = ['diff', '--no-color', '--no-ext-diff', '--no-textconv'];
  if (ignoreWhitespace) diffArgs.push('-w');
  if (ref) diffArgs.push(commit);
  diffArgs.push('--', rel);
  const unified = await git(root, diffArgs).catch(() => '');
  return { path: rel, original, modified, unified };
}

export async function gitCompareFiles(root: string, pathA: string, pathB: string) {
  const a = await resolveRepositoryPath(root, pathA);
  const b = await resolveRepositoryPath(root, pathB);
  const [original, modified] = await Promise.all([
    readFile(a.abs, 'utf8').catch(() => ''),
    readFile(b.abs, 'utf8').catch(() => ''),
  ]);
  return { pathA: a.rel, pathB: b.rel, original, modified };
}

export async function gitCommit(root: string, message: string, files?: string[]) {
  const msg = message.trim();
  if (!msg) throw new Error('Enter a commit message.');
  if (files?.length) {
    const safeFiles: string[] = [];
    for (const f of files) {
      const { rel } = await resolveRepositoryPath(root, f, true);
      safeFiles.push(rel);
    }
    await git(root, ['add', '--', ...safeFiles]);
    const output = await git(root, ['commit', '--only', '-m', msg, '--', ...safeFiles]);
    return { ok: true, output: output.trim() };
  } else {
    await git(root, ['add', '-A']);
  }
  const out = await git(root, ['commit', '-m', msg]);
  return { ok: true, output: out.trim() };
}

export async function gitPush(root: string) {
  const out = await git(root, ['push'], 20_000);
  return { ok: true, output: out.trim() || 'Pushed successfully.' };
}

export async function gitRollback(root: string, relPath?: string) {
  if (relPath) {
    const { rel } = await resolveRepositoryPath(root, relPath, true);
    await git(root, ['checkout', '--', rel]);
    return { ok: true, path: rel };
  }
  await git(root, ['checkout', '--', '.']);
  return { ok: true };
}

export async function gitConflicts(root: string) {
  const out = await git(root, ['diff', '--name-only', '--diff-filter=U']).catch(() => '');
  const files = out.split('\n').filter(Boolean);
  return { files };
}

export async function createWorktreeWithSetup(root: string, rawBranch: string, copySetup: boolean, initScript?: string) {
  const branch = rawBranch.trim();
  if (!branch) throw new Error('Enter a branch name.');
  await git(root, ['check-ref-format', '--branch', branch]);
  const slug = branch.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  const targetPath = resolve(dirname(root), `${basename(root)}-${slug}`);
  const exists = await stat(targetPath).then(() => true, () => false);
  if (exists) throw new Error('A folder for this worktree already exists.');
  const branchExists = await git(root, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]).then(() => true, () => false);
  await git(root, branchExists ? ['worktree', 'add', targetPath, branch] : ['worktree', 'add', '-b', branch, targetPath]);

  const copied: string[] = [];
  if (copySetup) {
    const candidates = ['.env', '.env.local', '.env.development', '.env.development.local', '.npmrc', '.nvmrc'];
    for (const name of candidates) {
      try {
        const { abs: src } = await resolveRepositoryPath(root, name);
        if (!(await stat(src)).isFile()) continue;
        await copyFile(src, resolve(targetPath, name), constants.COPYFILE_EXCL);
        copied.push(name);
      } catch {
        // Missing files and existing destination files are left untouched.
      }
    }
  }
  let initOutput = '';
  if (initScript?.trim()) {
    const res = await run('sh', ['-c', initScript.trim()], { cwd: targetPath, timeout: 60_000, maxBuffer: 2_000_000 }).catch((e: { stdout?: string; stderr?: string; message?: string }) => ({
      stdout: e.stdout ?? '',
      stderr: e.stderr ?? e.message ?? '',
    }));
    initOutput = [res.stdout, res.stderr].filter(Boolean).join('\n').trim();
  }
  const realTarget = await realpath(targetPath);
  return { worktree: { path: realTarget, name: basename(realTarget), branch }, copied, initOutput };
}

export async function listProjectTasks(root: string) {
  const tasks: { id: string; label: string; command: string; kind: 'run' | 'build' | 'test' | 'task' }[] = [];
  const deps: { ecosystem: string; name: string; version: string; section: string }[] = [];

  const pkgRaw = await readRepositoryText(root, 'package.json', 1_000_000);
  if (pkgRaw) {
    try {
      const pkg = JSON.parse(pkgRaw) as { scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
      for (const [name, script] of Object.entries(pkg.scripts ?? {})) {
        const kind = /test|spec|vitest|jest|playwright/i.test(name) ? 'test' : /build|compile|typecheck/i.test(name) ? 'build' : /dev|start|serve/i.test(name) ? 'run' : 'task';
        tasks.push({ id: `npm:${name}`, label: `npm run ${name}`, command: `npm run -- ${quoteShellArg(name)}`, kind });
        void script;
      }
      for (const [name, version] of Object.entries(pkg.dependencies ?? {})) deps.push({ ecosystem: 'npm', name, version, section: 'dependencies' });
      for (const [name, version] of Object.entries(pkg.devDependencies ?? {})) deps.push({ ecosystem: 'npm', name, version, section: 'devDependencies' });
    } catch { /* ignore invalid package.json */ }
  }
  if (await stat(resolve(root, 'pom.xml')).then(() => true, () => false)) {
    tasks.push({ id: 'mvn:compile', label: 'mvn compile', command: 'mvn compile', kind: 'build' });
    tasks.push({ id: 'mvn:test', label: 'mvn test', command: 'mvn test', kind: 'test' });
  }
  if (await stat(resolve(root, 'build.gradle')).then(() => true, () => false) || await stat(resolve(root, 'build.gradle.kts')).then(() => true, () => false)) {
    tasks.push({ id: 'gradle:build', label: './gradlew build', command: './gradlew build', kind: 'build' });
    tasks.push({ id: 'gradle:test', label: './gradlew test', command: './gradlew test', kind: 'test' });
  }
  if (await stat(resolve(root, 'pyproject.toml')).then(() => true, () => false) || await stat(resolve(root, 'requirements.txt')).then(() => true, () => false)) {
    tasks.push({ id: 'py:pytest', label: 'pytest', command: 'pytest', kind: 'test' });
    const req = await readRepositoryText(root, 'requirements.txt');
    for (const line of req.split(/\r?\n/)) {
      const m = /^([A-Za-z0-9_.-]+)\s*([=<>!~].*)?$/.exec(line.trim());
      if (m && !line.trim().startsWith('#')) deps.push({ ecosystem: 'python', name: m[1], version: m[2] ?? '*', section: 'requirements' });
    }
  }
  if (await stat(resolve(root, 'Cargo.toml')).then(() => true, () => false)) {
    tasks.push({ id: 'cargo:build', label: 'cargo build', command: 'cargo build', kind: 'build' });
    tasks.push({ id: 'cargo:test', label: 'cargo test', command: 'cargo test', kind: 'test' });
  }
  if (await stat(resolve(root, 'go.mod')).then(() => true, () => false)) {
    tasks.push({ id: 'go:build', label: 'go build ./...', command: 'go build ./...', kind: 'build' });
    tasks.push({ id: 'go:test', label: 'go test ./...', command: 'go test ./...', kind: 'test' });
  }
  return { tasks, dependencies: deps };
}

function parseTestAndStackLocations(output: string) {
  const stackFrames: { path: string; line: number; text: string }[] = [];
  const seen = new Set<string>();
  for (const raw of output.split(/\r?\n/)) {
    const m = /([A-Za-z0-9_./-]+\.(?:ts|tsx|js|jsx|py|java|kt|go|rs|cpp|c|rb)):(\d+)/.exec(raw);
    if (!m) continue;
    const key = `${m[1]}:${m[2]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    stackFrames.push({ path: m[1].replace(/^\.\//, ''), line: Number(m[2]), text: raw.trim().slice(0, 160) });
    if (stackFrames.length >= 40) break;
  }
  const tests: { name: string; status: 'passed' | 'failed' | 'skipped' }[] = [];
  for (const raw of output.split(/\r?\n/)) {
    const t = raw.trim();
    if (/^(?:✓|✔|PASS\b|ok\b)/.test(t)) tests.push({ name: t.replace(/^(?:✓|✔)\s*/, '').slice(0, 100), status: 'passed' });
    else if (/^(?:✗|×|FAIL\b|FAILED\b)/.test(t)) tests.push({ name: t.replace(/^(?:✗|×)\s*/, '').slice(0, 100), status: 'failed' });
    else if (/^(?:○|SKIP\b|SKIPPED\b)/.test(t)) tests.push({ name: t.slice(0, 100), status: 'skipped' });
    if (tests.length >= 120) break;
  }
  return { stackFrames, tests };
}

export async function runProjectCommand(root: string, command: string) {
  const cmd = command.trim();
  if (!cmd || cmd.length > 400) throw new Error('Enter a command to run.');
  const started = Date.now();
  const pathEnv = `/opt/homebrew/bin:/usr/local/bin:${process.env.PATH ?? '/usr/bin:/bin'}`;
  try {
    const { stdout, stderr } = await run('sh', ['-c', cmd], {
      cwd: root,
      timeout: 45_000,
      maxBuffer: 3_000_000,
      encoding: 'utf8',
      env: { ...process.env, PATH: pathEnv, CI: '1', NO_COLOR: '1' },
    });
    const output = [stdout, stderr].filter(Boolean).join('\n');
    return {
      command: cmd,
      exitCode: 0,
      durationMs: Date.now() - started,
      output,
      ...parseTestAndStackLocations(output),
    };
  } catch (err: unknown) {
    const e = err as { code?: number | string; stdout?: string; stderr?: string; message?: string };
    const output = [e.stdout, e.stderr, e.message].filter(Boolean).join('\n');
    return {
      command: cmd,
      exitCode: typeof e.code === 'number' ? e.code : 1,
      durationMs: Date.now() - started,
      output,
      ...parseTestAndStackLocations(output),
    };
  }
}

export async function evaluateExpression(root: string, expression: string, runtime: 'node' | 'python' = 'node') {
  const expr = expression.trim();
  if (!expr) throw new Error('Enter an expression.');
  const pathEnv = `/opt/homebrew/bin:/usr/local/bin:${process.env.PATH ?? '/usr/bin:/bin'}`;
  const bin = runtime === 'python' ? 'python3' : 'node';
  const args = runtime === 'python'
    ? ['-c', `import json\nprint(repr(eval(${JSON.stringify(expr)})))`]
    : ['-e', `const __r = (${expr}); console.log(typeof __r === 'object' ? JSON.stringify(__r, null, 2) : String(__r));`];
  try {
    const { stdout, stderr } = await run(bin, args, { cwd: root, timeout: 6000, encoding: 'utf8', env: { ...process.env, PATH: pathEnv } });
    return { ok: true, result: (stdout || stderr || 'undefined').trim() };
  } catch (err: unknown) {
    const e = err as { stderr?: string; message?: string };
    return { ok: false, result: (e.stderr || e.message || 'Evaluation failed').trim() };
  }
}

export async function createTestFileStub(root: string, relPath: string) {
  const { rel } = await resolveRepositoryPath(root, relPath);
  const ext = extname(rel);
  const dir = dirname(rel);
  const base = basename(rel, ext);
  let testPath = '';
  let content = '';
  if (ext === '.py') {
    testPath = dir === '.' ? `test_${base}.py` : `${dir}/test_${base}.py`;
    content = `import pytest\n\n\ndef test_${base}_basic():\n    assert True\n`;
  } else if (ext === '.go') {
    testPath = dir === '.' ? `${base}_test.go` : `${dir}/${base}_test.go`;
    content = `package main\n\nimport "testing"\n\nfunc Test${base.charAt(0).toUpperCase() + base.slice(1)}(t *testing.T) {\n\t\n}\n`;
  } else if (ext === '.java') {
    testPath = dir === '.' ? `${base}Test.java` : `${dir}/${base}Test.java`;
    content = `import org.junit.jupiter.api.Test;\nimport static org.junit.jupiter.api.Assertions.*;\n\nclass ${base}Test {\n    @Test\n    void shouldWork() {\n        assertTrue(true);\n    }\n}\n`;
  } else {
    const testExt = ['.ts', '.tsx', '.mts'].includes(ext) ? '.test.ts' : '.test.js';
    testPath = dir === '.' ? `${base}${testExt}` : `${dir}/${base}${testExt}`;
    content = `import { describe, it, expect } from 'vitest';\n\ndescribe('${base}', () => {\n  it('works as expected', () => {\n    expect(true).toBe(true);\n  });\n});\n`;
  }
  const parent = await resolveRepositoryPath(root, dirname(testPath));
  const abs = resolve(parent.abs, basename(testPath));
  let created = false;
  try {
    await writeFile(abs, content, { encoding: 'utf8', flag: 'wx' });
    created = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  return { path: testPath, name: basename(testPath), created };
}

function spawnQuickCli(
  bin: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolvePromise, reject) => {
    // Ignore stdin so CLIs like `codex exec` never block waiting for EOF on a piped stdin.
    const child = spawn(bin, args, {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const MAX_BYTES = 2_000_000;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGTERM');
      const err = new Error(`${bin} timed out after ${Math.round(timeoutMs / 1000)}s`) as Error & {
        stdout?: string;
        stderr?: string;
        code?: string;
      };
      err.stdout = stdout;
      err.stderr = stderr;
      err.code = 'ETIMEDOUT';
      reject(err);
    }, timeoutMs);
    timer.unref?.();

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (stdout.length < MAX_BYTES) stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      if (stderr.length < MAX_BYTES) stderr += chunk;
    });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) {
        resolvePromise({ stdout, stderr });
      } else {
        const err = new Error((stderr || `${bin} exited with code ${code}`).trim()) as Error & {
          stdout?: string;
          stderr?: string;
          code?: number;
        };
        err.stdout = stdout;
        err.stderr = stderr;
        err.code = code ?? undefined;
        reject(err);
      }
    });
  });
}

export interface QuickAiModelInfo {
  id: string;
  label: string;
  defaultEffort?: string;
  efforts: string[];
}

const quickModelCache = new Map<string, { models: QuickAiModelInfo[]; at: number }>();

function safeCliToken(value?: string): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  return /^[A-Za-z0-9._:/-]+$/.test(trimmed) ? trimmed : undefined;
}

async function listCodexModels(env: NodeJS.ProcessEnv): Promise<QuickAiModelInfo[]> {
  return new Promise((resolvePromise) => {
    let settled = false;
    const finish = (models: QuickAiModelInfo[]) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child.kill('SIGTERM'); } catch { /* already exited */ }
      resolvePromise(models);
    };

    const child = spawn('codex', ['app-server', '--listen', 'stdio://'], {
      cwd: process.env.HOME ?? process.cwd(),
      env,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    const timer = setTimeout(() => finish([]), 5000);
    timer.unref?.();

    let buf = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      buf += chunk;
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const msg = JSON.parse(line) as {
            id?: number;
            result?: {
              data?: Array<{
                id?: string;
                displayName?: string;
                defaultReasoningEffort?: string;
                supportedReasoningEfforts?: Array<{ reasoningEffort?: string }>;
              }>;
            };
          };
          if (msg.id === 1) {
            child.stdin.write(`${JSON.stringify({ method: 'initialized', params: {} })}\n`);
            child.stdin.write(`${JSON.stringify({ id: 2, method: 'model/list', params: {} })}\n`);
          } else if (msg.id === 2) {
            const models = (msg.result?.data ?? [])
              .filter((item): item is { id: string; displayName?: string; defaultReasoningEffort?: string; supportedReasoningEfforts?: Array<{ reasoningEffort?: string }> } => Boolean(item.id))
              .map((item) => ({
                id: item.id,
                label: item.displayName || item.id,
                defaultEffort: item.defaultReasoningEffort,
                efforts: (item.supportedReasoningEfforts ?? [])
                  .map((e) => e.reasoningEffort)
                  .filter((e): e is string => Boolean(e)),
              }));
            finish(models);
          }
        } catch {
          // Ignore non-JSON preamble.
        }
      }
    });
    child.on('error', () => finish([]));
    child.on('close', () => finish([]));
    child.stdin.write(
      `${JSON.stringify({
        id: 1,
        method: 'initialize',
        params: { clientInfo: { name: 'swe-workspace', title: 'SWE Workspace', version: '0.1.0' }, capabilities: {} },
      })}\n`,
    );
  });
}

async function listKiroModels(env: NodeJS.ProcessEnv): Promise<QuickAiModelInfo[]> {
  try {
    const { stdout } = await spawnQuickCli('kiro-cli', ['chat', '--list-models'], process.env.HOME ?? process.cwd(), env, 5000);
    const models: QuickAiModelInfo[] = [];
    for (const rawLine of stdout.split('\n')) {
      const line = rawLine.trim();
      if (!line || /^available models/i.test(line)) continue;
      const cleaned = line.replace(/^\*\s*/, '');
      const match = /^([A-Za-z0-9._:/-]+)\s+/.exec(cleaned);
      if (!match) continue;
      const id = match[1];
      if (!models.some((item) => item.id === id)) {
        models.push({ id, label: id, efforts: [] });
      }
    }
    return models;
  } catch {
    return [];
  }
}

export async function listQuickAiModels(provider: string): Promise<{ provider: string; models: QuickAiModelInfo[] }> {
  const id = provider === 'claude' || provider === 'kiro' ? provider : 'codex';
  const cached = quickModelCache.get(id);
  if (cached && Date.now() - cached.at < 60_000) {
    return { provider: id, models: cached.models };
  }

  const pathEnv = `${process.env.HOME ?? ''}/.local/bin:/opt/homebrew/bin:/usr/local/bin:${process.env.PATH ?? '/usr/bin:/bin'}`;
  const env = { ...process.env, PATH: pathEnv, NO_COLOR: '1' };

  let models: QuickAiModelInfo[];
  if (id === 'claude') {
    models = [
      { id: 'haiku', label: 'Claude Haiku', defaultEffort: 'low', efforts: ['low', 'medium', 'high', 'max'] },
      { id: 'sonnet', label: 'Claude Sonnet', defaultEffort: 'medium', efforts: ['low', 'medium', 'high', 'max'] },
      { id: 'opus', label: 'Claude Opus', defaultEffort: 'medium', efforts: ['low', 'medium', 'high', 'max'] },
    ];
  } else if (id === 'kiro') {
    models = await listKiroModels(env);
    if (!models.length) {
      models = [
        { id: 'auto', label: 'auto', efforts: [] },
        { id: 'claude-haiku-4.5', label: 'claude-haiku-4.5', efforts: [] },
        { id: 'claude-sonnet-4.5', label: 'claude-sonnet-4.5', efforts: [] },
      ];
    }
  } else {
    models = await listCodexModels(env);
    if (!models.length) {
      models = [
        { id: 'gpt-6-luna', label: 'GPT-6-Luna', defaultEffort: 'low', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
      ];
    }
  }

  quickModelCache.set(id, { models, at: Date.now() });
  return { provider: id, models };
}

export async function aiQuickAsk(
  root: string,
  prompt: string,
  requestedProvider?: string,
  requestedModel?: string,
  requestedEffort?: string,
) {
  const cleanPrompt = prompt.trim();
  if (!cleanPrompt) throw new Error('Prompt is empty.');
  const pathEnv = `${process.env.HOME ?? ''}/.local/bin:/opt/homebrew/bin:/usr/local/bin:${process.env.PATH ?? '/usr/bin:/bin'}`;
  const env = { ...process.env, PATH: pathEnv, NO_COLOR: '1' };

  const customModel = safeCliToken(requestedModel);
  const customEffort = safeCliToken(requestedEffort);

  const order: ('claude' | 'codex' | 'kiro')[] =
    requestedProvider === 'codex' || requestedProvider === 'claude' || requestedProvider === 'kiro'
      ? [requestedProvider]
      : ['codex'];

  const buildCodexArgs = (model: string, effort?: string) => [
    'exec',
    '--skip-git-repo-check',
    '--ephemeral',
    '-m',
    model,
    ...(effort ? ['-c', `model_reasoning_effort="${effort}"`] : []),
    cleanPrompt,
  ];
  const buildClaudeArgs = (model: string, effort?: string) => [
    '-p',
    '--model',
    model,
    ...(effort ? ['--effort', effort] : []),
    '--output-format',
    'text',
    cleanPrompt,
  ];
  const buildKiroArgs = (model: string) => ['chat', '--no-interactive', '--model', model, cleanPrompt];

  const attempts: Record<'claude' | 'codex' | 'kiro', { bin: string; fastArgs: string[]; fallbackArgs: string[] }> = {
    codex: {
      bin: 'codex',
      fastArgs: buildCodexArgs(
        requestedProvider === 'codex' && customModel ? customModel : 'gpt-6-luna',
        requestedProvider === 'codex' && customEffort ? customEffort : 'low',
      ),
      fallbackArgs: ['exec', '--skip-git-repo-check', '--ephemeral', cleanPrompt],
    },
    claude: {
      bin: 'claude',
      fastArgs: buildClaudeArgs(
        requestedProvider === 'claude' && customModel ? customModel : 'haiku',
        requestedProvider === 'claude' && customEffort ? customEffort : 'low',
      ),
      fallbackArgs: ['-p', '--output-format', 'text', cleanPrompt],
    },
    kiro: {
      bin: 'kiro-cli',
      fastArgs: buildKiroArgs(
        requestedProvider === 'kiro' && customModel ? customModel : 'claude-haiku-4.5',
      ),
      fallbackArgs: ['chat', '--no-interactive', cleanPrompt],
    },
  };

  let lastError = 'No configured CLI agent responded.';
  for (const id of order) {
    const { bin, fastArgs, fallbackArgs } = attempts[id];
    const runOnce = async (args: string[]) => {
      const { stdout, stderr } = await spawnQuickCli(bin, args, root, env, 45_000);
      return (stdout || stderr || '').trim();
    };
    try {
      const answer = await runOnce(fastArgs);
      if (answer) return { ok: true, provider: id, answer };
    } catch (err: unknown) {
      const e = err as { stdout?: string; stderr?: string; message?: string; code?: string };
      if (e.code === 'ENOENT') continue;
      const partial = (e.stdout || '').trim();
      if (partial) return { ok: true, provider: id, answer: partial };
      const errText = (e.stderr || e.message || `${id} failed`).trim();
      // If the fast model alias isn't available on this machine, retry once with the CLI default.
      if (/model|unknown|not found|unsupported|invalid/i.test(errText) && !/auth|login|oauth|token|unauthorized/i.test(errText)) {
        try {
          const fallbackAnswer = await runOnce(fallbackArgs);
          if (fallbackAnswer) return { ok: true, provider: id, answer: fallbackAnswer };
        } catch (fallbackErr: unknown) {
          const fe = fallbackErr as { stdout?: string; stderr?: string; message?: string };
          const fallbackPartial = (fe.stdout || '').trim();
          if (fallbackPartial) return { ok: true, provider: id, answer: fallbackPartial };
          lastError = (fe.stderr || fe.message || errText).trim().slice(0, 400);
          if (requestedProvider && id === requestedProvider) {
            return { ok: false, provider: id, answer: '', error: lastError };
          }
          continue;
        }
      }
      lastError = errText.slice(0, 400);
      if (requestedProvider && id === requestedProvider) {
        return { ok: false, provider: id, answer: '', error: lastError };
      }
    }
  }
  return { ok: false, provider: order[0], answer: '', error: lastError };
}
