import { WorkspaceButton } from '@/components/ui/workspace-button';
import {
  ArrowUpRight,
  CircleDot,
  FileCode2,
  MessageSquarePlus,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { lazy, Suspense, useEffect, useState } from 'react';
import { Button } from '@/components/motion/button';
import { WorkspaceDialog } from '@/components/ui/workspace-dialog';
import { Card } from '@/components/motion/card';
import { CodeBlock } from '@/components/agents/code-block';
import { WorkspaceInput as Input, WorkspaceTextarea } from '@/components/ui/workspace-input';
import { Checkbox } from '@/components/motion/checkbox';
import { Loader } from '@/components/motion/loader';
import { MENU_ITEM_CLASS, MenuItemHighlight } from '@/components/motion/menu/menu-item-highlight';
import type { ContextAction, LanguageInjection } from '@/lib/code-semantics';
import type { QuickDocResult, RefactorPreviewResult, StructuralHit } from '@/lib/ide-api';
import type { Breakpoint, NavHistoryEntry } from '@/lib/ide-store';
import type { SemanticLocation } from '@/repository-api';
const CodePreview = lazy(() => import('../CodeEditor').then((module) => ({ default: module.CodePreview })));

function FloatingShell({
  open,
  onClose,
  title,
  subtitle,
  width = 560,
  children,
  footer,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  width?: number;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  if (!open) return null;

  return (
    <WorkspaceDialog
      onClose={onClose}
      aria-label={title}
      className="ide-dialog"
      style={{ width: `min(${width}px, calc(100vw - 32px))`, maxHeight: 'min(78vh, calc(100dvh - 32px))' }}
    >
      <header className="flex shrink-0 items-center justify-between gap-3 px-4 py-3">
        <div className="min-w-0">
          <h2 className="m-0 truncate text-[14px] font-medium">{title}</h2>
          {subtitle && <div className="truncate text-[11px] text-muted-foreground">{subtitle}</div>}
        </div>
        <Button variant="ghost" size="icon" className="size-7" onClick={onClose} aria-label="Close">
          <X size={14} />
        </Button>
      </header>
      <div className="min-h-0 flex-1 overflow-auto px-4 pb-3">{children}</div>
      {footer && <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 bg-[var(--surface-inset)] px-4 py-2.5">{footer}</footer>}
    </WorkspaceDialog>
  );
}

export function QuickDefinitionModal({
  open,
  onClose,
  symbol,
  location,
  content,
  dark,
  loading,
  onJump,
}: {
  open: boolean;
  onClose: () => void;
  symbol: string;
  location: SemanticLocation | null;
  content: string;
  dark: boolean;
  loading: boolean;
  onJump: (loc: SemanticLocation) => void;
}) {
  return (
    <FloatingShell
      open={open}
      onClose={onClose}
      title={`Quick Definition · ${symbol}`}
      subtitle={location ? `${location.path}:${location.line}` : undefined}
      width={680}
      footer={
        location && (
          <Button
            size="sm"
            className="rounded-full"
            onClick={() => {
              onClose();
              onJump(location);
            }}
          >
            <ArrowUpRight size={13} />
            Jump to Source (F4)
          </Button>
        )
      }
    >
      {loading ? (
        <div className="flex items-center justify-center py-10">
          <Loader variant="spinner" size={16} />
        </div>
      ) : location && content ? (
        <div className="h-[320px] overflow-hidden rounded-[var(--radius)] bg-[var(--surface-inset)]">
          <Suspense fallback={<div className="grid h-full place-items-center"><Loader size={16} /></div>}>
            <CodePreview filename={location.name} value={content} dark={dark} highlightLine={location.line} className="h-full" />
          </Suspense>
        </div>
      ) : (
        <p className="py-8 text-center text-[12px] text-[var(--muted-foreground)]">No definition found for “{symbol}”.</p>
      )}
    </FloatingShell>
  );
}

export function QuickDocModal({
  open,
  onClose,
  doc,
  loading,
  onJump,
}: {
  open: boolean;
  onClose: () => void;
  doc: QuickDocResult | null;
  loading: boolean;
  onJump: (loc: SemanticLocation) => void;
}) {
  return (
    <FloatingShell
      open={open}
      onClose={onClose}
      title={`Documentation · ${doc?.symbol ?? ''}`}
      subtitle={doc?.found && doc.path ? `${doc.path}:${doc.line}` : undefined}
      width={560}
      footer={
        doc?.found && doc.repoPath && doc.path && doc.line && (
          <Button
            size="sm"
            variant="ghost"
            className="rounded-full"
            onClick={() => {
              onClose();
              onJump({
                repoPath: doc.repoPath!,
                repoName: doc.repoName ?? '',
                path: doc.path!,
                name: doc.name ?? doc.path!,
                line: doc.line!,
                text: doc.signature ?? '',
                kind: 'definition',
              });
            }}
          >
            <ArrowUpRight size={13} />
            Open Declaration
          </Button>
        )
      }
    >
      {loading ? (
        <div className="flex items-center justify-center py-10">
          <Loader variant="spinner" size={16} />
        </div>
      ) : doc?.found ? (
        <div className="flex flex-col gap-3">
          {doc.signature && (
            <CodeBlock language="text" code={doc.signature} showLineNumbers={false} showStatus={false} maxHeight={100} />
          )}
          {doc.doc ? (
            <p className="whitespace-pre-wrap text-[12.5px] leading-relaxed text-[var(--foreground)]/90">{doc.doc}</p>
          ) : (
            <p className="text-[12px] text-[var(--muted-foreground)]">No doc comment found above declaration.</p>
          )}
        </div>
      ) : (
        <p className="py-8 text-center text-[12px] text-[var(--muted-foreground)]">Documentation unavailable.</p>
      )}
    </FloatingShell>
  );
}

export function ShowUsagesPopup({
  open,
  onClose,
  symbol,
  locations,
  loading,
  onJump,
}: {
  open: boolean;
  onClose: () => void;
  symbol: string;
  locations: SemanticLocation[];
  loading: boolean;
  onJump: (loc: SemanticLocation) => void;
}) {
  const [cursor, setCursor] = useState(0);
  useEffect(() => setCursor(0), [locations, open]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setCursor((c) => Math.min(locations.length - 1, c + 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setCursor((c) => Math.max(0, c - 1));
      } else if (e.key === 'Enter' && locations[cursor]) {
        e.preventDefault();
        onClose();
        onJump(locations[cursor]);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, locations, cursor, onClose, onJump]);

  return (
    <FloatingShell
      open={open}
      onClose={onClose}
      title={`Usages of “${symbol}”`}
      subtitle={`${locations.length} found`}
      width={620}
    >
      {loading ? (
        <div className="flex items-center justify-center py-8">
          <Loader variant="spinner" size={16} />
        </div>
      ) : locations.length === 0 ? (
        <p className="py-8 text-center text-[12px] text-[var(--muted-foreground)]">No usages found.</p>
      ) : (
        <div className="flex flex-col gap-0.5">
          {locations.map((loc, idx) => (
            <WorkspaceButton
              key={`${loc.repoPath}:${loc.path}:${loc.line}:${idx}`}
              type="button"
              onMouseEnter={() => setCursor(idx)}
              onClick={() => {
                onClose();
                onJump(loc);
              }}
              className={`${MENU_ITEM_CLASS} h-auto w-full items-baseline justify-between gap-3 rounded-xl px-2.5 py-2 text-left`}
            >
              {cursor === idx && <MenuItemHighlight layoutId="show-usages-hl" reduce={false} />}
              <div className="min-w-0 flex-1">
                <div className="truncate font-mono text-[11.5px] text-foreground">{loc.text}</div>
                <div className="truncate text-[10.5px] text-muted-foreground">
                  {loc.path}:{loc.line} · {loc.kind}
                </div>
              </div>
              <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground">:{loc.line}</span>
            </WorkspaceButton>
          ))}
        </div>
      )}
    </FloatingShell>
  );
}

export function ContextActionsModal({
  open,
  onClose,
  title = 'Context Actions',
  actions,
  onSelect,
}: {
  open: boolean;
  onClose: () => void;
  title?: string;
  actions: ContextAction[];
  onSelect: (action: ContextAction) => void;
}) {
  const [filter, setFilter] = useState('');
  const [cursor, setCursor] = useState(0);
  const filtered = actions.filter(
    (a) => !filter.trim() || a.label.toLowerCase().includes(filter.toLowerCase()) || a.group.toLowerCase().includes(filter.toLowerCase()),
  );
  useEffect(() => {
    setFilter('');
    setCursor(0);
  }, [open]);

  return (
    <FloatingShell open={open} onClose={onClose} title={title} width={440}>
      <div className="mb-2">
        <Input
          placeholder="Filter actions…"
          value={filter}
          onChange={(v) => {
            setFilter(v);
            setCursor(0);
          }}
          autoFocus
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setCursor((c) => Math.min(filtered.length - 1, c + 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setCursor((c) => Math.max(0, c - 1));
            } else if (e.key === 'Enter' && filtered[cursor]) {
              e.preventDefault();
              onClose();
              onSelect(filtered[cursor]);
            }
          }}
        />
      </div>
      <div className="flex flex-col gap-0.5">
        {filtered.map((action, idx) => (
          <WorkspaceButton
            key={action.id}
            type="button"
            onMouseEnter={() => setCursor(idx)}
            onClick={() => {
              onClose();
              onSelect(action);
            }}
            className={`${MENU_ITEM_CLASS} h-8 w-full justify-between gap-3 rounded-xl px-2.5 text-left text-[12px]`}
          >
            {cursor === idx && <MenuItemHighlight layoutId="ctx-actions-hl" reduce={false} />}
            <span className="flex items-center gap-2 truncate">
              {action.group === 'AI' ? (
                <Sparkles size={13} className="text-muted-foreground" />
              ) : (
                <FileCode2 size={13} className="text-muted-foreground" />
              )}
              {action.label}
            </span>
            <span className="shrink-0 text-[10.5px] text-muted-foreground">
              {action.hint ?? action.group}
            </span>
          </WorkspaceButton>
        ))}
        {filtered.length === 0 && (
          <p className="py-6 text-center text-[12px] text-[var(--muted-foreground)]">No matching actions.</p>
        )}
      </div>
    </FloatingShell>
  );
}

export function RecentLocationsModal({
  open,
  onClose,
  locations,
  onSelect,
}: {
  open: boolean;
  onClose: () => void;
  locations: NavHistoryEntry[];
  onSelect: (entry: NavHistoryEntry) => void;
}) {
  const [filter, setFilter] = useState('');
  const filtered = locations.filter(
    (l) => !filter.trim() || l.path.toLowerCase().includes(filter.toLowerCase()) || l.snippet.toLowerCase().includes(filter.toLowerCase()),
  );
  return (
    <FloatingShell open={open} onClose={onClose} title="Recent Locations" subtitle="⌘⇧E" width={580}>
      <div className="mb-2">
        <Input placeholder="Filter locations…" value={filter} onChange={setFilter} autoFocus />
      </div>
      <div className="flex flex-col gap-1">
        {filtered.map((loc, idx) => (
          <Card key={`${loc.repoPath}:${loc.path}:${loc.line}:${idx}`} variant="muted" size="compact" interactive className="border-0 p-0">
            <WorkspaceButton
              type="button"
              onClick={() => {
                onClose();
                onSelect(loc);
              }}
              className="flex w-full flex-col gap-0.5 px-3 py-2 text-left"
            >
              <div className="flex items-center justify-between gap-2 text-[11.5px] font-medium">
                <span className="truncate">{loc.path}:{loc.line}</span>
                <span className="shrink-0 text-[10.5px] font-normal text-muted-foreground">{loc.repoName}</span>
              </div>
              {loc.snippet && (
                <code className="truncate font-mono text-[11px] text-muted-foreground">{loc.snippet}</code>
              )}
            </WorkspaceButton>
          </Card>
        ))}
        {filtered.length === 0 && (
          <p className="py-8 text-center text-[12px] text-[var(--muted-foreground)]">No recent locations yet.</p>
        )}
      </div>
    </FloatingShell>
  );
}

export function AgentNoteModal({
  open,
  onClose,
  file,
  line,
  endLine,
  snippet,
  onSave,
}: {
  open: boolean;
  onClose: () => void;
  file: string;
  line: number;
  endLine: number;
  snippet: string;
  onSave: (note: string, attachNow: boolean) => void;
}) {
  const [note, setNote] = useState('');
  useEffect(() => {
    if (open) setNote('');
  }, [open]);

  return (
    <FloatingShell
      open={open}
      onClose={onClose}
      title="Add Note for Agent"
      subtitle={`${file}:${line}${endLine !== line ? `-${endLine}` : ''}`}
      width={500}
      footer={
        <>
          <Button
            variant="ghost"
            size="sm"
            className="rounded-full"
            disabled={!note.trim()}
            onClick={() => {
              onSave(note.trim(), false);
              onClose();
            }}
          >
            Save Note
          </Button>
          <Button
            size="sm"
            className="rounded-full"
            disabled={!note.trim()}
            onClick={() => {
              onSave(note.trim(), true);
              onClose();
            }}
          >
            <MessageSquarePlus size={13} />
            Save & Attach to Session
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-2.5">
        {snippet && (
          <CodeBlock language="text" code={snippet} showLineNumbers={false} showStatus={false} maxHeight={112} />
        )}
        <WorkspaceTextarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Leave instructions or feedback anchored to this code…"
          autoFocus
          rows={4}
          className="w-full resize-none rounded-[var(--radius)] bg-[var(--surface-inset)] p-3 text-[12.5px] outline-none placeholder:text-[var(--muted-foreground)]"
        />
      </div>
    </FloatingShell>
  );
}

export function RefactorModal({
  open,
  onClose,
  mode,
  symbol,
  preview,
  loading,
  onPreview,
  onApply,
}: {
  open: boolean;
  onClose: () => void;
  mode: 'rename' | 'safe-delete' | 'extract-method' | 'extract-variable' | 'inline' | 'change-signature' | 'move';
  symbol: string;
  preview: RefactorPreviewResult | null;
  loading: boolean;
  onPreview: (value: string) => void;
  onApply: (value: string, selected: { path: string; line: number }[]) => void;
}) {
  const [value, setValue] = useState(symbol);
  const [excluded, setExcluded] = useState<Set<string>>(new Set());

  useEffect(() => {
    setValue(mode === 'rename' ? symbol : mode === 'extract-method' ? 'extractedHelper' : mode === 'extract-variable' ? 'extractedValue' : symbol);
    setExcluded(new Set());
  }, [open, mode, symbol]);

  const titleMap: Record<typeof mode, string> = {
    rename: `Rename “${symbol}”`,
    'safe-delete': `Safe Delete “${symbol}”`,
    'extract-method': 'Extract Method',
    'extract-variable': 'Extract Variable',
    inline: `Inline “${symbol}”`,
    'change-signature': `Change Signature · ${symbol}`,
    move: `Move “${symbol}”`,
  };

  const selectedLocations = (preview?.changes ?? [])
    .filter((c) => !excluded.has(`${c.path}:${c.line}`))
    .map((c) => ({ path: c.path, line: c.line }));

  return (
    <FloatingShell
      open={open}
      onClose={onClose}
      title={titleMap[mode]}
      subtitle={preview ? `${selectedLocations.length} of ${preview.total} occurrences selected` : undefined}
      width={620}
      footer={
        <>
          {(mode === 'rename' || mode === 'safe-delete') && (
            <Button variant="ghost" size="sm" className="rounded-full" onClick={() => onPreview(value)}>
              Preview
            </Button>
          )}
          <Button
            size="sm"
            className="rounded-full"
            disabled={loading || (mode !== 'safe-delete' && !value.trim())}
            onClick={() => {
              onApply(value.trim(), selectedLocations);
              onClose();
            }}
          >
            {mode === 'safe-delete' ? (
              <>
                <Trash2 size={13} /> Confirm Delete
              </>
            ) : (
              'Apply Refactor'
            )}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {mode !== 'safe-delete' && (
          <Input
            placeholder={
              mode === 'move'
                ? 'Target file path (e.g. src/lib/helper.ts)'
                : mode === 'change-signature'
                  ? 'New parameter list (e.g. id: string, opts?: Options)'
                  : 'New identifier name'
            }
            value={value}
            onChange={setValue}
            autoFocus
            onKeyDown={(e) => {
              if (e.key === 'Enter' && mode === 'rename') onPreview(value);
            }}
          />
        )}
        {loading && (
          <div className="flex items-center justify-center py-6">
            <Loader variant="spinner" size={16} />
          </div>
        )}
        {preview && !loading && (
          <div className="flex max-h-[300px] flex-col gap-1 overflow-auto">
            {preview.changes.map((c, idx) => {
              const key = `${c.path}:${c.line}`;
              const checked = !excluded.has(key);
              return (
                <div
                  key={`${key}:${idx}`}
                  className="flex items-start gap-2.5 rounded-[var(--radius)] bg-[var(--surface-inset)] px-2.5 py-2 text-[11px]"
                >
                  <Checkbox
                    checked={checked}
                    aria-label={`Include ${c.path}:${c.line}`}
                    onCheckedChange={() =>
                      setExcluded((prev) => {
                        const next = new Set(prev);
                        if (next.has(key)) next.delete(key);
                        else next.add(key);
                        return next;
                      })
                    }
                    className="mt-0.5"
                  />
                  <div className="min-w-0 flex-1 font-mono">
                    <div className="text-[10.5px] text-[var(--muted-foreground)]">
                      {c.path}:{c.line}
                    </div>
                    <div className="truncate opacity-65 line-through">{c.before}</div>
                    {mode === 'rename' && <div className="truncate text-[var(--foreground)]">{c.after}</div>}
                  </div>
                </div>
              );
            })}
            {preview.changes.length === 0 && (
              <p className="py-6 text-center text-[12px] text-[var(--muted-foreground)]">
                {mode === 'safe-delete' ? 'No remaining references — safe to delete.' : 'No occurrences found.'}
              </p>
            )}
          </div>
        )}
      </div>
    </FloatingShell>
  );
}

export function StructuralSearchModal({
  open,
  onClose,
  hits,
  loading,
  onSearch,
  onJump,
}: {
  open: boolean;
  onClose: () => void;
  hits: StructuralHit[];
  loading: boolean;
  onSearch: (pattern: string) => void;
  onJump: (hit: StructuralHit) => void;
}) {
  const [pattern, setPattern] = useState('useEffect($FN, $DEPS)');
  return (
    <FloatingShell
      open={open}
      onClose={onClose}
      title="Structural Search"
      subtitle="Use $VAR metavariables to match syntax patterns"
      width={620}
    >
      <div className="mb-3 flex items-center gap-2">
        <div className="flex-1">
          <Input
            placeholder="e.g. async function $NAME($ARGS) or console.log($MSG)"
            value={pattern}
            onChange={setPattern}
            autoFocus
            onKeyDown={(e) => {
              if (e.key === 'Enter') onSearch(pattern);
            }}
          />
        </div>
        <Button size="sm" className="rounded-full" onClick={() => onSearch(pattern)}>
          <Search size={13} />
          Search
        </Button>
      </div>
      {loading ? (
        <div className="flex items-center justify-center py-8">
          <Loader variant="spinner" size={16} />
        </div>
      ) : (
        <div className="flex max-h-[300px] flex-col gap-0.5 overflow-auto">
          {hits.map((h, i) => (
            <WorkspaceButton
              key={`${h.path}:${h.line}:${i}`}
              type="button"
              onClick={() => {
                onClose();
                onJump(h);
              }}
              className="flex flex-col gap-0.5 rounded-[var(--radius)] px-2.5 py-2 text-left hover:bg-[var(--surface-hover)]"
            >
              <code className="truncate font-mono text-[11.5px]">{h.text}</code>
              <span className="text-[10.5px] text-[var(--muted-foreground)]">
                {h.path}:{h.line}
              </span>
            </WorkspaceButton>
          ))}
        </div>
      )}
    </FloatingShell>
  );
}

export function InjectionEditorModal({
  open,
  onClose,
  injection,
  onApply,
}: {
  open: boolean;
  onClose: () => void;
  injection: LanguageInjection | null;
  onApply: (nextContent: string) => void;
}) {
  const [draft, setDraft] = useState('');
  useEffect(() => {
    setDraft(injection?.content ?? '');
  }, [injection]);
  return (
    <FloatingShell
      open={open}
      onClose={onClose}
      title={`Edit Injected ${injection?.lang.toUpperCase() ?? 'Fragment'}`}
      width={560}
      footer={
        <Button
          size="sm"
          className="rounded-full"
          onClick={() => {
            onApply(draft);
            onClose();
          }}
        >
          Apply Fragment
        </Button>
      }
    >
      <WorkspaceTextarea
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        rows={8}
        autoFocus
        className="w-full rounded-[var(--radius)] bg-[var(--surface-inset)] p-3 font-mono text-[12px] outline-none"
      />
    </FloatingShell>
  );
}

export function BreakpointModal({
  open,
  onClose,
  breakpoint,
  onSave,
}: {
  open: boolean;
  onClose: () => void;
  breakpoint: Breakpoint | null;
  onSave: (patch: { condition?: string; logMessage?: string; enabled: boolean }) => void;
}) {
  const [condition, setCondition] = useState('');
  const [logMessage, setLogMessage] = useState('');
  const [enabled, setEnabled] = useState(true);
  useEffect(() => {
    setCondition(breakpoint?.condition ?? '');
    setLogMessage(breakpoint?.logMessage ?? '');
    setEnabled(breakpoint?.enabled ?? true);
  }, [breakpoint, open]);

  return (
    <FloatingShell
      open={open}
      onClose={onClose}
      title={`Breakpoint · Line ${breakpoint?.line ?? ''}`}
      subtitle={breakpoint?.path}
      width={440}
      footer={
        <Button
          size="sm"
          className="rounded-full"
          onClick={() => {
            onSave({
              condition: condition.trim() || undefined,
              logMessage: logMessage.trim() || undefined,
              enabled,
            });
            onClose();
          }}
        >
          <CircleDot size={13} />
          Save Breakpoint
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <Checkbox checked={enabled} onCheckedChange={setEnabled} label="Enabled" className="gap-2" />
        <div className="flex flex-col gap-1">
          <span className="text-[11px] text-[var(--muted-foreground)]">Condition (break only when true)</span>
          <Input value={condition} onChange={setCondition} placeholder="e.g. count > 10" />
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-[11px] text-[var(--muted-foreground)]">Logpoint message (log instead of pausing)</span>
          <Input value={logMessage} onChange={setLogMessage} placeholder="e.g. Value reached: {count}" />
        </div>
      </div>
    </FloatingShell>
  );
}
