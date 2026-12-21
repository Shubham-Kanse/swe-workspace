import { WorkspaceButton } from '@/components/ui/workspace-button';
import {
  animate,
  AnimatePresence,
  motion,
  useMotionValue,
  useReducedMotion,
  useTransform,
} from 'motion/react';
import {
  AlertTriangle,
  Check,
  GitCommitHorizontal,
  History,
  MessageSquarePlus,
  Play,
  RotateCcw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useId, useLayoutEffect, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/motion/button';
import { Card } from '@/components/motion/card';
import { ToolResult, ToolResultOutput } from '@/components/agents/tool-result';
import { WorkspaceInput as Input } from '@/components/ui/workspace-input';
import { Loader } from '@/components/motion/loader';
import { Tabs, TabsList, TabsTrigger } from '@/components/motion/tabs';
import { MENU_ITEM_CLASS, MenuItemHighlight } from '@/components/motion/menu/menu-item-highlight';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/motion/select';
import { EASE_OUT } from '@/lib/ease';
import type { FileSymbol, LocalDiagnostic } from '@/lib/code-semantics';
import type {
  DataFlowDepsResult,
  FileCommit,
  HierarchyResult,
  ProjectDependency,
  ProjectProblem,
  ProjectTask,
  RunResult,
} from '@/lib/ide-api';
import {
  addWatch,
  removeAgentNote,
  removeAiDiffProposal,
  removeWatch,
  toggleBreakpoint,
  updateBreakpoint,
  useIdeStore,
  type AgentCodeNote,
  type LocalSnapshot,
} from '@/lib/ide-store';
import type { SemanticLocation, SymbolInspectResult } from '@/repository-api';
import { cn } from '@/lib/utils';
import { DiffViewer } from './diff-viewer';

export type IdeDrawerTab =
  | 'usages'
  | 'hierarchy'
  | 'problems'
  | 'structure'
  | 'run'
  | 'debug'
  | 'notes'
  | 'history'
  | 'deps'
  | 'ai-diff';

// Exact @beui/select upward unfolding curve & geometry
const UNFOLD_SPRING = {
  type: 'spring',
  visualDuration: 0.22,
  bounce: 0.12,
} as const;
const UNFOLD_EXIT = { duration: 0.15, ease: EASE_OUT } as const;
const PANEL_RADIUS = 16;
const LIP = 8;

function HighlightableList({
  id,
  children,
}: {
  id: string;
  children: (activeId: string | null, setActiveId: (val: string | null) => void, reduce: boolean) => React.ReactNode;
}) {
  const reduce = useReducedMotion() ?? false;
  const [activeId, setActiveId] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-0.5" onPointerLeave={() => setActiveId(null)}>
      {children(activeId, setActiveId, reduce)}
      <span className="hidden" data-list={id} />
    </div>
  );
}

