import { syntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';

export type SymbolKind =
  | 'class'
  | 'interface'
  | 'type'
  | 'enum'
  | 'function'
  | 'method'
  | 'variable'
  | 'heading'
  | 'rule';

export interface FileSymbol {
  id: string;
  name: string;
  kind: SymbolKind;
  line: number;
  endLine: number;
  from: number;
  to: number;
  depth: number;
  parentId?: string;
  parentName?: string;
  heritage?: string[];
}

export interface CursorSymbolInfo {
  name: string;
  line: number;
  from: number;
  to: number;
}

const SCOPE_NODE_KIND: Record<string, SymbolKind> = {
  ClassDeclaration: 'class',
  ClassDefinition: 'class',
  ClassExpression: 'class',
  ClassItem: 'class',
  StructItem: 'class',
  StructDeclaration: 'class',
  StructSpecifier: 'class',
  InterfaceDeclaration: 'interface',
  TraitItem: 'interface',
  TraitDeclaration: 'interface',
  ImplItem: 'class',
  TypeAliasDeclaration: 'type',
  TypeItem: 'type',
  TypeDeclaration: 'type',
  TypeSpec: 'type',
  EnumDeclaration: 'enum',
  EnumItem: 'enum',
  FunctionDeclaration: 'function',
  FunctionDefinition: 'function',
  FunctionItem: 'function',
  FunctionExpression: 'function',
  ArrowFunction: 'function',
  MethodDeclaration: 'method',
  MethodSpec: 'method',
  ConstructorDeclaration: 'method',
  RuleSet: 'rule',
  ATXHeading1: 'heading',
  ATXHeading2: 'heading',
  ATXHeading3: 'heading',
  ATXHeading4: 'heading',
};

const NAME_CHILD_TYPES = new Set([
  'VariableDefinition',
  'PropertyDefinition',
  'TypeDefinition',
  'Identifier',
  'VariableName',
  'PropertyName',
  'TypeName',
  'Definition',
  'FieldIdentifier',
  'ClassName',
  'TagName',
]);

const SKIP_IDENTIFIER_PARENTS = new Set([
  'String',
  'TemplateString',
  'LineComment',
  'BlockComment',
  'Comment',
  'RegExp',
]);

function extractHeritage(state: EditorState, node: SyntaxNode): string[] | undefined {
  const headerSlice = state.sliceDoc(node.from, Math.min(node.to, node.from + 240));
  const firstLine = headerSlice.split('\n')[0] ?? headerSlice;
  const parents: string[] = [];

  // JS/TS/Java/PHP extends & implements
  for (const match of firstLine.matchAll(/\b(?:extends|implements)\s+([^{]+)/g)) {
    for (const part of match[1].split(',')) {
      const clean = part.trim().replace(/[<({\s].*$/, '');
      if (clean && /^[A-Za-z_$][\w$]*$/.test(clean)) parents.push(clean);
    }
  }
  // Python class Foo(Base1, Base2):
  const pyMatch = /\bclass\s+[A-Za-z_]\w*\s*\(([^)]+)\)/.exec(firstLine);
  if (pyMatch) {
    for (const part of pyMatch[1].split(',')) {
      const clean = part.trim().replace(/[[\s=].*$/, '').split('.').pop();
      if (clean && clean !== 'object' && /^[A-Za-z_]\w*$/.test(clean)) parents.push(clean);
    }
  }
  // Rust impl Trait for Struct
  const rustImpl = /\bimpl\b(?:<[^>]*>)?\s+([A-Za-z_]\w*)(?:<[^>]*>)?\s+for\s+([A-Za-z_]\w*)/.exec(firstLine);
  if (rustImpl) {
    parents.push(rustImpl[1], rustImpl[2]);
  }

  return parents.length ? [...new Set(parents)] : undefined;
}

function extractNodeName(state: EditorState, node: SyntaxNode, kind: SymbolKind): string | null {
  if (kind === 'heading') {
    const raw = state.sliceDoc(node.from, Math.min(node.to, node.from + 120));
    const clean = raw.replace(/^#+\s*/, '').trim();
    return clean || null;
  }
  if (kind === 'rule') {
    const raw = state.sliceDoc(node.from, Math.min(node.to, node.from + 80));
    const selector = raw.split('{')[0]?.trim();
    return selector || null;
  }

  // Prefer direct identifier/definition children
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (NAME_CHILD_TYPES.has(child.name)) {
      const text = state.sliceDoc(child.from, child.to).trim();
      if (text && /^[A-Za-z_$][\w$.]*$/.test(text)) return text;
    }
  }

  // Arrow functions or function expressions assigned to a variable/property
  if (node.name === 'ArrowFunction' || node.name === 'FunctionExpression') {
    const parent = node.parent;
    if (parent && (parent.name === 'VariableDeclarator' || parent.name === 'Property' || parent.name === 'AssignmentExpression')) {
      for (let child = parent.firstChild; child; child = child.nextSibling) {
        if (NAME_CHILD_TYPES.has(child.name)) {
          const text = state.sliceDoc(child.from, child.to).trim();
          if (text && /^[A-Za-z_$][\w$]*$/.test(text)) return text;
        }
      }
    }
  }

  if (node.name === 'ImplItem') {
    const header = state.sliceDoc(node.from, Math.min(node.to, node.from + 120)).split('{')[0]?.trim();
    return header?.replace(/^impl\s+/, '') || null;
  }

  return null;
}

function fallbackRegexOutline(state: EditorState): FileSymbol[] {
  const symbols: FileSymbol[] = [];
  const doc = state.doc;
  const lineCount = Math.min(doc.lines, 4000);
  const patterns: { re: RegExp; kind: SymbolKind }[] = [
    { re: /^\s*(?:export\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/, kind: 'class' },
    { re: /^\s*(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/, kind: 'interface' },
    { re: /^\s*(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*(?:=|<)/, kind: 'type' },
    { re: /^\s*(?:export\s+)?enum\s+([A-Za-z_$][\w$]*)/, kind: 'enum' },
    { re: /^\s*(?:export\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/, kind: 'function' },
    { re: /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/, kind: 'function' },
    { re: /^\s*(?:pub\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)/, kind: 'function' },
    { re: /^\s*func\s+(?:\([^)]*\)\s+)?([A-Za-z_]\w*)\s*\(/, kind: 'function' },
    { re: /^\s*(?:pub\s+)?struct\s+([A-Za-z_]\w*)/, kind: 'class' },
    { re: /^\s*(?:pub\s+)?trait\s+([A-Za-z_]\w*)/, kind: 'interface' },
    { re: /^(#{1,4})\s+(.+)/, kind: 'heading' },
  ];

  for (let lineNum = 1; lineNum <= lineCount; lineNum += 1) {
    const line = doc.line(lineNum);
    for (const { re, kind } of patterns) {
      const m = re.exec(line.text);
      if (!m) continue;
      const name = (kind === 'heading' ? m[2] : m[1]).trim();
      if (!name) break;
      symbols.push({
        id: `${kind}:${name}:${lineNum}`,
        name,
        kind,
        line: lineNum,
        endLine: lineNum,
        from: line.from,
        to: line.to,
        depth: kind === 'heading' ? Math.max(0, m[1].length - 1) : 0,
      });
      break;
    }
  }
  return symbols;
}

export function extractFileOutline(state: EditorState): FileSymbol[] {
  const tree = syntaxTree(state);
  const symbols: FileSymbol[] = [];
  const scopeStack: FileSymbol[] = [];

  tree.iterate({
    enter(nodeRef) {
      const node = nodeRef.node;
      const kind = SCOPE_NODE_KIND[node.name];
      if (!kind) return;

      const name = extractNodeName(state, node, kind);
      if (!name) return;

      const startLine = state.doc.lineAt(node.from).number;
      const endLine = state.doc.lineAt(node.to).number;
      const parent = scopeStack.at(-1);
      const effectiveKind: SymbolKind =
        kind === 'function' && parent && (parent.kind === 'class' || parent.kind === 'interface')
          ? 'method'
          : kind;

      const symbol: FileSymbol = {
        id: `${effectiveKind}:${name}:${startLine}:${node.from}`,
        name,
        kind: effectiveKind,
        line: startLine,
        endLine,
        from: node.from,
        to: node.to,
        depth: scopeStack.length,
        parentId: parent?.id,
        parentName: parent?.name,
        heritage:
          effectiveKind === 'class' || effectiveKind === 'interface'
            ? extractHeritage(state, node)
            : undefined,
      };
      symbols.push(symbol);
      scopeStack.push(symbol);
    },
    leave(nodeRef) {
      const top = scopeStack.at(-1);
      if (top && top.from === nodeRef.from && top.to === nodeRef.to) {
        scopeStack.pop();
      }
    },
  });

  if (symbols.length === 0) {
    return fallbackRegexOutline(state);
  }
  return symbols;
}

export function enclosingBreadcrumb(outline: FileSymbol[], pos: number, lineNum: number): FileSymbol[] {
  const matched = outline.filter((sym) =>
    sym.to > sym.from ? pos >= sym.from && pos <= sym.to : lineNum >= sym.line && lineNum <= sym.endLine,
  );
  if (matched.length > 0) return matched;
  // Fallback for regex-only outlines: return the closest preceding top-level symbol
  let prev: FileSymbol | undefined;
  for (const sym of outline) {
    if (sym.line <= lineNum) prev = sym;
    else break;
  }
  return prev ? [prev] : [];
}

export function getSymbolAtPos(state: EditorState, pos: number): CursorSymbolInfo | null {
  const tree = syntaxTree(state);
  const resolved = tree.resolveInner(pos, -1);
  for (let cur: SyntaxNode | null = resolved; cur; cur = cur.parent) {
    if (SKIP_IDENTIFIER_PARENTS.has(cur.name)) return null;
  }

  const line = state.doc.lineAt(pos);
  const offset = pos - line.from;
  const text = line.text;
  let start = offset;
  let end = offset;
  while (start > 0 && /[A-Za-z0-9_$]/.test(text[start - 1])) start -= 1;
  while (end < text.length && /[A-Za-z0-9_$]/.test(text[end])) end += 1;

  const word = text.slice(start, end);
  if (!word || /^[0-9]/.test(word) || word.length < 2) return null;
  if (KEYWORDS.has(word)) return null;

  return {
    name: word,
    line: line.number,
    from: line.from + start,
    to: line.from + end,
  };
}

const KEYWORDS = new Set([
  'const', 'let', 'var', 'function', 'return', 'export', 'import', 'from', 'default',
  'async', 'await', 'if', 'else', 'for', 'while', 'switch', 'case', 'break', 'continue',
  'try', 'catch', 'finally', 'throw', 'new', 'class', 'extends', 'implements', 'interface',
  'type', 'enum', 'public', 'private', 'protected', 'static', 'readonly', 'void', 'null',
  'undefined', 'true', 'false', 'this', 'super', 'def', 'self', 'cls', 'None', 'True', 'False',
  'elif', 'pass', 'with', 'as', 'yield', 'lambda', 'raise', 'fn', 'pub', 'struct', 'impl',
  'trait', 'match', 'use', 'mod', 'crate', 'where', 'func', 'package', 'chan', 'defer', 'go',
  'string', 'number', 'boolean', 'any', 'unknown', 'never', 'object', 'int', 'float', 'bool',
  'str', 'list', 'dict', 'set', 'tuple',
]);

export interface LocalDiagnostic {
  from: number;
  to: number;
  line: number;
  severity: 'error' | 'warning' | 'info';
  message: string;
  rule: string;
  fix?: { label: string; from: number; to: number; insert: string };
}

export interface ContextAction {
  id: string;
  label: string;
  group: 'Quick Fix' | 'Intention' | 'AI' | 'Language';
  hint?: string;
  apply?: () => { from: number; to: number; insert: string } | null;
  actionKind?:
    | 'ai-explain'
    | 'ai-generate'
    | 'ai-tests'
    | 'ai-refactor'
    | 'ai-problems'
    | 'ai-explain-error'
    | 'edit-injection'
    | 'auto-import'
    | 'create-symbol'
    | 'reformat';
}

export interface RunnableTarget {
  line: number;
  label: string;
  kind: 'test' | 'main';
  testName?: string;
}

export interface LanguageInjection {
  lang: 'sql' | 'regex' | 'html' | 'json';
  from: number;
  to: number;
  content: string;
}

export function expandSelectionRange(
  state: EditorState,
  from: number,
  to: number,
): { from: number; to: number } | null {
  const tree = syntaxTree(state);
  let node: SyntaxNode | null = tree.resolveInner(from, 1);
  while (node && node.from >= from && node.to <= to) {
    node = node.parent;
  }
  if (node && (node.from < from || node.to > to)) {
    return { from: node.from, to: node.to };
  }
  // Fallback: word -> line -> whole document
  const line = state.doc.lineAt(from);
  if (from === to) {
    const word = getSymbolAtPos(state, from);
    if (word && (word.from !== from || word.to !== to)) return { from: word.from, to: word.to };
  }
  if (from > line.from || to < line.to) return { from: line.from, to: line.to };
  if (from > 0 || to < state.doc.length) return { from: 0, to: state.doc.length };
  return null;
}

export function getLocalDiagnostics(state: EditorState, filename: string): LocalDiagnostic[] {
  const diagnostics: LocalDiagnostic[] = [];
  const doc = state.doc;
  const fullText = doc.toString();

  // JSON strict syntax check
  if (/\.json$/i.test(filename)) {
    try {
      JSON.parse(fullText);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Invalid JSON';
      const lineMatch = /line\s+(\d+)/i.exec(msg);
      const posMatch = /position\s+(\d+)/i.exec(msg);
      const pos = posMatch ? Math.min(Number(posMatch[1]), doc.length) : lineMatch ? doc.line(Math.min(Number(lineMatch[1]), doc.lines)).from : 0;
      const lineInfo = doc.lineAt(pos);
      diagnostics.push({ from: lineInfo.from, to: Math.max(lineInfo.from + 1, lineInfo.to), line: lineInfo.number, severity: 'error', message: msg, rule: 'json-syntax' });
    }
    return diagnostics;
  }

  const lineCount = Math.min(doc.lines, 2500);
  const stack: { ch: string; pos: number; line: number }[] = [];
  const pairs: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

  for (let ln = 1; ln <= lineCount; ln += 1) {
    const line = doc.line(ln);
    const t = line.text;
    const trimmed = t.trim();

    if (/^\s*debugger\s*;?\s*$/.test(t)) {
      diagnostics.push({
        from: line.from,
        to: line.to,
        line: ln,
        severity: 'warning',
        message: 'Debugger statement left in code',
        rule: 'no-debugger',
        fix: { label: 'Remove debugger statement', from: line.from, to: Math.min(doc.length, line.to + 1), insert: '' },
      });
    }
    const emptyCatch = /catch\s*\([^)]*\)\s*\{\s*\}/.exec(t);
    if (emptyCatch) {
      const idx = line.from + emptyCatch.index;
      diagnostics.push({
        from: idx,
        to: idx + emptyCatch[0].length,
        line: ln,
        severity: 'warning',
        message: 'Empty catch block silently swallows errors',
        rule: 'no-empty-catch',
      });
    }
    const consoleIdx = /\bconsole\.log\(/.exec(t);
    if (consoleIdx && !trimmed.startsWith('//')) {
      diagnostics.push({
        from: line.from + consoleIdx.index,
        to: line.from + consoleIdx.index + 11,
        line: ln,
        severity: 'info',
        message: 'console.log statement',
        rule: 'no-console',
        fix: { label: 'Comment out console.log', from: line.from, to: line.from, insert: '// ' },
      });
    }
    if (/(?:TODO|FIXME|HACK|BUG)\b/.test(t)) {
      const m = /(?:TODO|FIXME|HACK|BUG)[^\n]*/.exec(t);
      if (m) {
        diagnostics.push({
          from: line.from + m.index,
          to: line.to,
          line: ln,
          severity: 'info',
          message: m[0].slice(0, 100),
          rule: 'todo',
        });
      }
    }

    // Track unmatched delimiters on non-comment/non-markdown lines
    if (!/\.md$/i.test(filename) && !trimmed.startsWith('//') && !trimmed.startsWith('*') && !trimmed.startsWith('#')) {
      let inStr: string | null = null;
      for (let i = 0; i < t.length; i += 1) {
        const ch = t[i];
        if (inStr) {
          if (ch === '\\') { i += 1; continue; }
          if (ch === inStr) inStr = null;
          continue;
        }
        if (ch === '/' && t[i + 1] === '/') break;
        if (ch === '"' || ch === "'" || ch === '`') { inStr = ch; continue; }
        if (ch === '(' || ch === '[' || ch === '{') {
          stack.push({ ch, pos: line.from + i, line: ln });
        } else if (pairs[ch]) {
          const top = stack.at(-1);
          if (top && top.ch === pairs[ch]) stack.pop();
        }
      }
    }
    if (diagnostics.length >= 120) break;
  }

  for (const unclosed of stack.slice(-5)) {
    diagnostics.push({
      from: unclosed.pos,
      to: Math.min(doc.length, unclosed.pos + 1),
      line: unclosed.line,
      severity: 'error',
      message: `Unclosed '${unclosed.ch}'`,
      rule: 'syntax-brace',
    });
  }

  return diagnostics;
}

export function getLanguageInjectionAtPos(state: EditorState, pos: number): LanguageInjection | null {
  const tree = syntaxTree(state);
  let node: SyntaxNode | null = tree.resolveInner(pos, -1);
  while (node && !['String', 'TemplateString', 'RegExp'].includes(node.name)) {
    node = node.parent;
  }
  if (!node) return null;
  const raw = state.sliceDoc(node.from, node.to);
  if (node.name === 'RegExp') {
    return { lang: 'regex', from: node.from, to: node.to, content: raw };
  }
  const inner = raw.slice(1, -1);
  if (/^\s*(?:SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|WITH)\b/i.test(inner)) {
    return { lang: 'sql', from: node.from + 1, to: node.to - 1, content: inner };
  }
  if (/^\s*<[a-zA-Z][\s\S]*>/.test(inner)) {
    return { lang: 'html', from: node.from + 1, to: node.to - 1, content: inner };
  }
  if (/^\s*[\[{][\s\S]*[\]}]\s*$/.test(inner)) {
    return { lang: 'json', from: node.from + 1, to: node.to - 1, content: inner };
  }
  return null;
}

export function getRunnableTargets(text: string, filename: string): RunnableTarget[] {
  const lines = text.split(/\r?\n/);
  const targets: RunnableTarget[] = [];
  for (let i = 0; i < Math.min(lines.length, 3000); i += 1) {
    const l = lines[i];
    const jsTest = /^\s*(?:it|test|describe)\s*\(\s*['"`]([^'"`]+)['"`]/.exec(l);
    if (jsTest) {
      targets.push({ line: i + 1, label: `Run "${jsTest[1]}"`, kind: 'test', testName: jsTest[1] });
      continue;
    }
    const pyTest = /^\s*(?:async\s+)?def\s+(test_[A-Za-z0-9_]+)\s*\(/.exec(l);
    if (pyTest) {
      targets.push({ line: i + 1, label: `Run ${pyTest[1]}`, kind: 'test', testName: pyTest[1] });
      continue;
    }
    const goTest = /^\s*func\s+(Test[A-Za-z0-9_]+)\s*\(/.exec(l);
    if (goTest) {
      targets.push({ line: i + 1, label: `Run ${goTest[1]}`, kind: 'test', testName: goTest[1] });
      continue;
    }
    if (/\b(?:func\s+main\s*\(|fn\s+main\s*\(|public\s+static\s+void\s+main\s*\(|if\s+__name__\s*==\s*['"]__main__['"])/.test(l)) {
      targets.push({ line: i + 1, label: `Run ${filename}`, kind: 'main' });
    }
  }
  return targets;
}

export function reformatCode(text: string, filename: string): string {
  if (/\.json$/i.test(filename)) {
    try {
      return `${JSON.stringify(JSON.parse(text), null, 2)}\n`;
    } catch {
      return text;
    }
  }
  const lines = text.split(/\r?\n/);
  const isPython = /\.py$/i.test(filename);
  let indent = 0;
  const formatted = lines.map((raw) => {
    const trimmed = raw.trimEnd();
    if (!trimmed.trim()) return '';
    if (isPython) return trimmed;
    const stripped = trimmed.trim();
    if (/^[}\])]/.test(stripped)) indent = Math.max(0, indent - 1);
    const out = `${'  '.repeat(indent)}${stripped}`;
    const opens = (stripped.match(/[{[(]/g) ?? []).length;
    const closes = (stripped.match(/[}\])]/g) ?? []).length;
    indent = Math.max(0, indent + opens - closes);
    return out;
  });
  return `${formatted.join('\n').replace(/\n{3,}/g, '\n\n')}\n`;
}

export function collectIdentifierPool(state: EditorState): string[] {
  const text = state.doc.toString().slice(0, 60_000);
  const pool = new Set<string>(KEYWORDS);
  for (const m of text.matchAll(/\b[A-Za-z_$][A-Za-z0-9_$]{1,48}\b/g)) {
    pool.add(m[0]);
    if (pool.size >= 400) break;
  }
  return [...pool];
}
