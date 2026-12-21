import { WorkspaceButton } from '@/components/ui/workspace-button';
import { lazy, Suspense, useEffect, useId, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUpRight,
  Columns2,
  MessageSquare,
  Rows2,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { highlightTree, tags } from '@lezer/highlight';
import { HighlightStyle } from '@codemirror/language';
import { Button } from '@/components/motion/button';
import { FileDiff, type FileDiffLine } from '@/components/agents/file-diff';
import { WorkspaceInput as Input } from '@/components/ui/workspace-input';
import { EditorContextMenu, type ContextMenuItem } from '@/components/editor-context-menu';
import {
  addAgentNote,
  addReviewComment,
  removeReviewComment,
  useIdeStore,
} from '@/lib/ide-store';
import { detectFileLanguage } from '../file-language';
import { Loader } from '@/components/motion/loader';

const CodeEditor = lazy(() => import('../CodeEditor'));

interface DiffRow {
  kind: 'same' | 'add' | 'remove' | 'change';
  leftNum?: number;
  rightNum?: number;
  leftText: string;
  rightText: string;
}

const DARK_STYLE = HighlightStyle.define([
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: 'oklch(0.62 0 0)', fontStyle: 'italic' },
  { tag: [tags.keyword, tags.operatorKeyword, tags.controlKeyword, tags.definitionKeyword, tags.moduleKeyword], color: '#c4a7e7' },
  { tag: [tags.string, tags.special(tags.string)], color: '#a6e3a1' },
  { tag: [tags.number, tags.integer, tags.float, tags.bool, tags.null, tags.atom], color: '#f6c177' },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: '#89b4fa' },
  { tag: [tags.typeName, tags.className, tags.namespace, tags.tagName], color: '#ebbcba' },
  { tag: [tags.attributeName, tags.propertyName], color: '#9ccfd8' },
  { tag: [tags.operator, tags.punctuation, tags.separator, tags.bracket], color: 'oklch(0.74 0 0)' },
  { tag: [tags.heading, tags.strong], color: '#f5e0dc', fontWeight: '600' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: [tags.link, tags.url], color: '#89dceb', textDecoration: 'underline' },
]);

const LIGHT_STYLE = HighlightStyle.define([
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: 'oklch(0.54 0 0)', fontStyle: 'italic' },
  { tag: [tags.keyword, tags.operatorKeyword, tags.controlKeyword, tags.definitionKeyword, tags.moduleKeyword], color: '#6e40c9' },
  { tag: [tags.string, tags.special(tags.string)], color: '#0f766e' },
  { tag: [tags.number, tags.integer, tags.float, tags.bool, tags.null, tags.atom], color: '#b45309' },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: '#1d4ed8' },
  { tag: [tags.typeName, tags.className, tags.namespace, tags.tagName], color: '#be123c' },
  { tag: [tags.attributeName, tags.propertyName], color: '#0369a1' },
  { tag: [tags.operator, tags.punctuation, tags.separator, tags.bracket], color: 'oklch(0.45 0 0)' },
  { tag: [tags.heading, tags.strong], color: '#111827', fontWeight: '600' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: [tags.link, tags.url], color: '#0284c7', textDecoration: 'underline' },
]);