export function IdeDrawer({
  open,
  tab,
  onTabChange,
  onClose,
  repoPath,
  file,
  dark = true,
  loading,
  usages,
  hierarchy,
  localDiagnostics,
  projectProblems,
  outline,
  tasks,
  dependencies,
  runResult,
  evalResult,
  historyCommits,
  localSnapshots,
  depsData,
  blameEnabled,
  onNavigate,
  onRunCommand,
  onInspectProject,
  onEvalExpression,
  onExplainError,
  onAttachNote,
  onRestoreSnapshot,
  onAcceptAiDiff,
  onToggleBlame,
  onCommitDiff,
  onSendDebugToAgent,
}: {
  open: boolean;
  tab: IdeDrawerTab;
  onTabChange: (tab: IdeDrawerTab) => void;
  onClose: () => void;
  repoPath: string;
  file: string;
  dark?: boolean;
  loading?: boolean;
  usages: SymbolInspectResult | null;
  hierarchy: HierarchyResult | null;
  localDiagnostics: LocalDiagnostic[];
  projectProblems: ProjectProblem[];
  outline: FileSymbol[];
  tasks: ProjectTask[];
  dependencies: ProjectDependency[];
  runResult: RunResult | null;
  evalResult: { ok: boolean; result: string } | null;
  historyCommits: FileCommit[];
  localSnapshots: LocalSnapshot[];
  depsData: DataFlowDepsResult | null;
  blameEnabled: boolean;
  onNavigate: (loc: { repoPath?: string; path: string; line: number }) => void;
  onRunCommand: (command: string) => void;
  onInspectProject: () => void;
  onEvalExpression: (expr: string, runtime: 'node' | 'python') => void;
  onExplainError: (output: string) => void;
  onAttachNote: (note: AgentCodeNote) => void;
  onRestoreSnapshot: (snap: LocalSnapshot) => void;
  onAcceptAiDiff: (path: string, content: string, id: string) => void;
  onToggleBlame: () => void;
  onCommitDiff: (hash: string) => void;
  onSendDebugToAgent: (context: string) => void;
}) {
  const reduce = useReducedMotion() ?? false;
  const uid = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(260);
  const progress = useMotionValue(open ? 1 : 0);

  const store = useIdeStore();
  const [customCmd, setCustomCmd] = useState('');
  const [evalExpr, setEvalExpr] = useState('');
  const [evalRuntime, setEvalRuntime] = useState<'node' | 'python'>('node');
  const [watchInput, setWatchInput] = useState('');

  useEffect(() => {
    const anim = animate(
      progress,
      open ? 1 : 0,
      reduce ? { duration: 0.12 } : open ? UNFOLD_SPRING : UNFOLD_EXIT,
    );
    return () => anim.stop();
  }, [open, progress, reduce]);

  useLayoutEffect(() => {
    const node = panelRef.current;
    if (!node || !open) return;
    const measure = () => setHeight(node.offsetHeight || 260);
    measure();
    const obs = new ResizeObserver(measure);
    obs.observe(node);
    return () => obs.disconnect();
  }, [open]);

  const y = useTransform(progress, (p) => (reduce ? 0 : (1 - p) * 10));
  const opacity = useTransform(progress, reduce ? [0, 1] : [0, 0.15], [0, 1]);
  const clipPath = useTransform(progress, (p) => {
    if (reduce || height <= 0) return 'none';
    const reveal = Math.min(1, Math.max(0, p));
    if (reveal >= 1) return 'none';
    const hidden = Math.max(0, (height - LIP) * (1 - reveal));
    return `inset(${hidden}px 0 0 0 round ${PANEL_RADIUS}px)`;
  });

  const repoNotes = store.notes.filter((n) => n.repoPath === repoPath);
  const repoBps = store.breakpoints.filter((b) => b.repoPath === repoPath);
  const repoAiDiffs = store.aiDiffs.filter((d) => d.repoPath === repoPath);

  const tabs: { id: IdeDrawerTab; label: string; count?: number }[] = [
    { id: 'usages', label: 'Usages', count: usages ? usages.definitions.length + usages.usages.length : undefined },
    { id: 'hierarchy', label: 'Hierarchy', count: hierarchy ? hierarchy.items.length + hierarchy.secondary.length : undefined },
    { id: 'problems', label: 'Problems', count: localDiagnostics.length + projectProblems.length },
    { id: 'structure', label: 'Structure', count: outline.length },
    { id: 'run', label: 'Run / Tests' },
    { id: 'debug', label: 'Debug', count: repoBps.length || undefined },
    { id: 'notes', label: 'Notes', count: repoNotes.length || undefined },
    { id: 'history', label: 'History' },
    { id: 'deps', label: 'Flow / Deps' },
    { id: 'ai-diff', label: 'AI Diff', count: repoAiDiffs.length || undefined },
  ];

  const failedTests = runResult?.tests.filter((t) => t.status === 'failed') ?? [];

  const renderLocList = (
    listKey: string,
    items: (SemanticLocation | { path: string; line: number; text: string; kind?: string; relation?: string; repoPath?: string })[],
  ) => (
    <HighlightableList id={listKey}>
      {(activeId, setActiveId, isReduce) =>
        items.map((loc, idx) => {
          const rowId = `${listKey}:${loc.path}:${loc.line}:${idx}`;
          const active = activeId === rowId;
          return (
            <WorkspaceButton
              key={rowId}
              type="button"
              onPointerEnter={() => setActiveId(rowId)}
              onClick={() => onNavigate({ repoPath: loc.repoPath, path: loc.path, line: loc.line })}
              className={cn(
                MENU_ITEM_CLASS,
                'h-auto w-full items-baseline justify-between gap-3 rounded-xl px-2.5 py-2 text-left',
              )}
            >
              {active && (
                <MenuItemHighlight layoutId={`${uid}-${listKey}-hl`} reduce={isReduce} />
              )}
              <div className="min-w-0 flex-1">
                <div className="truncate font-mono text-[11.5px] text-foreground">{loc.text}</div>
                <div className="truncate text-[10.5px] text-muted-foreground">
                  {loc.path}:{loc.line}
                  {'relation' in loc && loc.relation ? ` · ${loc.relation}` : 'kind' in loc && loc.kind ? ` · ${loc.kind}` : ''}
                </div>
              </div>
              <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground">:{loc.line}</span>
            </WorkspaceButton>
          );
        })
      }
    </HighlightableList>
  );

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          ref={panelRef}
          style={{ y, opacity, clipPath }}
          className="absolute inset-x-2.5 bottom-2.5 z-30 flex h-[272px] max-h-[45vh] flex-col overflow-hidden rounded-2xl border-0 bg-popover text-popover-foreground shadow-[var(--shadow-float)] ring-1 ring-border/50"
        >
          {/* Floating @beui Tab Header */}
          <div className="flex items-center justify-between gap-2 px-3 pt-2.5 pb-1.5">
            <Tabs<IdeDrawerTab> value={tab} onValueChange={onTabChange} className="min-w-0 flex-1">
              <TabsList aria-label="IDE tool panels" className="gap-0.5 bg-transparent p-0">
                {tabs.map((item) => (
                  <TabsTrigger key={item.id} value={item.id} className="px-2.5 py-1 text-[11.5px]">
                    {item.label}
                    {typeof item.count === 'number' && item.count > 0 && (
                      <span className="ml-1 opacity-65">{item.count}</span>
                    )}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
            <Button
              variant="ghost"
              size="icon"
              className="size-7 shrink-0 rounded-full text-muted-foreground hover:text-foreground"
              onClick={onClose}
              aria-label="Close panel"
            >
              <X size={13} />
            </Button>
          </div>

          <div className="min-h-0 flex-1 overflow-auto px-2 pb-2.5 text-[12px]">
            {loading && (
              <div className="flex items-center justify-center py-8">
                <Loader variant="spinner" size={16} />
              </div>
            )}

            {!loading && tab === 'usages' && (
              usages ? (
                <div className="flex flex-col gap-2 px-1">
                  {usages.definitions.length > 0 && (
                    <>
                      <div className="px-2.5 pt-1 text-[10.5px] font-medium text-muted-foreground">
                        Definitions ({usages.definitions.length})
                      </div>
                      {renderLocList('defs', usages.definitions)}
                    </>
                  )}
                  {usages.parents.length > 0 && (
                    <>
                      <div className="px-2.5 pt-1 text-[10.5px] font-medium text-muted-foreground">
                        Parents ({usages.parents.length})
                      </div>
                      {renderLocList('parents', usages.parents)}
                    </>
                  )}
                  {usages.usages.length > 0 && (
                    <>
                      <div className="px-2.5 pt-1 text-[10.5px] font-medium text-muted-foreground">
                        Usages ({usages.totalUsages})
                      </div>
                      {renderLocList('usages', usages.usages)}
                    </>
                  )}
                </div>
              ) : (
                <p className="py-8 text-center text-muted-foreground">Place cursor on a symbol and press ⌥F7.</p>
              )
            )}

            {!loading && tab === 'hierarchy' && (
              hierarchy ? (
                <div className="flex flex-col gap-2 px-1">
                  <div className="px-2.5 pt-1 text-[10.5px] font-medium text-muted-foreground">
                    {hierarchy.mode.toUpperCase()} · {hierarchy.symbol}
                  </div>
                  {hierarchy.items.length > 0 && renderLocList('hier-main', hierarchy.items)}
                  {hierarchy.secondary.length > 0 && (
                    <>
                      <div className="px-2.5 pt-1 text-[10.5px] font-medium text-muted-foreground">
                        {hierarchy.mode === 'call' ? 'Callees' : hierarchy.mode === 'type' ? 'Subtypes' : 'Overrides / Related'}
                      </div>
                      {renderLocList('hier-sec', hierarchy.secondary)}
                    </>
                  )}
                  {hierarchy.items.length === 0 && hierarchy.secondary.length === 0 && (
                    <p className="py-8 text-center text-muted-foreground">No hierarchy entries found.</p>
                  )}
                </div>
              ) : (
                <p className="py-8 text-center text-muted-foreground">Use ⌃⌥H (Calls), ⌃H (Types), or ⌘⇧H (Methods).</p>
              )
            )}

            {!loading && tab === 'problems' && (
              <div className="flex flex-col gap-1.5 px-1">
                <div className="flex items-center justify-between px-2 pb-0.5">
                  <span className="text-[10.5px] text-muted-foreground">
                    {localDiagnostics.length} in file · {projectProblems.length} project
                  </span>
                  <Button variant="ghost" size="sm" className="h-6 rounded-full px-2.5 text-[11px]" onClick={onInspectProject}>
                    Inspect Project
                  </Button>
                </div>
                <HighlightableList id="problems">
                  {(activeId, setActiveId, isReduce) => (
                    <>
                      {localDiagnostics.map((d, i) => {
                        const rowId = `local-${i}`;
                        return (
                          <WorkspaceButton
                            key={rowId}
                            type="button"
                            onPointerEnter={() => setActiveId(rowId)}
                            onClick={() => onNavigate({ path: file, line: d.line })}
                            className={cn(MENU_ITEM_CLASS, 'h-auto w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left')}
                          >
                            {activeId === rowId && <MenuItemHighlight layoutId={`${uid}-prob-hl`} reduce={isReduce} />}
                            <span className="flex min-w-0 items-center gap-2">
                              <AlertTriangle size={12} className={d.severity === 'error' ? 'text-rose-400' : d.severity === 'warning' ? 'text-amber-400' : 'text-muted-foreground'} />
                              <span className="truncate">{d.message}</span>
                            </span>
                            <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground">{file}:{d.line}</span>
                          </WorkspaceButton>
                        );
                      })}
                      {projectProblems.map((p, i) => {
                        const rowId = `proj-${i}`;
                        return (
                          <WorkspaceButton
                            key={rowId}
                            type="button"
                            onPointerEnter={() => setActiveId(rowId)}
                            onClick={() => onNavigate({ path: p.path, line: p.line })}
                            className={cn(MENU_ITEM_CLASS, 'h-auto w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left')}
                          >
                            {activeId === rowId && <MenuItemHighlight layoutId={`${uid}-prob-hl`} reduce={isReduce} />}
                            <span className="flex min-w-0 items-center gap-2">
                              <AlertTriangle size={12} className={p.severity === 'error' ? 'text-rose-400' : p.severity === 'warning' ? 'text-amber-400' : 'text-muted-foreground'} />
                              <span className="truncate">{p.message}</span>
                            </span>
                            <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground">{p.path}:{p.line}</span>
                          </WorkspaceButton>
                        );
                      })}
                    </>
                  )}
                </HighlightableList>
                {localDiagnostics.length === 0 && projectProblems.length === 0 && (
                  <p className="py-6 text-center text-muted-foreground">No problems detected.</p>
                )}
              </div>
            )}

            {!loading && tab === 'structure' && (
              <div className="px-1">
                <HighlightableList id="structure">
                  {(activeId, setActiveId, isReduce) =>
                    outline.map((sym) => (
                      <WorkspaceButton
                        key={sym.id}
                        type="button"
                        onPointerEnter={() => setActiveId(sym.id)}
                        onClick={() => onNavigate({ path: file, line: sym.line })}
                        className={cn(MENU_ITEM_CLASS, 'h-8 w-full justify-between gap-2 rounded-xl pr-2.5 text-left')}
                        style={{ paddingLeft: 10 + sym.depth * 14 }}
                      >
                        {activeId === sym.id && <MenuItemHighlight layoutId={`${uid}-struct-hl`} reduce={isReduce} />}
                        <span className="truncate font-mono text-[11.5px]">{sym.name}</span>
                        <span className="shrink-0 text-[10.5px] text-muted-foreground">
                          {sym.kind} · :{sym.line}
                        </span>
                      </WorkspaceButton>
                    ))
                  }
                </HighlightableList>
                {outline.length === 0 && <p className="py-8 text-center text-muted-foreground">No symbols found in this file.</p>}
              </div>
            )}

            {!loading && tab === 'run' && (
              <div className="flex flex-col gap-2.5 px-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {tasks.map((task) => (
                    <Button key={task.id} variant="ghost" size="sm" className="h-7 rounded-full bg-foreground/[0.06] px-2.5 text-[11px]" onClick={() => onRunCommand(task.command)}>
                      <Play size={10} /> {task.label}
                    </Button>
                  ))}
                  {failedTests.length > 0 && runResult && (
                    <Button variant="ghost" size="sm" className="h-7 rounded-full bg-rose-500/12 px-2.5 text-[11px]" onClick={() => onRunCommand(runResult.command)}>
                      <RotateCcw size={10} /> Rerun failed ({failedTests.length})
                    </Button>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <div className="flex-1">
                    <Input
                      placeholder="Run command (e.g. npm test, pytest, go test ./...)"
                      value={customCmd}
                      onChange={setCustomCmd}
                      className="gap-0"
                      classNames={{
                        field: 'h-8 min-h-0 rounded-full border-0 bg-foreground/[0.06] px-3 shadow-none',
                        input: 'border-0 bg-transparent px-0 text-[12px] outline-none',
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && customCmd.trim()) onRunCommand(customCmd.trim());
                      }}
                    />
                  </div>
                  <Button size="sm" className="h-8 rounded-full px-3 text-[11.5px]" onClick={() => customCmd.trim() && onRunCommand(customCmd.trim())}>
                    Run
                  </Button>
                </div>
                {runResult && (
                  <Card variant="muted" size="compact" className="flex flex-col gap-2 border-0 p-3">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-mono">
                        {runResult.command} · {runResult.exitCode === 0 ? 'passed' : `exit ${runResult.exitCode}`} · {runResult.durationMs}ms
                      </span>
                      {runResult.exitCode !== 0 && (
                        <Button variant="ghost" size="sm" className="h-6 rounded-full px-2 text-[11px]" onClick={() => onExplainError(runResult.output)}>
                          <Sparkles size={11} /> Explain Error
                        </Button>
                      )}
                    </div>
                    {runResult.tests.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {runResult.tests.map((t, i) => (
                          <span key={i} className={`rounded-full px-2 py-0.5 text-[10.5px] ${t.status === 'passed' ? 'bg-emerald-500/12' : t.status === 'failed' ? 'bg-rose-500/12' : 'bg-foreground/[0.06]'}`}>
                            {t.status}: {t.name}
                          </span>
                        ))}
                      </div>
                    )}
                    {runResult.stackFrames.length > 0 && (
                      <div className="flex flex-col gap-0.5">
                        {runResult.stackFrames.map((f, i) => (
                          <WorkspaceButton
                            key={i}
                            type="button"
                            onClick={() => onNavigate({ path: f.path, line: f.line })}
                            className="truncate rounded-lg px-2 py-1 text-left font-mono text-[11px] text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground"
                          >
                            {f.path}:{f.line} — {f.text}
                          </WorkspaceButton>
                        ))}
                      </div>
                    )}
                    <ToolResult
                      tool="shell"
                      title="Command output"
                      kind="terminal"
                      status={runResult.exitCode === 0 ? 'success' : 'error'}
                      defaultOpen
                      collapseOnComplete={false}
                      maxHeight={140}
                      copyText={runResult.output}
                    >
                      <ToolResultOutput language="text">{runResult.output || '(no output)'}</ToolResultOutput>
                    </ToolResult>
                  </Card>
                )}
              </div>
            )}

            {!loading && tab === 'debug' && (
              <div className="flex flex-col gap-2.5 px-2">
                <div className="flex items-center gap-2">
                  <div className="flex-1">
                    <Input
                      placeholder="Evaluate expression (⌥F8)…"
                      value={evalExpr}
                      onChange={setEvalExpr}
                      className="gap-0"
                      classNames={{
                        field: 'h-8 min-h-0 rounded-full border-0 bg-foreground/[0.06] px-3 shadow-none',
                        input: 'border-0 bg-transparent px-0 text-[12px] outline-none',
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && evalExpr.trim()) onEvalExpression(evalExpr.trim(), evalRuntime);
                      }}
                    />
                  </div>
                  <div className="w-[100px]">
                    <Select value={evalRuntime} onValueChange={(v) => setEvalRuntime(v as 'node' | 'python')}>
                      <SelectTrigger aria-label="Runtime" className="h-8 px-2.5 text-[11.5px]">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="node">Node</SelectItem>
                        <SelectItem value="python">Python</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <Button size="sm" className="h-8 rounded-full text-[11.5px]" onClick={() => evalExpr.trim() && onEvalExpression(evalExpr.trim(), evalRuntime)}>
                    Eval
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-8 rounded-full text-[11.5px]"
                    onClick={() => onSendDebugToAgent(`Breakpoints:\n${repoBps.map((b) => `- ${b.path}:${b.line}${b.condition ? ` (if ${b.condition})` : ''}`).join('\n') || 'none'}\nWatches: ${store.watches.join(', ') || 'none'}\nLast output:\n${runResult?.output?.slice(0, 1500) ?? 'none'}`)}
                  >
                    <Sparkles size={11} /> Ask AI
                  </Button>
                </div>
                {evalResult && (
                  <Card variant="muted" size="compact" className={cn('border-0 p-2.5 font-mono text-[11px]', !evalResult.ok && 'bg-rose-500/12')}>
                    {evalResult.result}
                  </Card>
                )}
                <div className="grid gap-3 md:grid-cols-2">
                  <Card variant="muted" size="compact" className="border-0 p-2.5">
                    <div className="mb-1.5 text-[10.5px] font-medium text-muted-foreground">Breakpoints ({repoBps.length})</div>
                    {repoBps.map((bp) => (
                      <div key={bp.id} className="flex items-center justify-between gap-2 rounded-lg px-2 py-1 hover:bg-foreground/[0.05]">
                        <WorkspaceButton type="button" onClick={() => onNavigate({ path: bp.path, line: bp.line })} className="truncate font-mono text-[11px]">
                          {bp.path}:{bp.line}
                          {bp.condition ? ` · if ${bp.condition}` : ''}
                          {bp.logMessage ? ` · log "${bp.logMessage}"` : ''}
                        </WorkspaceButton>
                        <div className="flex shrink-0 items-center gap-1">
                          <Button variant="ghost" size="sm" className="h-5 rounded-full px-1.5 text-[10px]" onClick={() => updateBreakpoint(bp.id, { enabled: !bp.enabled })}>
                            {bp.enabled ? 'on' : 'off'}
                          </Button>
                          <Button variant="ghost" size="icon" className="size-5 rounded-full" onClick={() => toggleBreakpoint(bp.repoPath, bp.path, bp.line)}>
                            <Trash2 size={11} />
                          </Button>
                        </div>
                      </div>
                    ))}
                  </Card>
                  <Card variant="muted" size="compact" className="border-0 p-2.5">
                    <div className="mb-1.5 text-[10.5px] font-medium text-muted-foreground">Watches ({store.watches.length})</div>
                    <div className="mb-1.5">
                      <Input
                        placeholder="Add watch…"
                        value={watchInput}
                        onChange={setWatchInput}
                        className="gap-0"
                        classNames={{
                          field: 'h-7 min-h-0 rounded-full border-0 bg-foreground/[0.06] px-2.5 shadow-none',
                          input: 'border-0 bg-transparent px-0 text-[11px] outline-none',
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && watchInput.trim()) {
                            addWatch(watchInput);
                            setWatchInput('');
                          }
                        }}
                      />
                    </div>
                    {store.watches.map((w) => (
                      <div key={w} className="flex items-center justify-between gap-2 rounded-lg px-2 py-1 font-mono text-[11px]">
                        <WorkspaceButton type="button" onClick={() => onEvalExpression(w, evalRuntime)}>{w}</WorkspaceButton>
                        <Button variant="ghost" size="icon" className="size-5 rounded-full" onClick={() => removeWatch(w)}>
                          <X size={11} />
                        </Button>
                      </div>
                    ))}
                  </Card>
                </div>
              </div>
            )}

            {!loading && tab === 'notes' && (
              <div className="flex flex-col gap-1.5 px-2">
                {repoNotes.map((n) => (
                  <Card key={n.id} variant="muted" size="compact" className="flex items-start justify-between gap-3 border-0 p-3">
                    <div className="min-w-0 flex-1">
                      <WorkspaceButton type="button" onClick={() => onNavigate({ path: n.path, line: n.line })} className="font-mono text-[11px] font-medium hover:underline">
                        {n.path}:{n.line}
                      </WorkspaceButton>
                      <p className="mt-0.5 text-[12px]">{n.note}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <Button variant="ghost" size="sm" className="h-7 rounded-full px-2.5 text-[11px]" onClick={() => onAttachNote(n)}>
                        <MessageSquarePlus size={11} /> Attach
                      </Button>
                      <Button variant="ghost" size="icon" className="size-7 rounded-full" onClick={() => removeAgentNote(n.id)}>
                        <Trash2 size={11} />
                      </Button>
                    </div>
                  </Card>
                ))}
                {repoNotes.length === 0 && <p className="py-8 text-center text-muted-foreground">Select code and press ⌥⇧K to add a note for an agent.</p>}
              </div>
            )}

            {!loading && tab === 'history' && (
              <div className="flex flex-col gap-1.5 px-1">
                <div className="flex items-center justify-between px-2">
                  <span className="text-[10.5px] text-muted-foreground">{file}</span>
                  <Button variant="ghost" size="sm" className="h-6 rounded-full px-2.5 text-[11px]" onClick={onToggleBlame}>
                    <History size={11} /> {blameEnabled ? 'Hide Blame' : 'Annotate Git Blame'}
                  </Button>
                </div>
                <HighlightableList id="history">
                  {(activeId, setActiveId, isReduce) =>
                    historyCommits.map((c) => (
                      <WorkspaceButton
                        key={c.hash}
                        type="button"
                        onPointerEnter={() => setActiveId(c.hash)}
                        onClick={() => onCommitDiff(c.hash)}
                        className={cn(MENU_ITEM_CLASS, 'h-8 w-full justify-between gap-2 rounded-xl px-2.5 text-left')}
                      >
                        {activeId === c.hash && <MenuItemHighlight layoutId={`${uid}-hist-hl`} reduce={isReduce} />}
                        <span className="flex min-w-0 items-center gap-2">
                          <GitCommitHorizontal size={12} className="text-muted-foreground" />
                          <span className="truncate">{c.subject}</span>
                        </span>
                        <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground">{c.shortHash} · {c.date}</span>
                      </WorkspaceButton>
                    ))
                  }
                </HighlightableList>
                {localSnapshots.length > 0 && (
                  <>
                    <div className="mt-2 px-2.5 text-[10.5px] font-medium text-muted-foreground">Local History</div>
                    {localSnapshots.map((s) => (
                      <div key={s.id} className="flex items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 hover:bg-foreground/[0.05]">
                        <span className="truncate text-[11.5px]">{s.label} · {new Date(s.timestamp).toLocaleTimeString()}</span>
                        <Button variant="ghost" size="sm" className="h-6 rounded-full px-2.5 text-[11px]" onClick={() => onRestoreSnapshot(s)}>
                          Restore
                        </Button>
                      </div>
                    ))}
                  </>
                )}
              </div>
            )}

            {!loading && tab === 'deps' && (
              <div className="grid gap-3 px-2 md:grid-cols-2">
                <Card variant="muted" size="compact" className="border-0 p-3">
                  <div className="mb-1.5 text-[10.5px] font-medium text-muted-foreground">
                    Imports ({depsData?.imports.length ?? 0}) & Dependents ({depsData?.dependents.length ?? 0})
                  </div>
                  {depsData?.imports.map((imp, i) => (
                    <div key={i} className="truncate py-0.5 font-mono text-[11px] text-muted-foreground">→ {imp.specifier}</div>
                  ))}
                  {depsData?.dependents.map((d, i) => (
                    <WorkspaceButton key={i} type="button" onClick={() => onNavigate({ path: d.path, line: d.line })} className="block truncate py-0.5 font-mono text-[11px] hover:underline">
                      ← {d.path}:{d.line}
                    </WorkspaceButton>
                  ))}
                  {dependencies.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1">
                      {dependencies.slice(0, 18).map((d, i) => (
                        <span key={i} className="rounded-full bg-background/55 px-2 py-0.5 font-mono text-[10px]">
                          {d.name}@{d.version}
                        </span>
                      ))}
                    </div>
                  )}
                </Card>
                <Card variant="muted" size="compact" className="border-0 p-3">
                  <div className="mb-1.5 text-[10.5px] font-medium text-muted-foreground">
                    Data Flow ({depsData?.symbol || '—'})
                  </div>
                  {depsData?.flow.map((f, i) => (
                    <WorkspaceButton key={i} type="button" onClick={() => onNavigate({ path: file, line: f.line })} className="flex w-full items-center gap-2 rounded-lg px-1.5 py-0.5 text-left font-mono text-[11px] hover:bg-foreground/[0.06]">
                      <span className="w-12 shrink-0 text-[10px] text-muted-foreground">{f.kind}</span>
                      <span className="truncate">{f.text}</span>
                      <span className="ml-auto shrink-0 text-[10px] text-muted-foreground">:{f.line}</span>
                    </WorkspaceButton>
                  ))}
                </Card>
              </div>
            )}

            {!loading && tab === 'ai-diff' && (
              <div className="flex flex-col gap-3 px-2">
                {repoAiDiffs.map((d) => (
                  <Card key={d.id} variant="muted" size="compact" className="flex flex-col gap-2 border-0 p-3">
                    <div className="flex items-center justify-between">
                      <span className="text-[12px] font-medium">
                        {d.title} · <span className="font-mono text-[11px] text-muted-foreground">{d.path}</span>
                      </span>
                      <div className="flex items-center gap-1">
                        <Button variant="ghost" size="sm" className="h-6 rounded-full px-2.5 text-[11px]" onClick={() => removeAiDiffProposal(d.id)}>
                          Discard
                        </Button>
                        <Button size="sm" className="h-6 rounded-full px-2.5 text-[11px]" onClick={() => onAcceptAiDiff(d.path, d.proposed, d.id)}>
                          <Check size={11} /> Accept
                        </Button>
                      </div>
                    </div>
                    <div className="h-44">
                      <DiffViewer repoPath={repoPath} path={d.path} original={d.original} modified={d.proposed} dark={dark} />
                    </div>
                  </Card>
                ))}
                {repoAiDiffs.length === 0 && <p className="py-8 text-center text-muted-foreground">No pending AI diffs to review.</p>}
              </div>
            )}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