// Map HighlightStyle rule class names to inline CSS properties using CSS rules extracted once
function useSyntaxLineMap(filename: string, code: string, dark: boolean) {
  const [parser, setParser] = useState<{ parse: (input: string) => unknown } | null>(null);
  useEffect(() => {
    let cancelled = false;
    const desc = detectFileLanguage(filename);
    if (!desc) {
      setParser(null);
      return;
    }
    void desc.load().then((support) => {
      if (!cancelled) {
        const lang = support.language as unknown as { parser?: { parse: (input: string) => unknown } };
        setParser(lang.parser ?? null);
      }
    }).catch(() => {
      if (!cancelled) setParser(null);
    });
    return () => {
      cancelled = true;
    };
  }, [filename]);

  return useMemo(() => {
    const lines = code.split('\n');
    if (!parser || code.length > 200_000) return null;
    try {
      const style = dark ? DARK_STYLE : LIGHT_STYLE;
      const classStyles = new Map<string, string>();
      const rules = (style.module as unknown as { getRules?: () => string })?.getRules?.() ?? '';
      for (const m of rules.matchAll(/\.(tok-[\w-]+)\s*\{([^}]+)\}/g)) {
        classStyles.set(m[1], m[2].trim());
      }
      const tree = parser.parse(code);
      const lineStarts: number[] = [0];
      for (let i = 0; i < lines.length - 1; i += 1) {
        lineStarts.push(lineStarts[i] + lines[i].length + 1);
      }
      const spansByLine = new Map<number, { start: number; end: number; style: string }[]>();
      const findLine = (offset: number) => {
        let lo = 0;
        let hi = lineStarts.length - 1;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          if (lineStarts[mid] <= offset) lo = mid + 1;
          else hi = mid - 1;
        }
        return Math.max(0, hi);
      };
      highlightTree(tree as Parameters<typeof highlightTree>[0], style, (from, to, classes) => {
        const css = classes
          .split(' ')
          .map((c) => classStyles.get(c) ?? '')
          .filter(Boolean)
          .join(';');
        if (!css) return;
        const startLine = findLine(from);
        const endLine = findLine(Math.max(from, to - 1));
        for (let ln = startLine; ln <= endLine; ln += 1) {
          const ls = lineStarts[ln];
          const le = ls + lines[ln].length;
          const s = Math.max(from, ls) - ls;
          const e = Math.min(to, le) - ls;
          if (e <= s) continue;
          const arr = spansByLine.get(ln) ?? [];
          arr.push({ start: s, end: e, style: css });
          spansByLine.set(ln, arr);
        }
      });
      return spansByLine;
    } catch {
      return null;
    }
  }, [parser, code, dark]);
}

function renderHighlightedLine(
  text: string,
  spans: { start: number; end: number; style: string }[] | undefined,
) {
  if (!text) return ' ';
  if (!spans || !spans.length) return text;
  const sorted = [...spans].sort((a, b) => a.start - b.start);
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  for (let i = 0; i < sorted.length; i += 1) {
    const sp = sorted[i];
    if (sp.start > cursor) parts.push(text.slice(cursor, sp.start));
    const cssObj: Record<string, string> = {};
    for (const decl of sp.style.split(';')) {
      const idx = decl.indexOf(':');
      if (idx <= 0) continue;
      const key = decl.slice(0, idx).trim().replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      cssObj[key] = decl.slice(idx + 1).trim();
    }
    const end = Math.max(sp.end, cursor);
    if (end > sp.start) {
      parts.push(
        <span key={i} style={cssObj}>
          {text.slice(Math.max(sp.start, cursor), end)}
        </span>,
      );
      cursor = end;
    }
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return parts;
}

function buildDiffRows(original: string, modified: string, ignoreWhitespace: boolean): DiffRow[] {
  const norm = (s: string) => (ignoreWhitespace ? s.replace(/\s+/g, ' ').trim() : s);
  const a = original.split('\n');
  const b = modified.split('\n');
  const rows: DiffRow[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && norm(a[i]) === norm(b[j])) {
      rows.push({ kind: 'same', leftNum: i + 1, rightNum: j + 1, leftText: a[i], rightText: b[j] });
      i += 1;
      j += 1;
    } else if (i + 1 < a.length && j < b.length && norm(a[i + 1]) === norm(b[j])) {
      rows.push({ kind: 'remove', leftNum: i + 1, leftText: a[i], rightText: '' });
      i += 1;
    } else if (j + 1 < b.length && i < a.length && norm(a[i]) === norm(b[j + 1])) {
      rows.push({ kind: 'add', rightNum: j + 1, leftText: '', rightText: b[j] });
      j += 1;
    } else if (i < a.length && j < b.length) {
      rows.push({ kind: 'change', leftNum: i + 1, rightNum: j + 1, leftText: a[i], rightText: b[j] });
      i += 1;
      j += 1;
    } else if (i < a.length) {
      rows.push({ kind: 'remove', leftNum: i + 1, leftText: a[i], rightText: '' });
      i += 1;
    } else {
      rows.push({ kind: 'add', rightNum: j + 1, leftText: '', rightText: b[j] });
      j += 1;
    }
    if (rows.length > 2000) break;
  }
  return rows;
}

export function DiffViewer({
  repoPath,
  path,
  original,
  modified,
  dark = true,
  title,
  editable,
  onSaveModified,
  onJumpToSource,
  onAskAgentConflict,
  onAskAgent,
  onRollback,
}: {
  repoPath: string;
  path: string;
  original: string;
  modified: string;
  dark?: boolean;
  title?: string;
  editable?: boolean;
  onSaveModified?: (next: string) => void;
  onJumpToSource?: (line: number) => void;
  onAskAgentConflict?: (path: string, content: string) => void;
  onAskAgent?: (title: string, prompt: string) => void;
  onRollback?: () => void;
}) {
  const viewerId = useId();
  const rowId = (index: number) => `${viewerId}-diff-row-${index}`;
  const [layout, setLayout] = useState<'side-by-side' | 'unified'>('side-by-side');
  const [unifiedOpen, setUnifiedOpen] = useState(true);
  const [ignoreWhitespace, setIgnoreWhitespace] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(modified);
  const [diffIdx, setDiffIdx] = useState(0);
  const [commentLine, setCommentLine] = useState<number | null>(null);
  const [commentDraft, setCommentDraft] = useState('');
  const [ctx, setCtx] = useState<{ open: boolean; x: number; y: number; line: number; text: string }>({
    open: false, x: 0, y: 0, line: 1, text: '',
  });
  const store = useIdeStore();
  const fileComments = store.reviewComments.filter((c) => c.repoPath === repoPath && c.path === path);

  const syntaxFile = path.includes('.') ? path : 'diff.diff';
  const leftSpans = useSyntaxLineMap(syntaxFile, original, dark);
  const rightSpans = useSyntaxLineMap(syntaxFile, modified, dark);

  const hasConflict = /^<{7}\s/m.test(modified) && /^>{7}\s/m.test(modified);
  const rows = useMemo(() => buildDiffRows(original, modified, ignoreWhitespace), [original, modified, ignoreWhitespace]);
  const changedIndices = useMemo(
    () => rows.map((r, idx) => (r.kind !== 'same' ? idx : -1)).filter((i) => i >= 0),
    [rows],
  );

  const nextDiff = () => {
    if (!changedIndices.length) return;
    const next = (diffIdx + 1) % changedIndices.length;
    setDiffIdx(next);
    setUnifiedOpen(true);
    requestAnimationFrame(() => {
      document.getElementById(rowId(changedIndices[next]))?.scrollIntoView({ block: 'center', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
    });
  };

  // Wire F7 (Next Difference) & F4 (Jump to Source) inside diff viewer
  useEffect(() => {
    if (editing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'F7') {
        e.preventDefault();
        nextDiff();
      } else if (e.key === 'F4' && onJumpToSource) {
        e.preventDefault();
        onJumpToSource(rows[changedIndices[diffIdx]]?.rightNum ?? 1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  function resolveConflict(choice: 'ours' | 'theirs' | 'both') {
    const resolved = modified.replace(
      /<<<<<<<[^\n]*\n([\s\S]*?)=======\n([\s\S]*?)>>>>>>>[^\n]*\n?/g,
      (_, ours: string, theirs: string) => (choice === 'ours' ? ours : choice === 'theirs' ? theirs : `${ours}${theirs}`),
    );
    setDraft(resolved);
    onSaveModified?.(resolved);
  }

  const rowBg = (kind: DiffRow['kind'], side: 'left' | 'right') => {
    if (kind === 'same') return '';
    if (kind === 'add' && side === 'right') return 'bg-emerald-500/12';
    if (kind === 'remove' && side === 'left') return 'bg-rose-500/12';
    if (kind === 'change') return side === 'left' ? 'bg-rose-500/10' : 'bg-emerald-500/10';
    return 'opacity-30';
  };

  const ctxItems: ContextMenuItem[] = [
    ...(onJumpToSource ? [{ id: 'j', label: 'Jump to Source', shortcut: 'F4', onSelect: () => onJumpToSource(ctx.line) }] : []),
    { id: 'c', label: 'Add Review Comment…', onSelect: () => { setLayout('side-by-side'); setCommentLine(ctx.line); } },
    { id: 'n', label: 'Add Note for Agent', onSelect: () => addAgentNote({ repoPath, path, line: ctx.line, endLine: ctx.line, snippet: ctx.text, note: `Review diff line ${ctx.line}: ${ctx.text}` }) },
    ...(onAskAgent ? [{
      id: 'ai',
      label: 'AI Actions',
      children: [
        { id: 'ai-exp', label: 'Explain This Change', onSelect: () => onAskAgent(`Explain diff · ${path}`, `Explain the change at \`${path}:${ctx.line}\`:\n\`\`\`\n${ctx.text}\n\`\`\``) },
        { id: 'ai-prob', label: 'Find Potential Problems', onSelect: () => onAskAgent(`Review diff · ${path}`, `Check for bugs or edge cases in this diff of \`${path}\`:\n\`\`\`\n${modified.slice(0, 5000)}\n\`\`\``) },
      ],
    }] : []),
    { id: 'sep1', label: '', separator: true },
    { id: 'nd', label: 'Next Difference', shortcut: 'F7', disabled: !changedIndices.length, onSelect: nextDiff },
    { id: 'ly', label: layout === 'side-by-side' ? 'Switch to Unified Diff' : 'Switch to Side-by-Side Diff', onSelect: () => setLayout((l) => (l === 'side-by-side' ? 'unified' : 'side-by-side')) },
    { id: 'ws', label: ignoreWhitespace ? 'Show Whitespace Changes' : 'Ignore Whitespace', onSelect: () => setIgnoreWhitespace((v) => !v) },
    { id: 'cp', label: 'Copy Reference', shortcut: '⌘⌥⇧C', onSelect: () => void navigator.clipboard?.writeText(`${path}:${ctx.line}`) },
    ...(onRollback ? [{ id: 'rb', label: 'Rollback File', shortcut: '⌘⌥Z', danger: true, onSelect: onRollback }] : []),
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[var(--radius)] bg-[var(--surface-inset)]">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[11.5px]">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate font-mono font-medium">{title ?? path}</span>
          <span className="text-[10.5px] text-[var(--muted-foreground)]">
            {changedIndices.length} {changedIndices.length === 1 ? 'change' : 'changes'}
          </span>
        </div>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="sm" className="h-6 rounded-full px-2 text-[11px]" onClick={() => setIgnoreWhitespace((v) => !v)}>
            {ignoreWhitespace ? 'Whitespace ignored' : 'Ignore ws'}
          </Button>
          <Button variant="ghost" size="sm" className="h-6 rounded-full px-2 text-[11px]" onClick={nextDiff} disabled={!changedIndices.length}>
            <ArrowDown size={11} /> Next (F7)
          </Button>
          <Button variant="ghost" size="icon" className="size-6 rounded-full" title={layout === 'side-by-side' ? 'Unified view' : 'Side-by-side view'} onClick={() => setLayout((l) => (l === 'side-by-side' ? 'unified' : 'side-by-side'))}>
            {layout === 'side-by-side' ? <Rows2 size={12} /> : <Columns2 size={12} />}
          </Button>
          {editable && (
            <Button
              variant="ghost"
              size="sm"
              className="h-6 rounded-full px-2 text-[11px]"
              onClick={() => {
                if (editing) {
                  onSaveModified?.(draft);
                  setEditing(false);
                } else {
                  setDraft(modified);
                  setEditing(true);
                }
              }}
            >
              {editing ? 'Save' : 'Edit'}
            </Button>
          )}
          {onJumpToSource && (
            <Button variant="ghost" size="sm" className="h-6 rounded-full px-2 text-[11px]" onClick={() => onJumpToSource(rows[changedIndices[diffIdx]]?.rightNum ?? 1)}>
              <ArrowUpRight size={11} /> Source (F4)
            </Button>
          )}
        </div>
      </div>

      {hasConflict && (
        <div className="flex flex-wrap items-center gap-2 bg-amber-500/12 px-3 py-2 text-[11.5px]">
          <span className="font-medium">Merge conflict detected</span>
          <div className="ml-auto flex flex-wrap items-center gap-1">
            <Button variant="ghost" size="sm" className="h-6 rounded-full px-2 text-[11px]" onClick={() => resolveConflict('ours')}>Accept Ours</Button>
            <Button variant="ghost" size="sm" className="h-6 rounded-full px-2 text-[11px]" onClick={() => resolveConflict('theirs')}>Accept Theirs</Button>
            <Button variant="ghost" size="sm" className="h-6 rounded-full px-2 text-[11px]" onClick={() => resolveConflict('both')}>Accept Both</Button>
            {onAskAgentConflict && (
              <Button size="sm" className="h-6 rounded-full px-2.5 text-[11px]" onClick={() => onAskAgentConflict(path, modified)}>
                <Sparkles size={11} /> Ask Agent
              </Button>
            )}
          </div>
        </div>
      )}

      {editing ? (
        <div className="min-h-0 flex-1 overflow-hidden">
          <Suspense fallback={<div className="grid h-full place-items-center"><Loader size={18} /></div>}>
            <CodeEditor
            filename={syntaxFile}
            value={draft}
            dark={dark}
            onChange={setDraft}
            onSave={() => {
              onSaveModified?.(draft);
              setEditing(false);
            }}
            />
          </Suspense>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto font-mono text-[11.5px] leading-[1.6]">
          {layout === 'side-by-side' ? (
            <div className="min-w-[640px]">
              {rows.map((r, idx) => {
                const lineNum = r.rightNum ?? r.leftNum ?? idx + 1;
                const lineComments = r.rightNum ? fileComments.filter((c) => c.line === r.rightNum) : [];
                return (
                  <div
                    key={idx}
                    id={rowId(idx)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setCtx({ open: true, x: e.clientX, y: e.clientY, line: lineNum, text: r.rightText || r.leftText });
                    }}
                  >
                    <div className="group grid grid-cols-2">
                      <div className={`flex min-w-0 gap-2 px-2 ${rowBg(r.kind, 'left')}`}>
                        <span className="w-7 shrink-0 select-none text-right text-[var(--muted-foreground)] opacity-60">{r.leftNum ?? ''}</span>
                        <span className="min-w-0 flex-1 whitespace-pre-wrap break-all">
                          {renderHighlightedLine(r.leftText, r.leftNum ? leftSpans?.get(r.leftNum - 1) : undefined)}
                        </span>
                      </div>
                      <div className={`flex min-w-0 gap-2 px-2 ${rowBg(r.kind, 'right')}`}>
                        <WorkspaceButton
                          type="button"
                          title="Add review comment"
                          aria-label={`Add review comment on line ${lineNum}`}
                          onClick={() => setCommentLine(commentLine === lineNum ? null : lineNum)}
                          className="w-7 shrink-0 select-none text-right text-[var(--muted-foreground)] opacity-60 hover:opacity-100"
                        >
                          {r.rightNum ?? ''}
                        </WorkspaceButton>
                        <span className="min-w-0 flex-1 whitespace-pre-wrap break-all">
                          {renderHighlightedLine(r.rightText, r.rightNum ? rightSpans?.get(r.rightNum - 1) : undefined)}
                        </span>
                        <WorkspaceButton
                          type="button"
                          aria-label="Comment on line"
                          onClick={() => setCommentLine(lineNum)}
                          className="opacity-0 transition-opacity group-hover:opacity-60 focus-visible:opacity-100 hover:!opacity-100"
                        >
                          <MessageSquare size={11} />
                        </WorkspaceButton>
                      </div>
                    </div>
                    {lineComments.map((c) => (
                      <div key={c.id} className="flex items-center justify-between gap-2 bg-[var(--popover)] px-4 py-1.5 font-sans text-[11.5px]">
                        <span>{c.body}</span>
                        <WorkspaceButton type="button" onClick={() => removeReviewComment(c.id)} aria-label="Remove review comment" className="text-[var(--muted-foreground)] hover:text-[var(--foreground)]">
                          <Trash2 size={11} />
                        </WorkspaceButton>
                      </div>
                    ))}
                    {commentLine === lineNum && (
                      <div className="flex items-center gap-2 bg-[var(--popover)] px-4 py-2 font-sans">
                        <div className="flex-1">
                          <Input
                            placeholder={`Review comment on line ${lineNum}…`}
                            value={commentDraft}
                            onChange={setCommentDraft}
                            autoFocus
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && commentDraft.trim()) {
                                addReviewComment({ repoPath, path, line: lineNum, body: commentDraft.trim() });
                                setCommentDraft('');
                                setCommentLine(null);
                              } else if (e.key === 'Escape') {
                                setCommentLine(null);
                              }
                            }}
                          />
                        </div>
                        <Button
                          size="sm"
                          className="h-7 rounded-full text-[11px]"
                          onClick={() => {
                            if (!commentDraft.trim()) return;
                            addReviewComment({ repoPath, path, line: lineNum, body: commentDraft.trim() });
                            setCommentDraft('');
                            setCommentLine(null);
                          }}
                        >
                          Comment
                        </Button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="px-3 pb-3">
              <FileDiff
                file="Unified diff"
                status="complete"
                open={unifiedOpen}
                onOpenChange={setUnifiedOpen}
                collapseOnComplete={false}
                language="text"
                maxHeight="none"
                labels={{ applied: 'Changes' }}
                lines={rows.flatMap((row, index): FileDiffLine[] => {
                  const anchorId = rowId(index);
                  const removed: FileDiffLine = { id: `${anchorId}-old`, anchorId, type: 'removed', oldLine: row.leftNum, content: row.leftText };
                  const added: FileDiffLine = { id: `${anchorId}-new`, anchorId, type: 'added', newLine: row.rightNum, content: row.rightText };
                  if (row.kind === 'change') return [removed, { ...added, anchorId: undefined }];
                  if (row.kind === 'remove') return [removed];
                  if (row.kind === 'add') return [added];
                  return [{ id: `${anchorId}-same`, anchorId, type: 'context', oldLine: row.leftNum, newLine: row.rightNum, content: row.rightText }];
                })}
                renderLine={(line) => renderHighlightedLine(
                  line.content,
                  line.type === 'removed'
                    ? line.oldLine ? leftSpans?.get(line.oldLine - 1) : undefined
                    : line.newLine ? rightSpans?.get(line.newLine - 1) : undefined,
                )}
                onLineContextMenu={(line, event) => {
                  event.preventDefault();
                  setCtx({ open: true, x: event.clientX, y: event.clientY, line: line.newLine ?? line.oldLine ?? 1, text: line.content });
                }}
              />
            </div>
          )}
        </div>
      )}

      <EditorContextMenu
        open={ctx.open}
        x={ctx.x}
        y={ctx.y}
        items={ctxItems}
        onClose={() => setCtx((p) => ({ ...p, open: false }))}
      />
    </div>
  );
}
