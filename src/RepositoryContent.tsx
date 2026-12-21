import { quoteShellArg } from './shell-args';
import { Loader } from '@/components/motion/loader';
import { lazy, Suspense, useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import {
  BookOpen,
  ChevronRight,
  FolderOpen,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  RefreshCw,
  Sparkles,
  Waypoints,
  X,
} from 'lucide-react';
import { Button, StatefulButton } from '@/components/motion/button';
import { WorkspaceInput as Input } from '@/components/ui/workspace-input';
import { Checkbox } from '@/components/motion/checkbox';
import { DiffViewer } from '@/components/diff-viewer';
import { AiSidePopover, type AiPopoverRequest } from '@/components/ai-side-popover';
import { EditorContextMenu, type ContextMenuItem } from '@/components/editor-context-menu';
import {
  AgentNoteModal,
  BreakpointModal,
  ContextActionsModal,
  InjectionEditorModal,
  QuickDefinitionModal,
  QuickDocModal,
  RecentLocationsModal,
  RefactorModal,
  ShowUsagesPopup,
  StructuralSearchModal,
} from '@/components/editor-overlays';
import { IdeDrawer, type IdeDrawerTab } from '@/components/ide-drawer';
import { describeFileType, FileTypeIcon, formatFileSize } from '@/components/file-type-icon';
import { WorkspaceButton } from '@/components/ui/workspace-button';
import { CodeViewTabs } from '@/components/ui/code-view-tabs';
import { useScrollMemory } from '@/lib/hooks/use-scroll-memory';
import type { ContextAction, LanguageInjection } from '@/lib/code-semantics';
import {
  applyRefactor,
  createTestFile,
  createWorktreeWithSetup,
  evalRuntimeExpression,
  fetchCodeVision,
  fetchCommitDiff,
  fetchCompareFiles,
  fetchDataFlowAndDeps,
  fetchFileDiff,
  fetchFileHistory,
  fetchGitBlame,
  fetchGitConflicts,
  fetchGitGutter,
  fetchHierarchy,
  fetchProjectTasks,
  fetchQuickDoc,
  gitCommitChanges,
  gitPushChanges,
  gitRollbackChanges,
  inspectProjectCode,
  previewRefactor,
  runProjectCommand,
  runStructuralSearch,
  type BlameLine,
  type CodeVisionCount,
  type DataFlowDepsResult,
  type FileCommit,
  type GitGutterChanges,
  type HierarchyResult,
  type ProjectDependency,
  type ProjectProblem,
  type ProjectTask,
  type QuickDocResult,
  type RefactorPreviewResult,
  type RunResult,
  type StructuralHit,
} from '@/lib/ide-api';
import {
  addAgentNote,
  recordNavLocation,
  removeAiDiffProposal,
  saveLocalSnapshot,
  toggleBreakpoint,
  updateBreakpoint,
  useIdeStore,
  type AgentCodeNote,
  type Breakpoint,
} from '@/lib/ide-store';
import type {
  CodeEditorHandle,
  CodeSemanticsSnapshot,
  EditorCommandPayload,
  EditorContextPayload,
} from './CodeEditor';
import { detectFileLanguage } from './file-language';
import {
  fetchRepositoryFile,
  inspectRepositorySymbol,
  rawRepositoryFileUrl,
  saveRepositoryFile,
  useRepository,
  type SemanticLocation,
  type SymbolInspectResult,
} from './repository-api';
import type { RepositoryTab } from './workspace';

const CodeEditor = lazy(() => import('./CodeEditor'));
const MarkdownView = lazy(() => import('./MarkdownView'));

interface FileResult {
  name: string;
  path: string;
  kind?: 'text' | 'image' | 'pdf' | 'audio' | 'video' | 'binary';
  content?: string;
  dataUrl?: string;
  size?: number;
  extension?: string;
  mime?: string;
}
interface ReadmeResult {
  found: boolean;
  name?: string;
  path?: string;
  content?: string;
}
interface Commit {
  hash: string;
  subject: string;
  author: string;
  date: string;
}
export interface Worktree {
  name: string;
  path: string;
  branch: string;
}
interface GitResult {
  available: boolean;
  message?: string;
  commits?: Commit[];
  worktrees?: Worktree[];
  status?: string;
  statusFiles?: { code: string; path: string }[];
  staged?: string;
  unstaged?: string;
}

export interface RepositoryContentHandle {
  openDrawer: (tab: IdeDrawerTab) => void;
  openRecentLocations: () => void;
  openStructuralSearch: () => void;
  openAddNote: () => void;
  runAction: (action: string) => void;
}

function Loading({ error }: { error?: string }) {
  return (
    <div className="view-empty" role={error ? 'alert' : 'status'}>
      {error ? (
        <p>{error}</p>
      ) : (
        <>
          <Loader variant="spinner" size={20} />
          <p>Loading</p>
        </>
      )}
    </div>
  );
}

function Refresh({ onClick }: { onClick: () => void }) {
  return (
    <WorkspaceButton className="btn-icon" title="Refresh" aria-label="Refresh" onClick={onClick}>
      <RefreshCw size={15} strokeWidth={1.75} />
    </WorkspaceButton>
  );
}

function FilePreview({
  controlRef,
  root,
  repoName,
  displayPath,
  file,
  dark,
  draft,
  focusLine,
  roots,
  onNavigate,
  onDraftChange,
  onDraftClear,
  onAskAgent,
  onAttachNote,
}: {
  controlRef?: Ref<RepositoryContentHandle>;
  root: string;
  repoName: string;
  displayPath: string;
  file: string;
  dark: boolean;
  draft?: string;
  focusLine?: { line: number; nonce: number } | null;
  roots?: { path: string; name: string }[];
  onNavigate?: (loc: SemanticLocation) => void;
  onDraftChange: (value: string) => void;
  onDraftClear: () => void;
  onAskAgent?: (title: string, prompt: string) => void;
  onAttachNote?: (note: AgentCodeNote) => void;
}) {
  const { data, error, refresh } = useRepository<FileResult>(root, 'file', file);
  const store = useIdeStore();
  const editorRef = useRef<CodeEditorHandle>(null);

  const [preview, setPreview] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveState, setSaveState] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
  const [saveError, setSaveError] = useState('');
  const [localFocusLine, setLocalFocusLine] = useState<{ line: number; nonce: number } | null>(focusLine ?? null);
  const [splitMode, setSplitMode] = useState<'none' | 'right' | 'down'>('none');
  const [toast, setToast] = useState('');

  // In-code semantic/IDE state
  const [semantics, setSemantics] = useState<CodeSemanticsSnapshot | null>(null);
  const [codeVision, setCodeVision] = useState<Record<string, CodeVisionCount>>({});
  const [blameLines, setBlameLines] = useState<BlameLine[] | null>(null);
  const [gitChanges, setGitChanges] = useState<GitGutterChanges | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<IdeDrawerTab>('usages');
  const [drawerLoading, setDrawerLoading] = useState(false);
  const [usagesResult, setUsagesResult] = useState<SymbolInspectResult | null>(null);
  const [hierarchyResult, setHierarchyResult] = useState<HierarchyResult | null>(null);
  const [projectProblems, setProjectProblems] = useState<ProjectProblem[]>([]);
  const [tasks, setTasks] = useState<ProjectTask[]>([]);
  const [dependencies, setDependencies] = useState<ProjectDependency[]>([]);
  const [runResult, setRunResult] = useState<RunResult | null>(null);
  const [evalResult, setEvalResult] = useState<{ ok: boolean; result: string } | null>(null);
  const [historyCommits, setHistoryCommits] = useState<FileCommit[]>([]);
  const [depsData, setDepsData] = useState<DataFlowDepsResult | null>(null);
  const [diffView, setDiffView] = useState<{ original: string; modified: string; title: string } | null>(null);
  const [aiPopover, setAiPopover] = useState<AiPopoverRequest | null>(null);
  const aiPopoverNonceRef = useRef(1);

  // Context menu & modals
  const [ctxMenu, setCtxMenu] = useState<{ open: boolean; x: number; y: number; payload: EditorContextPayload | null }>({
    open: false,
    x: 0,
    y: 0,
    payload: null,
  });
  const [quickDef, setQuickDef] = useState<{ open: boolean; symbol: string; loc: SemanticLocation | null; content: string; loading: boolean }>({
    open: false, symbol: '', loc: null, content: '', loading: false,
  });
  const [quickDoc, setQuickDoc] = useState<{ open: boolean; doc: QuickDocResult | null; loading: boolean }>({
    open: false, doc: null, loading: false,
  });
  const [showUsages, setShowUsages] = useState<{ open: boolean; symbol: string; locs: SemanticLocation[]; loading: boolean }>({
    open: false, symbol: '', locs: [], loading: false,
  });
  const [contextActions, setContextActions] = useState<{ open: boolean; title: string; actions: ContextAction[] }>({
    open: false, title: 'Context Actions', actions: [],
  });
  const [recentOpen, setRecentOpen] = useState(false);
  const [noteModal, setNoteModal] = useState<{ open: boolean; line: number; endLine: number; snippet: string }>({
    open: false, line: 1, endLine: 1, snippet: '',
  });
  const [refactorModal, setRefactorModal] = useState<{
    open: boolean;
    mode: 'rename' | 'safe-delete' | 'extract-method' | 'extract-variable' | 'inline' | 'change-signature' | 'move';
    symbol: string;
    preview: RefactorPreviewResult | null;
    loading: boolean;
  }>({ open: false, mode: 'rename', symbol: '', preview: null, loading: false });
  const [structModal, setStructModal] = useState<{ open: boolean; hits: StructuralHit[]; loading: boolean }>({
    open: false, hits: [], loading: false,
  });
  const [injectionModal, setInjectionModal] = useState<{ open: boolean; injection: LanguageInjection | null }>({
    open: false, injection: null,
  });
  const [bpModal, setBpModal] = useState<{ open: boolean; bp: Breakpoint | null }>({
    open: false, bp: null,
  });

  const localJumpNonceRef = useRef(1);
  const inspectAbortRef = useRef<AbortController | null>(null);

  const flash = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? '' : cur)), 2400);
  }, []);

  useEffect(() => {
    setPreview(false);
    setSaveState('idle');
    setSaveError('');
    setSemantics(null);
    setCodeVision({});
    setBlameLines(null);
    setGitChanges(null);
    setDiffView(null);
    inspectAbortRef.current?.abort();
  }, [root, file]);

  // Fetch live Git gutter bars (added/modified/deleted lines)
  useEffect(() => {
    if (!data || data.kind !== 'text') return;
    const controller = new AbortController();
    void fetchGitGutter(root, file, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setGitChanges(res);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [root, file, data?.kind, saveState]);

  useEffect(() => {
    if (focusLine) {
      setPreview(false);
      setLocalFocusLine(focusLine);
    }
  }, [focusLine]);

  // Record navigation location for Recent Locations (⌘⇧E) and Back/Forward (⌘[/⌘])
  useEffect(() => {
    if (!data || data.kind !== 'text') return;
    const lineNum = focusLine?.line ?? 1;
    const lines = (data.content ?? '').split('\n');
    const snippet = (lines[lineNum - 1] ?? '').trim().slice(0, 140);
    recordNavLocation({
      repoPath: root,
      repoName,
      path: file,
      name: file.split('/').at(-1) ?? file,
      line: lineNum,
      snippet,
    });
  }, [root, repoName, file, data?.kind, focusLine?.nonce]);

  // Debounced Code Vision counts inside code (no extra buttons!)
  const outlineNamesKey = (semantics?.outline ?? [])
    .filter((s) => s.depth === 0 || s.kind === 'method')
    .slice(0, 24)
    .map((s) => s.name)
    .join(',');

  useEffect(() => {
    if (!outlineNamesKey || !data || data.kind !== 'text') return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void fetchCodeVision(root, file, outlineNamesKey.split(','), controller.signal)
        .then((res) => {
          if (!controller.signal.aborted) setCodeVision(res.counts);
        })
        .catch(() => {});
    }, 350);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [root, file, outlineNamesKey, data?.kind]);

  const jumpLocal = useCallback((line: number) => {
    localJumpNonceRef.current += 1;
    setLocalFocusLine({ line, nonce: -localJumpNonceRef.current });
  }, []);

  const navigateLocation = useCallback(
    (loc: { repoPath?: string; repoName?: string; path: string; line: number }) => {
      const targetRepo = loc.repoPath ?? root;
      if (targetRepo === root && loc.path === file) {
        jumpLocal(loc.line);
        return;
      }
      onNavigate?.({
        repoPath: targetRepo,
        repoName: loc.repoName ?? repoName,
        path: loc.path,
        name: loc.path.split('/').at(-1) ?? loc.path,
        line: loc.line,
        text: '',
        kind: 'reference',
      });
    },
    [file, jumpLocal, onNavigate, repoName, root],
  );

  const isText = !data || data.kind === 'text';
  const savedContent = data?.content ?? '';
  const currentContent = draft ?? savedContent;
  const dirty = Boolean(data && data.kind === 'text' && currentContent !== savedContent);
  const languageLabel = isText ? (detectFileLanguage(file)?.name ?? 'Plain text') : describeFileType(file);
  const isMarkdown = isText && languageLabel === 'Markdown';
  const rawUrl = rawRepositoryFileUrl(root, file);
  const markdownScrollRef = useRef<HTMLDivElement>(null);
  useScrollMemory(markdownScrollRef, `swe-file-preview-scroll-${root}:${file}`, isMarkdown && preview);
  const fileDir = file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : undefined;

  async function save() {
    if (!data || data.kind === 'image' || !dirty || saving) return;
    setSaving(true);
    setSaveState('loading');
    setSaveError('');
    try {
      saveLocalSnapshot(root, file, savedContent, 'Before save');
      await saveRepositoryFile(root, file, currentContent);
      saveLocalSnapshot(root, file, currentContent, 'Saved');
      onDraftClear();
      refresh();
      setSaveState('success');
      window.setTimeout(() => setSaveState('idle'), 1400);
    } catch (problem) {
      setSaveState('error');
      setSaveError(problem instanceof Error ? problem.message : 'Could not save file.');
    } finally {
      setSaving(false);
    }
  }

  const runCommand = useCallback(async (cmd: string) => {
    setDrawerOpen(true);
    setDrawerTab('run');
    setDrawerLoading(true);
    try {
      const res = await runProjectCommand(root, cmd);
      setRunResult(res);
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Command failed');
    } finally {
      setDrawerLoading(false);
    }
  }, [flash, root]);

  const loadTasks = useCallback(async () => {
    const res = await fetchProjectTasks(root).catch(() => ({ tasks: [], dependencies: [] }));
    setTasks(res.tasks);
    setDependencies(res.dependencies);
  }, [root]);

  const loadHistory = useCallback(async () => {
    const res = await fetchFileHistory(root, file).catch(() => ({ commits: [] }));
    setHistoryCommits(res.commits);
  }, [root, file]);

  const toggleBlame = useCallback(async () => {
    if (blameLines) {
      setBlameLines(null);
      return;
    }
    const res = await fetchGitBlame(root, file).catch((err) => {
      flash(err instanceof Error ? err.message : 'Blame unavailable');
      return null;
    });
    if (res) setBlameLines(res.lines);
  }, [blameLines, file, flash, root]);

  const openAiInline = useCallback((
    title: string,
    prompt: string,
    meta?: { line?: number; endLine?: number; snippet?: string; anchor?: AiPopoverRequest['anchor'] },
  ) => {
    aiPopoverNonceRef.current += 1;
    setAiPopover({
      id: aiPopoverNonceRef.current,
      title,
      prompt,
      file,
      line: meta?.line,
      endLine: meta?.endLine,
      snippet: meta?.snippet,
      anchor: meta?.anchor,
      root,
    });
  }, [file, root]);

  const sendAiAction = useCallback((
    kind: 'explain' | 'generate' | 'tests' | 'refactor' | 'problems' | 'error',
    payload?: EditorCommandPayload | null,
    extra?: string,
    anchor?: AiPopoverRequest['anchor'],
  ) => {
    const snippet = payload?.selection || payload?.codeContext || '';
    const loc = `${file}:${payload?.line ?? 1}${payload && payload.endLine !== payload.line ? `-${payload.endLine}` : ''}`;
    const lineNum = payload?.line ?? 1;
    const fileLines = currentContent ? currentContent.split(/\r?\n/) : [];
    const contextStart = Math.max(0, lineNum - 21);
    const contextEnd = Math.min(fileLines.length, (payload?.endLine ?? lineNum) + 20);
    const surrounding = snippet.length < 400 && fileLines.length > 0
      ? `\n\nSurrounding file context (\`${file}:${contextStart + 1}-${contextEnd}\`):\n\`\`\`\n${fileLines.slice(contextStart, contextEnd).join('\n')}\n\`\`\``
      : '';
    const prompts = {
      explain: `Explain the code in \`${loc}\` concisely (no tool calls needed if context is sufficient):\n\`\`\`\n${snippet}\n\`\`\`${surrounding}`,
      generate: `Generate code for \`${loc}\` based on surrounding context. Return the complete replacement or diff:\n\`\`\`\n${snippet}\n\`\`\`${surrounding}`,
      tests: `Generate unit tests for \`${loc}\`:\n\`\`\`\n${snippet}\n\`\`\`${surrounding}`,
      refactor: `Suggest a safe refactoring for \`${loc}\` and explain the reasoning:\n\`\`\`\n${snippet}\n\`\`\`${surrounding}`,
      problems: `Review \`${loc}\` for potential bugs, edge cases, or defects:\n\`\`\`\n${snippet}\n\`\`\`${surrounding}`,
      error: `Explain this runtime/test error and suggest a fix:\n\`\`\`\n${extra ?? snippet}\n\`\`\``,
    };
    const titles = {
      explain: `Explain ${file.split('/').at(-1) ?? file}`,
      generate: `Generate code`,
      tests: `Unit tests`,
      refactor: `Suggest refactoring`,
      problems: `Find problems`,
      error: `Explain error`,
    };
    openAiInline(titles[kind], prompts[kind], {
      line: payload?.line,
      endLine: payload?.endLine,
      snippet: extra ? extra.slice(0, 600) : snippet.slice(0, 1000),
      anchor,
    });
  }, [currentContent, file, openAiInline]);

  const openContextActions = useCallback((payload: EditorCommandPayload, title = 'Context Actions') => {
    const diags = (semantics?.diagnostics ?? []).filter((d) => d.line === payload.line);
    const actions: ContextAction[] = [];
    for (const d of diags) {
      if (d.fix) {
        actions.push({
          id: `fix-${d.rule}-${d.line}`,
          label: d.fix.label,
          group: 'Quick Fix',
          hint: d.rule,
          apply: () => ({ from: d.fix!.from, to: d.fix!.to, insert: d.fix!.insert }),
        });
      }
    }
    if (payload.injection) {
      actions.push({
        id: 'edit-injection',
        label: `Edit ${payload.injection.lang.toUpperCase()} fragment…`,
        group: 'Language',
        actionKind: 'edit-injection',
      });
    }
    actions.push(
      { id: 'ai-explain', label: 'Explain Code', group: 'AI', actionKind: 'ai-explain' },
      { id: 'ai-generate', label: 'Generate Code', group: 'AI', actionKind: 'ai-generate' },
      { id: 'ai-tests', label: 'Generate Unit Tests', group: 'AI', actionKind: 'ai-tests' },
      { id: 'ai-refactor', label: 'Suggest Refactoring', group: 'AI', actionKind: 'ai-refactor' },
      { id: 'ai-problems', label: 'Find Potential Problems', group: 'AI', actionKind: 'ai-problems' },
    );
    if (diags.length) {
      actions.push({ id: 'ai-error', label: 'Explain Diagnostic with AI', group: 'AI', actionKind: 'ai-explain-error' });
    }
    actions.push(
      { id: 'auto-import', label: 'Add Missing Import (ask Agent)', group: 'Intention', actionKind: 'auto-import' },
      { id: 'create-sym', label: 'Create Missing Symbol (ask Agent)', group: 'Intention', actionKind: 'create-symbol' },
      { id: 'reformat', label: 'Reformat Code', group: 'Intention', hint: '⌘⌥L', actionKind: 'reformat' },
    );
    setContextActions({ open: true, title, actions });
  }, [semantics?.diagnostics]);

  const handleEditorCommand = useCallback(async (payload: EditorCommandPayload) => {
    const sym = payload.symbol ?? '';
    switch (payload.kind) {
      case 'declaration':
      case 'find-usages': {
        if (!sym) return;
        setDrawerOpen(true);
        setDrawerTab('usages');
        setDrawerLoading(true);
        try {
          const res = await inspectRepositorySymbol({ root, path: file, symbol: sym, heritageHints: payload.heritageHints, roots });
          setUsagesResult(res);
          if (payload.kind === 'declaration' && res.definitions.length === 1) {
            const def = res.definitions[0];
            if (!(def.repoPath === root && def.path === file && def.line === payload.line)) {
              setDrawerOpen(false);
              navigateLocation(def);
            }
          }
        } catch (err) {
          flash(err instanceof Error ? err.message : 'Inspect failed');
        } finally {
          setDrawerLoading(false);
        }
        return;
      }
      case 'show-usages': {
        if (!sym) return;
        setShowUsages({ open: true, symbol: sym, locs: [], loading: true });
        try {
          const res = await inspectRepositorySymbol({ root, path: file, symbol: sym, heritageHints: payload.heritageHints, roots });
          setShowUsages({ open: true, symbol: sym, locs: [...res.definitions, ...res.usages], loading: false });
        } catch {
          setShowUsages({ open: true, symbol: sym, locs: [], loading: false });
        }
        return;
      }
      case 'quick-definition': {
        if (!sym) return;
        setQuickDef({ open: true, symbol: sym, loc: null, content: '', loading: true });
        try {
          const res = await inspectRepositorySymbol({ root, path: file, symbol: sym, heritageHints: payload.heritageHints, roots });
          const def = res.definitions[0] ?? null;
          if (!def) {
            setQuickDef({ open: true, symbol: sym, loc: null, content: '', loading: false });
            return;
          }
          const previewRes = await fetchRepositoryFile(def.repoPath, def.path);
          setQuickDef({ open: true, symbol: sym, loc: def, content: previewRes.content ?? '', loading: false });
        } catch {
          setQuickDef({ open: true, symbol: sym, loc: null, content: '', loading: false });
        }
        return;
      }
      case 'quick-doc': {
        if (!sym) return;
        setQuickDoc({ open: true, doc: null, loading: true });
        try {
          const doc = await fetchQuickDoc(root, file, sym);
          setQuickDoc({ open: true, doc, loading: false });
        } catch {
          setQuickDoc({ open: true, doc: null, loading: false });
        }
        return;
      }
      case 'implementation':
      case 'type-declaration':
      case 'super':
      case 'test':
      case 'call-hierarchy':
      case 'type-hierarchy':
      case 'method-hierarchy': {
        const modeMap = {
          implementation: 'implementations',
          'type-declaration': 'type-declaration',
          super: 'super',
          test: 'test',
          'call-hierarchy': 'call',
          'type-hierarchy': 'type',
          'method-hierarchy': 'method',
        } as const;
        setDrawerOpen(true);
        setDrawerTab('hierarchy');
        setDrawerLoading(true);
        try {
          const res = await fetchHierarchy(root, file, sym, modeMap[payload.kind], payload.heritageHints);
          setHierarchyResult(res);
          if (payload.kind === 'test' && res.items.length === 0) {
            const created = await createTestFile(root, file);
            flash(`Created ${created.path}`);
            navigateLocation({ repoPath: root, path: created.path, line: 1 });
          } else if ((payload.kind === 'super' || payload.kind === 'test' || payload.kind === 'implementation' || payload.kind === 'type-declaration') && res.items.length === 1) {
            setDrawerOpen(false);
            navigateLocation(res.items[0]);
          }
        } catch (err) {
          flash(err instanceof Error ? err.message : 'Hierarchy failed');
        } finally {
          setDrawerLoading(false);
        }
        return;
      }
      case 'context-actions':
        openContextActions(payload, 'Context Actions');
        return;
      case 'refactor-this': {
        const refActions: ContextAction[] = [
          { id: 'r-rename', label: `Rename “${sym || 'symbol'}”…`, group: 'Intention', hint: 'Shift+F6', apply: () => { setRefactorModal({ open: true, mode: 'rename', symbol: sym, preview: null, loading: false }); return null; } },
          { id: 'r-method', label: 'Extract Method…', group: 'Intention', hint: '⌘⌥M', apply: () => { setRefactorModal({ open: true, mode: 'extract-method', symbol: sym, preview: null, loading: false }); return null; } },
          { id: 'r-var', label: 'Extract Variable…', group: 'Intention', hint: '⌘⌥V', apply: () => { setRefactorModal({ open: true, mode: 'extract-variable', symbol: sym, preview: null, loading: false }); return null; } },
          { id: 'r-inline', label: 'Inline…', group: 'Intention', hint: '⌘⌥N', apply: () => { setRefactorModal({ open: true, mode: 'inline', symbol: sym, preview: null, loading: false }); return null; } },
          { id: 'r-sig', label: 'Change Signature…', group: 'Intention', hint: '⌘F6', apply: () => { setRefactorModal({ open: true, mode: 'change-signature', symbol: sym, preview: null, loading: false }); return null; } },
          { id: 'r-move', label: 'Move…', group: 'Intention', hint: 'F6', apply: () => { setRefactorModal({ open: true, mode: 'move', symbol: sym, preview: null, loading: false }); return null; } },
          { id: 'r-del', label: 'Safe Delete…', group: 'Intention', hint: '⌘Delete', apply: () => { setRefactorModal({ open: true, mode: 'safe-delete', symbol: sym, preview: null, loading: false }); return null; } },
        ];
        setContextActions({ open: true, title: 'Refactor This', actions: refActions });
        return;
      }
      case 'rename':
      case 'safe-delete': {
        if (!sym) return flash('Place cursor on a symbol first');
        setRefactorModal({ open: true, mode: payload.kind, symbol: sym, preview: null, loading: true });
        try {
          const prev = await previewRefactor(root, sym, payload.kind === 'rename' ? sym : '', payload.kind);
          setRefactorModal({ open: true, mode: payload.kind, symbol: sym, preview: prev, loading: false });
        } catch {
          setRefactorModal({ open: true, mode: payload.kind, symbol: sym, preview: null, loading: false });
        }
        return;
      }
      case 'extract-method':
      case 'extract-variable':
      case 'inline':
      case 'change-signature':
      case 'move':
        setRefactorModal({ open: true, mode: payload.kind, symbol: sym, preview: null, loading: false });
        return;
      case 'add-note':
        setNoteModal({ open: true, line: payload.line, endLine: payload.endLine, snippet: payload.selection || payload.codeContext || '' });
        return;
      case 'copy-ref': {
        const ref = `${file}:${payload.line}${sym ? `#${sym}` : ''}`;
        void navigator.clipboard?.writeText(ref);
        flash(`Copied ${ref}`);
        return;
      }
      case 'toggle-breakpoint':
        toggleBreakpoint(root, file, payload.line);
        flash(`Breakpoint toggled at line ${payload.line}`);
        return;
      case 'eval-expression':
        setDrawerOpen(true);
        setDrawerTab('debug');
        return;
      case 'show-diff': {
        const d = await fetchFileDiff(root, file, false).catch(() => null);
        if (d) setDiffView({ original: d.original, modified: d.modified, title: `Diff · ${file}` });
        return;
      }
      case 'rollback':
        await gitRollbackChanges(root, file).catch((e) => flash(e instanceof Error ? e.message : 'Rollback failed'));
        onDraftClear();
        refresh();
        flash(`Reverted ${file}`);
        return;
      case 'reformat':
        editorRef.current?.reformat();
        return;
      case 'next-problem':
        editorRef.current?.nextProblem();
        return;
      case 'run-line':
        void loadTasks();
        setDrawerOpen(true);
        setDrawerTab('run');
        return;
    }
  }, [file, flash, loadTasks, navigateLocation, onDraftClear, openContextActions, refresh, root, roots]);

  useImperativeHandle(controlRef, () => ({
    openDrawer: (tab) => {
      setDrawerOpen(true);
      setDrawerTab(tab);
      if (tab === 'run') void loadTasks();
      if (tab === 'history') void loadHistory();
      if (tab === 'deps') void fetchDataFlowAndDeps(root, file, semantics?.cursorSymbol?.name ?? '').then(setDepsData).catch(() => {});
    },
    openRecentLocations: () => setRecentOpen(true),
    openStructuralSearch: () => setStructModal({ open: true, hits: [], loading: false }),
    openAddNote: () => {
      const p = editorRef.current?.getSelectionPayload();
      setNoteModal({ open: true, line: p?.line ?? 1, endLine: p?.endLine ?? 1, snippet: p?.selection || p?.codeContext || '' });
    },
    runAction: (action) => {
      if (action === 'blame') void toggleBlame();
      else if (action === 'inspect') {
        setDrawerOpen(true);
        setDrawerTab('problems');
        void inspectProjectCode(root).then((r) => setProjectProblems(r.problems));
      } else if (action === 'split-right') setSplitMode((m) => (m === 'right' ? 'none' : 'right'));
      else if (action === 'split-down') setSplitMode((m) => (m === 'down' ? 'none' : 'down'));
      else if (action === 'reformat') editorRef.current?.reformat();
      else if (action === 'fold-all') editorRef.current?.foldAll();
      else if (action === 'unfold-all') editorRef.current?.unfoldAll();
      else if (action === 'next-problem') editorRef.current?.nextProblem();
      else if (action === 'diff') {
        const p = editorRef.current?.getSelectionPayload();
        if (p) void handleEditorCommand({ ...p, kind: 'show-diff' });
      }
    },
  }));

  const buildMenuItems = (payload: EditorContextPayload): ContextMenuItem[] => {
    const cmdPayload: EditorCommandPayload = {
      kind: 'context-actions',
      symbol: payload.symbol,
      line: payload.line,
      endLine: payload.endLine,
      selection: payload.selection,
      heritageHints: payload.heritageHints,
      injection: payload.injection,
      runnable: payload.runnable,
      codeContext: payload.selection || currentContent.split('\n').slice(Math.max(0, payload.line - 6), payload.endLine + 6).join('\n'),
    };
    const items: ContextMenuItem[] = [
      { id: 'ctx', label: 'Show Context Actions', shortcut: '⌥Enter', onSelect: () => openContextActions(cmdPayload) },
      {
        id: 'ai',
        label: 'AI Actions',
        children: [
          { id: 'ai-exp', label: 'Explain Code', onSelect: () => sendAiAction('explain', cmdPayload) },
          { id: 'ai-gen', label: 'Generate Code', onSelect: () => sendAiAction('generate', cmdPayload) },
          { id: 'ai-test', label: 'Generate Unit Tests', onSelect: () => sendAiAction('tests', cmdPayload) },
          { id: 'ai-ref', label: 'Suggest Refactoring', onSelect: () => sendAiAction('refactor', cmdPayload) },
          { id: 'ai-prob', label: 'Find Potential Problems', onSelect: () => sendAiAction('problems', cmdPayload) },
          ...(payload.diagnostics.length ? [{ id: 'ai-err', label: 'Explain Error with AI', onSelect: () => sendAiAction('error', cmdPayload, payload.diagnostics.map((d) => d.message).join('\n')) }] : []),
        ],
      },
      { id: 'sep1', label: '', separator: true },
      {
        id: 'goto',
        label: 'Go To',
        children: [
          { id: 'g-def', label: 'Declaration or Usages', shortcut: '⌘B', disabled: !payload.symbol, onSelect: () => void handleEditorCommand({ ...cmdPayload, kind: 'declaration' }) },
          { id: 'g-impl', label: 'Implementation(s)', shortcut: '⌘⌥B', disabled: !payload.symbol, onSelect: () => void handleEditorCommand({ ...cmdPayload, kind: 'implementation' }) },
          { id: 'g-type', label: 'Type Declaration', shortcut: '⌘⇧B', disabled: !payload.symbol, onSelect: () => void handleEditorCommand({ ...cmdPayload, kind: 'type-declaration' }) },
          { id: 'g-sup', label: 'Super Method / Parent', shortcut: '⌘U', disabled: !payload.symbol, onSelect: () => void handleEditorCommand({ ...cmdPayload, kind: 'super' }) },
          { id: 'g-test', label: 'Test', shortcut: '⌘⇧T', onSelect: () => void handleEditorCommand({ ...cmdPayload, kind: 'test' }) },
        ],
      },
      { id: 'find-usages', label: 'Find Usages', shortcut: '⌥F7', disabled: !payload.symbol, onSelect: () => void handleEditorCommand({ ...cmdPayload, kind: 'find-usages' }) },
      { id: 'show-usages', label: 'Show Usages', shortcut: '⌘⌥F7', disabled: !payload.symbol, onSelect: () => void handleEditorCommand({ ...cmdPayload, kind: 'show-usages' }) },
      { id: 'quick-def', label: 'Quick Definition', shortcut: '⌥Space', disabled: !payload.symbol, onSelect: () => void handleEditorCommand({ ...cmdPayload, kind: 'quick-definition' }) },
      { id: 'quick-doc', label: 'Quick Documentation', shortcut: 'F1', disabled: !payload.symbol, onSelect: () => void handleEditorCommand({ ...cmdPayload, kind: 'quick-doc' }) },
      {
        id: 'hier',
        label: 'Hierarchies & Analysis',
        children: [
          { id: 'h-call', label: 'Call Hierarchy', shortcut: '⌃⌥H', disabled: !payload.symbol, onSelect: () => void handleEditorCommand({ ...cmdPayload, kind: 'call-hierarchy' }) },
          { id: 'h-type', label: 'Type Hierarchy', shortcut: '⌃H', disabled: !payload.symbol, onSelect: () => void handleEditorCommand({ ...cmdPayload, kind: 'type-hierarchy' }) },
          { id: 'h-meth', label: 'Method Hierarchy', shortcut: '⌘⇧H', disabled: !payload.symbol, onSelect: () => void handleEditorCommand({ ...cmdPayload, kind: 'method-hierarchy' }) },
          { id: 'h-sep', label: '', separator: true },
          { id: 'h-struct', label: 'Structure Window', shortcut: '⌘7', onSelect: () => { setDrawerOpen(true); setDrawerTab('structure'); } },
          { id: 'h-deps', label: 'Dependency & Data Flow', onSelect: () => { setDrawerOpen(true); setDrawerTab('deps'); void fetchDataFlowAndDeps(root, file, payload.symbol ?? '').then(setDepsData); } },
          { id: 'h-ssearch', label: 'Structural Search…', onSelect: () => setStructModal({ open: true, hits: [], loading: false }) },
        ],
      },
      { id: 'sep2', label: '', separator: true },
      {
        id: 'refactor',
        label: 'Refactor',
        children: [
          { id: 'rf-this', label: 'Refactor This…', shortcut: '⌃T', onSelect: () => void handleEditorCommand({ ...cmdPayload, kind: 'refactor-this' }) },
          { id: 'rf-ren', label: 'Rename…', shortcut: 'Shift+F6', disabled: !payload.symbol, onSelect: () => void handleEditorCommand({ ...cmdPayload, kind: 'rename' }) },
          { id: 'rf-em', label: 'Extract Method…', shortcut: '⌘⌥M', onSelect: () => void handleEditorCommand({ ...cmdPayload, kind: 'extract-method' }) },
          { id: 'rf-ev', label: 'Extract Variable…', shortcut: '⌘⌥V', onSelect: () => void handleEditorCommand({ ...cmdPayload, kind: 'extract-variable' }) },
          { id: 'rf-in', label: 'Inline…', shortcut: '⌘⌥N', disabled: !payload.symbol, onSelect: () => void handleEditorCommand({ ...cmdPayload, kind: 'inline' }) },
          { id: 'rf-sig', label: 'Change Signature…', shortcut: '⌘F6', disabled: !payload.symbol, onSelect: () => void handleEditorCommand({ ...cmdPayload, kind: 'change-signature' }) },
          { id: 'rf-mv', label: 'Move…', shortcut: 'F6', onSelect: () => void handleEditorCommand({ ...cmdPayload, kind: 'move' }) },
          { id: 'rf-del', label: 'Safe Delete…', shortcut: '⌘Delete', disabled: !payload.symbol, danger: true, onSelect: () => void handleEditorCommand({ ...cmdPayload, kind: 'safe-delete' }) },
        ],
      },
      { id: 'note', label: 'Add Note for Agent', shortcut: '⌥⇧K', onSelect: () => void handleEditorCommand({ ...cmdPayload, kind: 'add-note' }) },
      ...(payload.injection ? [{ id: 'inj', label: `Edit ${payload.injection.lang.toUpperCase()} Fragment`, onSelect: () => setInjectionModal({ open: true, injection: payload.injection! }) }] : []),
      { id: 'reformat', label: 'Reformat Code', shortcut: '⌘⌥L', onSelect: () => editorRef.current?.reformat() },
      {
        id: 'folding',
        label: 'Folding',
        children: [
          { id: 'f-cur', label: 'Fold at Cursor', onSelect: () => editorRef.current?.foldAtCursor() },
          { id: 'uf-cur', label: 'Unfold at Cursor', onSelect: () => editorRef.current?.unfoldAtCursor() },
          { id: 'f-all', label: 'Fold All', onSelect: () => editorRef.current?.foldAll() },
          { id: 'uf-all', label: 'Unfold All', onSelect: () => editorRef.current?.unfoldAll() },
        ],
      },
      {
        id: 'split',
        label: 'Split Editor',
        children: [
          { id: 'sp-r', label: splitMode === 'right' ? 'Close Split' : 'Split Right', onSelect: () => setSplitMode((m) => (m === 'right' ? 'none' : 'right')) },
          { id: 'sp-d', label: splitMode === 'down' ? 'Close Split' : 'Split Down', onSelect: () => setSplitMode((m) => (m === 'down' ? 'none' : 'down')) },
        ],
      },
      { id: 'sep3', label: '', separator: true },
      {
        id: 'git',
        label: 'Git & History',
        children: [
          { id: 'gt-diff', label: 'Show Diff', shortcut: '⌘D', onSelect: () => void handleEditorCommand({ ...cmdPayload, kind: 'show-diff' }) },
          { id: 'gt-blame', label: blameLines ? 'Hide Git Blame' : 'Annotate with Git Blame', onSelect: () => void toggleBlame() },
          { id: 'gt-hist', label: 'Show File & Local History', onSelect: () => { setDrawerOpen(true); setDrawerTab('history'); void loadHistory(); } },
          { id: 'gt-rb', label: 'Rollback Changes', shortcut: '⌘⌥Z', danger: true, onSelect: () => void handleEditorCommand({ ...cmdPayload, kind: 'rollback' }) },
        ],
      },
      {
        id: 'debug',
        label: payload.breakpoint ? 'Edit Breakpoint…' : 'Toggle Breakpoint',
        shortcut: '⌘F8',
        onSelect: () => payload.breakpoint ? setBpModal({ open: true, bp: payload.breakpoint }) : toggleBreakpoint(root, file, payload.line),
      },
      { id: 'copy', label: 'Copy Path / Reference', shortcut: '⌘⌥⇧C', onSelect: () => void handleEditorCommand({ ...cmdPayload, kind: 'copy-ref' }) },
      { id: 'sep4', label: '', separator: true },
      { id: 'run', label: payload.runnable ? payload.runnable.label : 'Run / Tests…', shortcut: '⌃R', onSelect: () => { setDrawerOpen(true); setDrawerTab('run'); void loadTasks(); } },
      { id: 'prob', label: 'Problems / Inspect Code', shortcut: '⌘6', onSelect: () => { setDrawerOpen(true); setDrawerTab('problems'); void inspectProjectCode(root).then((r) => setProjectProblems(r.problems)); } },
    ];
    return items;
  };

  const fileBreakpoints = store.breakpoints.filter((b) => b.repoPath === root && b.path === file);
  const fileNotes = store.notes.filter((n) => n.repoPath === root && n.path === file);
  const fileSnapshots = store.localSnapshots.filter((s) => s.repoPath === root && s.path === file);

  return (
    <div className="content-view">
      <header className="content-heading">
        <div className="source-breadcrumb">
          <FileTypeIcon name={file} size={16} />
          <span className="source-breadcrumb-file" title={file}>{file}</span>
          <span className="source-breadcrumb-path" title={displayPath}>{displayPath}</span>
          {dirty && <span className="code-dirty-dot" title="Unsaved changes" aria-label="Unsaved changes" />}
          {toast && <span className="ml-2 text-[11px] text-[var(--muted-foreground)]">{toast}</span>}
        </div>
        <div className="code-header-actions">
          {data?.kind !== 'image' && <span className="code-language-badge">{languageLabel}</span>}
          {isMarkdown && (
            <CodeViewTabs preview={preview} onPreviewChange={setPreview} label="Markdown view mode" />
          )}
          {(dirty || saveState === 'loading' || saveState === 'success') && (
            <StatefulButton
              type="button"
              size="sm"
              className="h-7 px-2.5 text-xs"
              state={saveState}
              loadingText="Saving…"
              successText="Saved"
              errorText="Retry"
              disabled={!dirty && saveState === 'idle'}
              onClick={() => void save()}
            >
              Save
            </StatefulButton>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7 text-muted-foreground hover:text-foreground"
            title="Refresh"
            aria-label="Refresh"
            onClick={() => {
              onDraftClear();
              setSaveState('idle');
              setSaveError('');
              refresh();
            }}
          >
            <RefreshCw size={14} strokeWidth={1.75} />
          </Button>
        </div>
      </header>
      {saveError && <p className="session-error" role="alert">{saveError}</p>}

      {diffView ? (
        <div className="flex min-h-0 flex-1 flex-col gap-2 p-2">
          <div className="flex justify-end">
            <Button variant="ghost" size="sm" className="h-6 rounded-full text-[11px]" onClick={() => setDiffView(null)}>
              <X size={12} /> Close Diff
            </Button>
          </div>
          <DiffViewer
            repoPath={root}
            path={file}
            original={diffView.original}
            modified={diffView.modified}
            dark={dark}
            title={diffView.title}
            editable
            onSaveModified={(next) => {
              onDraftChange(next);
              setDiffView(null);
            }}
            onJumpToSource={(line) => {
              setDiffView(null);
              jumpLocal(line);
            }}
            onAskAgent={(title, prompt) => openAiInline(title, prompt)}
            onRollback={() => void gitRollbackChanges(root, file).then(() => { onDraftClear(); setDiffView(null); refresh(); flash(`Reverted ${file}`); })}
            onAskAgentConflict={(p, content) => openAiInline(`Resolve conflict · ${p}`, `Help resolve the Git merge conflict markers in \`${p}\`:\n\`\`\`\n${content.slice(0, 6000)}\n\`\`\``)}
          />
        </div>
      ) : !data ? (
        <Loading error={error} />
      ) : data.kind === 'image' && data.dataUrl ? (
        <div className="image-preview"><img src={data.dataUrl} alt={data.name} /></div>
      ) : data.kind === 'pdf' ? (
        <div className="flex min-h-0 flex-1 overflow-hidden rounded-[var(--radius)] bg-[var(--surface-inset)]">
          <iframe src={rawUrl} title={data.name} className="h-full w-full flex-1 border-0 bg-transparent" />
        </div>
      ) : data.kind === 'audio' ? (
        <div className="image-preview flex-col gap-3">
          <FileTypeIcon name={data.name} size={28} />
          <p className="text-[13px] font-medium text-foreground">{data.name}</p>
          <audio controls src={rawUrl} className="w-full max-w-md" />
        </div>
      ) : data.kind === 'video' ? (
        <div className="image-preview">
          <video controls src={rawUrl} className="max-h-full max-w-full rounded-lg" />
        </div>
      ) : data.kind === 'binary' ? (
        <div className="view-empty">
          <FileTypeIcon name={data.name} size={26} strokeWidth={1.5} />
          <p>{data.name}</p>
          <span>{describeFileType(data.name)}{data.size ? ` · ${formatFileSize(data.size)}` : ''}</span>
        </div>
      ) : isMarkdown && preview ? (
        <div ref={markdownScrollRef} className="readme-scroll">
          <Suspense fallback={<Loading />}>
            <MarkdownView content={currentContent} root={root} basePath={fileDir} />
          </Suspense>
        </div>
      ) : (
        <div className="relative flex min-h-0 flex-1 flex-col">
          <div className={`flex min-h-0 flex-1 ${splitMode === 'down' ? 'flex-col gap-2' : 'flex-row gap-2'}`}>
            <Suspense fallback={<Loading />}>
              <CodeEditor
                key={`${root}:${file}`}
                editorRef={editorRef}
                filename={file}
                value={currentContent}
                dark={dark}
                focusLine={localFocusLine}
                codeVision={codeVision}
                breakpoints={fileBreakpoints}
                notes={fileNotes}
                blameLines={blameLines}
                gitChanges={gitChanges}
                onChange={(next) => {
                  if (next === savedContent) onDraftClear();
                  else onDraftChange(next);
                  if (saveState !== 'idle') setSaveState('idle');
                }}
                onSave={() => void save()}
                onSemanticsChange={setSemantics}
                onCommand={(p) => void handleEditorCommand(p)}
                onContextMenu={(p) => setCtxMenu({ open: true, x: p.x, y: p.y, payload: p })}
                onToggleBreakpoint={(line) => toggleBreakpoint(root, file, line)}
                onConfigureBreakpoint={(bp) => setBpModal({ open: true, bp })}
                onVisionAction={(symbol, action) => {
                  if (action === 'note') {
                    setDrawerOpen(true);
                    setDrawerTab('notes');
                  } else if (action === 'inheritors') {
                    void handleEditorCommand({ kind: 'implementation', symbol, line: 1, endLine: 1, selection: '' });
                  } else {
                    void handleEditorCommand({ kind: 'show-usages', symbol, line: 1, endLine: 1, selection: '' });
                  }
                }}
                onRunLine={(target) => {
                  const ext = file.split('.').pop()?.toLowerCase();
                  const cmd = ext === 'py'
                    ? `pytest${target.testName ? ` -k ${quoteShellArg(target.testName)}` : ''} -- ${quoteShellArg(`./${file}`)}`
                    : ext === 'go'
                      ? `go test -run ${quoteShellArg(target.testName ?? '.')} ./...`
                      : `npx vitest run ${quoteShellArg(`./${file}`)}${target.testName ? ` -t ${quoteShellArg(target.testName)}` : ''}`;
                  void runCommand(cmd);
                }}
                onSelectionAiAction={(action, sel) => {
                  if (action === 'note') {
                    setNoteModal({ open: true, line: sel.line, endLine: sel.endLine, snippet: sel.text });
                    return;
                  }
                  sendAiAction(
                    action,
                    {
                      kind: 'context-actions',
                      line: sel.line,
                      endLine: sel.endLine,
                      selection: sel.text,
                      codeContext: sel.text,
                    },
                    undefined,
                    sel.anchor,
                  );
                }}
              />
            </Suspense>
            {splitMode !== 'none' && (
              <div className={`min-h-0 flex-1 overflow-hidden rounded-[var(--radius)] bg-[var(--surface-inset)]`}>
                <Suspense fallback={<Loading />}>
                  <CodeEditor
                    filename={file}
                    value={currentContent}
                    dark={dark}
                    onChange={(next) => {
                      if (next === savedContent) onDraftClear();
                      else onDraftChange(next);
                    }}
                    onSave={() => void save()}
                  />
                </Suspense>
              </div>
            )}
          </div>

          <IdeDrawer
            open={drawerOpen}
            tab={drawerTab}
            onTabChange={(t) => {
              setDrawerTab(t);
              if (t === 'run' && tasks.length === 0) void loadTasks();
              if (t === 'history' && historyCommits.length === 0) void loadHistory();
              if (t === 'deps' && !depsData) void fetchDataFlowAndDeps(root, file, semantics?.cursorSymbol?.name ?? '').then(setDepsData).catch(() => {});
            }}
            onClose={() => setDrawerOpen(false)}
            repoPath={root}
            file={file}
            loading={drawerLoading}
            usages={usagesResult}
            hierarchy={hierarchyResult}
            localDiagnostics={semantics?.diagnostics ?? []}
            projectProblems={projectProblems}
            outline={semantics?.outline ?? []}
            tasks={tasks}
            dependencies={dependencies}
            runResult={runResult}
            evalResult={evalResult}
            historyCommits={historyCommits}
            localSnapshots={fileSnapshots}
            depsData={depsData}
            blameEnabled={Boolean(blameLines)}
            onNavigate={(loc) => navigateLocation(loc)}
            onRunCommand={(cmd) => void runCommand(cmd)}
            onInspectProject={() => void inspectProjectCode(root).then((r) => setProjectProblems(r.problems))}
            onEvalExpression={(expr, runtime) => void evalRuntimeExpression(root, expr, runtime).then(setEvalResult)}
            onExplainError={(out) => sendAiAction('error', null, out)}
            onAttachNote={(note) => onAttachNote?.(note)}
            onRestoreSnapshot={(snap) => {
              editorRef.current?.replaceAll(snap.content);
              flash('Restored local snapshot');
            }}
            onAcceptAiDiff={(targetPath, content, id) => {
              void saveRepositoryFile(root, targetPath, content).then(() => {
                removeAiDiffProposal(id);
                if (targetPath === file) {
                  onDraftClear();
                  refresh();
                }
                flash(`Applied AI diff to ${targetPath}`);
              });
            }}
            onToggleBlame={() => void toggleBlame()}
            onCommitDiff={(hash) => {
              void fetchCommitDiff(root, hash).then((r) =>
                setDiffView({ original: '', modified: r.diff, title: `Commit ${hash.slice(0, 8)}` }),
              );
            }}
            onSendDebugToAgent={(ctx) => openAiInline(`Debug analysis · ${file}`, `Investigate using this runtime/debug state:\n\n${ctx}`)}
            dark={dark}
          />
          <AiSidePopover
            request={aiPopover}
            dark={dark}
            onClose={() => setAiPopover(null)}
            onOpenInSession={(title, prompt) => onAskAgent?.(title, prompt)}
          />
        </div>
      )}

      {ctxMenu.payload && (
        <EditorContextMenu
          open={ctxMenu.open}
          x={ctxMenu.x}
          y={ctxMenu.y}
          items={buildMenuItems(ctxMenu.payload)}
          onClose={() => setCtxMenu((prev) => ({ ...prev, open: false }))}
        />
      )}

      <QuickDefinitionModal
        open={quickDef.open}
        onClose={() => setQuickDef((p) => ({ ...p, open: false }))}
        symbol={quickDef.symbol}
        location={quickDef.loc}
        content={quickDef.content}
        dark={dark}
        loading={quickDef.loading}
        onJump={(loc) => navigateLocation(loc)}
      />

      <QuickDocModal
        open={quickDoc.open}
        onClose={() => setQuickDoc((p) => ({ ...p, open: false }))}
        doc={quickDoc.doc}
        loading={quickDoc.loading}
        onJump={(loc) => navigateLocation(loc)}
      />

      <ShowUsagesPopup
        open={showUsages.open}
        onClose={() => setShowUsages((p) => ({ ...p, open: false }))}
        symbol={showUsages.symbol}
        locations={showUsages.locs}
        loading={showUsages.loading}
        onJump={(loc) => navigateLocation(loc)}
      />

      <ContextActionsModal
        open={contextActions.open}
        onClose={() => setContextActions((p) => ({ ...p, open: false }))}
        title={contextActions.title}
        actions={contextActions.actions}
        onSelect={(action) => {
          const patch = action.apply?.();
          if (patch) {
            editorRef.current?.replaceRange(patch.from, patch.to, patch.insert);
            return;
          }
          const payload = editorRef.current?.getSelectionPayload();
          if (action.actionKind === 'ai-explain') sendAiAction('explain', payload);
          else if (action.actionKind === 'ai-generate') sendAiAction('generate', payload);
          else if (action.actionKind === 'ai-tests') sendAiAction('tests', payload);
          else if (action.actionKind === 'ai-refactor') sendAiAction('refactor', payload);
          else if (action.actionKind === 'ai-problems') sendAiAction('problems', payload);
          else if (action.actionKind === 'ai-explain-error') sendAiAction('error', payload);
          else if (action.actionKind === 'reformat') editorRef.current?.reformat();
          else if (action.actionKind === 'edit-injection' && payload?.injection) setInjectionModal({ open: true, injection: payload.injection });
          else if (action.actionKind === 'auto-import') openAiInline(`Add import`, `Resolve missing import for symbol \`${payload?.symbol ?? ''}\` in \`${file}:${payload?.line ?? 1}\`.`, { line: payload?.line, snippet: payload?.codeContext });
          else if (action.actionKind === 'create-symbol') openAiInline(`Create symbol`, `Create missing symbol \`${payload?.symbol ?? ''}\` referenced at \`${file}:${payload?.line ?? 1}\`.`, { line: payload?.line, snippet: payload?.codeContext });
        }}
      />

      <RecentLocationsModal
        open={recentOpen}
        onClose={() => setRecentOpen(false)}
        locations={store.recentLocations}
        onSelect={(loc) => navigateLocation(loc)}
      />

      <AgentNoteModal
        open={noteModal.open}
        onClose={() => setNoteModal((p) => ({ ...p, open: false }))}
        file={file}
        line={noteModal.line}
        endLine={noteModal.endLine}
        snippet={noteModal.snippet}
        onSave={(note, attachNow) => {
          const saved = addAgentNote({ repoPath: root, path: file, line: noteModal.line, endLine: noteModal.endLine, snippet: noteModal.snippet, note });
          flash('Note saved');
          if (attachNow) onAttachNote?.(saved);
        }}
      />

      <RefactorModal
        open={refactorModal.open}
        onClose={() => setRefactorModal((p) => ({ ...p, open: false }))}
        mode={refactorModal.mode}
        symbol={refactorModal.symbol}
        preview={refactorModal.preview}
        loading={refactorModal.loading}
        onPreview={(val) => {
          setRefactorModal((p) => ({ ...p, loading: true }));
          void previewRefactor(root, refactorModal.symbol, refactorModal.mode === 'rename' ? val : '', refactorModal.mode === 'safe-delete' ? 'safe-delete' : 'rename')
            .then((prev) => setRefactorModal((p) => ({ ...p, preview: prev, loading: false })))
            .catch((e) => {
              flash(e instanceof Error ? e.message : 'Preview failed');
              setRefactorModal((p) => ({ ...p, loading: false }));
            });
        }}
        onApply={(val, selected) => {
          if (refactorModal.mode === 'rename' && selected.length > 0) {
            void applyRefactor(root, refactorModal.symbol, val, selected).then((res) => {
              flash(`Renamed in ${res.filesUpdated} files (${res.linesUpdated} lines)`);
              refresh();
            });
          } else {
            openAiInline(
              `Refactor · ${refactorModal.mode}`,
              `Perform **${refactorModal.mode}** on \`${refactorModal.symbol}\` in \`${file}\` with target \`${val}\`. Explain the refactoring and provide the exact replacement code.`,
              { line: semantics?.line, snippet: currentContent.slice(0, 1200) },
            );
          }
        }}
      />

      <StructuralSearchModal
        open={structModal.open}
        onClose={() => setStructModal((p) => ({ ...p, open: false }))}
        hits={structModal.hits}
        loading={structModal.loading}
        onSearch={(pattern) => {
          setStructModal((p) => ({ ...p, loading: true }));
          void runStructuralSearch(root, pattern)
            .then((res) => setStructModal({ open: true, hits: res.hits, loading: false }))
            .catch(() => setStructModal((p) => ({ ...p, loading: false })));
        }}
        onJump={(hit) => navigateLocation(hit)}
      />

      <InjectionEditorModal
        open={injectionModal.open}
        onClose={() => setInjectionModal({ open: false, injection: null })}
        injection={injectionModal.injection}
        onApply={(nextContent) => {
          if (!injectionModal.injection) return;
          editorRef.current?.replaceRange(injectionModal.injection.from, injectionModal.injection.to, nextContent);
        }}
      />

      <BreakpointModal
        open={bpModal.open}
        onClose={() => setBpModal({ open: false, bp: null })}
        breakpoint={bpModal.bp}
        onSave={(patch) => {
          if (bpModal.bp) updateBreakpoint(bpModal.bp.id, patch);
        }}
      />
    </div>
  );
}

function GitContent({
  tab,
  dark,
  onWorktree,
  onAskAgent,
  onOpenFile,
}: {
  tab: RepositoryTab;
  dark: boolean;
  onWorktree: (worktree: Worktree) => void;
  onAskAgent?: (title: string, prompt: string) => void;
  onOpenFile?: (path: string, line?: number) => void;
}) {
  const { data, error, refresh } = useRepository<GitResult>(tab.folder.path, tab.view);
  const scrollRef = useRef<HTMLDivElement>(null);
  useScrollMemory(scrollRef, `swe-repo-${tab.view}-scroll-${tab.folder.path}`, Boolean(data?.available));

  const [commitMsg, setCommitMsg] = useState('');
  const [gitStatusMsg, setGitStatusMsg] = useState('');
  const [activeDiff, setActiveDiff] = useState<{ path: string; original: string; modified: string; title?: string } | null>(null);
  const [compareA, setCompareA] = useState('');
  const [compareB, setCompareB] = useState('');
  const [newBranch, setNewBranch] = useState('');
  const [copySetup, setCopySetup] = useState(true);
  const [initScript, setInitScript] = useState('');
  const [conflicts, setConflicts] = useState<string[]>([]);
  const [gitMenu, setGitMenu] = useState<{ open: boolean; x: number; y: number; items: ContextMenuItem[] }>({
    open: false, x: 0, y: 0, items: [],
  });
  const [gitAiPopover, setGitAiPopover] = useState<AiPopoverRequest | null>(null);
  const gitAiNonceRef = useRef(1);
  const openGitAi = useCallback((title: string, prompt: string, snippet?: string) => {
    gitAiNonceRef.current += 1;
    setGitAiPopover({ id: gitAiNonceRef.current, title, prompt, snippet, root: tab.folder.path });
  }, [tab.folder.path]);

  useEffect(() => {
    if (tab.view === 'changes') {
      void fetchGitConflicts(tab.folder.path).then((r) => setConflicts(r.files)).catch(() => {});
    }
  }, [tab.folder.path, tab.view, data?.status]);

  const changedFiles: { code: string; path: string }[] = data?.statusFiles?.length
    ? data.statusFiles
    : (data?.status ?? '')
        .split('\n')
        .filter((l) => l.length >= 4)
        .map((l) => ({ code: l.slice(0, 2).trim() || 'M', path: l.slice(3).trim() }));

  return (
    <div className="content-view relative">
      <header className="content-heading">
        <div>
          <h2>{tab.view === 'changes' ? 'Changes' : tab.view === 'commits' ? 'Commits' : 'Worktrees'}</h2>
          <p>{tab.folder.name}{gitStatusMsg ? ` · ${gitStatusMsg}` : ''}</p>
        </div>
        <Refresh onClick={refresh} />
      </header>

      {!data ? (
        <Loading error={error} />
      ) : !data.available ? (
        <div className="view-empty">
          <GitBranch size={24} strokeWidth={1.5} />
          <p>{data.message}</p>
        </div>
      ) : activeDiff ? (
        <div className="flex min-h-0 flex-1 flex-col gap-2 p-2">
          <div className="flex justify-end">
            <Button variant="ghost" size="sm" className="h-6 rounded-full text-[11px]" onClick={() => setActiveDiff(null)}>
              <X size={12} /> Back
            </Button>
          </div>
          <DiffViewer
            repoPath={tab.folder.path}
            path={activeDiff.path}
            original={activeDiff.original}
            modified={activeDiff.modified}
            dark={dark}
            title={activeDiff.title}
            editable
            onSaveModified={(next) => {
              void saveRepositoryFile(tab.folder.path, activeDiff.path, next).then(() => {
                setGitStatusMsg(`Saved ${activeDiff.path}`);
                setActiveDiff(null);
                refresh();
              });
            }}
            onJumpToSource={(line) => onOpenFile?.(activeDiff.path, line)}
            onAskAgent={openGitAi}
            onRollback={() => void gitRollbackChanges(tab.folder.path, activeDiff.path).then(() => { setGitStatusMsg(`Reverted ${activeDiff.path}`); setActiveDiff(null); refresh(); })}
            onAskAgentConflict={(p, content) => openGitAi(`Resolve conflict · ${p}`, `Help resolve merge conflicts in \`${p}\`:\n\`\`\`\n${content.slice(0, 6000)}\n\`\`\``)}
          />
        </div>
      ) : tab.view === 'commits' ? (
        data.commits?.length ? (
          <div ref={scrollRef} className="content-list">
            {data.commits.map((commit, i) => (
              <div
                className="content-row git-row"
                key={`${commit.hash}-${i}`}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setGitMenu({
                    open: true,
                    x: e.clientX,
                    y: e.clientY,
                    items: [
                      {
                        id: 'cdiff',
                        label: 'Show Diff',
                        shortcut: '⌘D',
                        onSelect: () => void fetchCommitDiff(tab.folder.path, commit.hash).then((r) => setActiveDiff({ path: `${commit.hash}.diff`, original: '', modified: r.diff, title: `${commit.hash} · ${commit.subject}` })),
                      },
                      {
                        id: 'cexp',
                        label: 'Explain Commit with AI',
                        onSelect: () => void fetchCommitDiff(tab.folder.path, commit.hash).then((r) => onAskAgent?.(`Explain ${commit.hash}`, `Summarize and explain commit \`${commit.hash}\` (${commit.subject}):\n\`\`\`diff\n${r.diff.slice(0, 6000)}\n\`\`\``)),
                      },
                      { id: 'ccopy', label: 'Copy Commit Hash', onSelect: () => void navigator.clipboard?.writeText(commit.hash) },
                    ],
                  });
                }}
              >
                <GitCommitHorizontal size={17} />
                <div className="git-row-details">
                  <strong>{commit.subject}</strong>
                  <span>{commit.author} · {commit.date}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 rounded-full px-2 text-[11px]"
                    onClick={() => {
                      void fetchCommitDiff(tab.folder.path, commit.hash).then((r) =>
                        setActiveDiff({ path: commit.hash, original: '', modified: r.diff, title: `${commit.hash} · ${commit.subject}` }),
                      );
                    }}
                  >
                    Diff
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 rounded-full px-2 text-[11px]"
                    onClick={() => {
                      void fetchCommitDiff(tab.folder.path, commit.hash).then((r) =>
                        openGitAi(`Explain ${commit.hash}`, `Summarize and explain commit \`${commit.hash}\` (${commit.subject}):\n\`\`\`diff\n${r.diff.slice(0, 6000)}\n\`\`\``),
                      );
                    }}
                  >
                    <Sparkles size={11} /> Explain
                  </Button>
                  <code>{commit.hash}</code>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="view-empty">No commits yet</div>
        )
      ) : tab.view === 'worktrees' ? (
        <div ref={scrollRef} className="content-list flex flex-col gap-3">
          <div className="flex flex-col gap-2 rounded-[var(--radius)] bg-[var(--surface-inset)] p-3">
            <div className="flex items-center gap-2">
              <div className="flex-1"><Input placeholder="New worktree branch…" value={newBranch} onChange={setNewBranch} /></div>
              <Button
                size="sm"
                className="rounded-full text-[11px]"
                disabled={!newBranch.trim()}
                onClick={() => {
                  void createWorktreeWithSetup(tab.folder.path, newBranch, copySetup, initScript).then((res) => {
                    setNewBranch('');
                    setGitStatusMsg(`Created ${res.worktree.branch}`);
                    refresh();
                    onWorktree(res.worktree);
                  }).catch((e) => setGitStatusMsg(e instanceof Error ? e.message : 'Failed'));
                }}
              >
                Create Worktree
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--muted-foreground)]">
              <Checkbox checked={copySetup} onCheckedChange={setCopySetup} label="Copy local project setup (.env*, .npmrc)" className="gap-2 [&>span>span]:text-xs" />
              <div className="min-w-[200px] flex-1">
                <Input placeholder="Optional init script (e.g. npm install)" value={initScript} onChange={setInitScript} />
              </div>
            </div>
          </div>
          {data.worktrees?.map((worktree) => (
            <WorkspaceButton key={worktree.path} className="content-row git-row" onClick={() => onWorktree(worktree)}>
              <Waypoints size={17} />
              <div className="git-row-details">
                <strong>{worktree.branch}</strong>
                <span title={worktree.path}>{worktree.path}</span>
              </div>
              <ChevronRight size={15} className="content-row-chevron" />
            </WorkspaceButton>
          ))}
        </div>
      ) : (
        <div ref={scrollRef} className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-3">
          {conflicts.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius)] bg-amber-500/12 px-3 py-2 text-[12px]">
              <span>Merge conflicts: {conflicts.join(', ')}</span>
              <Button
                size="sm"
                className="h-6 rounded-full px-2.5 text-[11px]"
                onClick={() => void fetchFileDiff(tab.folder.path, conflicts[0]).then((d) => setActiveDiff({ path: conflicts[0], original: d.original, modified: d.modified }))}
              >
                Resolve
              </Button>
            </div>
          )}

          <div className="flex flex-col gap-2 rounded-[var(--radius)] bg-[var(--surface-inset)] p-3">
            <div className="flex items-center gap-2">
              <div className="flex-1">
                <Input placeholder="Commit message (⌘K)…" value={commitMsg} onChange={setCommitMsg} />
              </div>
              <Button
                variant="ghost"
                size="sm"
                className="rounded-full text-[11px]"
                onClick={() => openGitAi('Generate commit message', `Draft a concise conventional commit message for these changes:\n\`\`\`diff\n${(data.staged || data.unstaged || '').slice(0, 6000)}\n\`\`\``)}
              >
                <Sparkles size={11} /> Generate
              </Button>
              <Button
                size="sm"
                className="rounded-full text-[11px]"
                disabled={!commitMsg.trim()}
                onClick={() => {
                  void gitCommitChanges(tab.folder.path, commitMsg).then(() => {
                    setCommitMsg('');
                    setGitStatusMsg('Committed');
                    refresh();
                  }).catch((e) => setGitStatusMsg(e instanceof Error ? e.message : 'Commit failed'));
                }}
              >
                Commit
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="rounded-full text-[11px]"
                onClick={() => {
                  void gitPushChanges(tab.folder.path)
                    .then(() => setGitStatusMsg('Pushed'))
                    .catch((e) => setGitStatusMsg(e instanceof Error ? e.message : 'Push failed'));
                }}
              >
                Push
              </Button>
            </div>
          </div>

          {changedFiles.length > 0 ? (
            <div className="flex flex-col gap-1">
              {changedFiles.map(({ code, path: relPath }) => (
                <div
                  key={relPath}
                  className="flex items-center justify-between gap-2 rounded-[var(--radius)] px-2.5 py-2 hover:bg-[var(--surface-hover)]"
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setGitMenu({
                      open: true,
                      x: e.clientX,
                      y: e.clientY,
                      items: [
                        { id: 'gd', label: 'Show Diff', shortcut: '⌘D', onSelect: () => void fetchFileDiff(tab.folder.path, relPath).then((d) => setActiveDiff({ path: relPath, original: d.original, modified: d.modified })) },
                        { id: 'gs', label: 'Jump to Source', shortcut: 'F4', onSelect: () => onOpenFile?.(relPath) },
                        { id: 'ga', label: 'Ask Agent to Review Diff', onSelect: () => void fetchFileDiff(tab.folder.path, relPath).then((d) => onAskAgent?.(`Review ${relPath}`, `Review this diff for \`${relPath}\`:\n\`\`\`diff\n${d.unified.slice(0, 6000)}\n\`\`\``)) },
                        { id: 'gc', label: 'Commit This File Only', onSelect: () => commitMsg.trim() ? void gitCommitChanges(tab.folder.path, commitMsg, [relPath]).then(() => { setCommitMsg(''); setGitStatusMsg(`Committed ${relPath}`); refresh(); }) : setGitStatusMsg('Enter a commit message first') },
                        { id: 'gr', label: 'Rollback Changes', shortcut: '⌘⌥Z', danger: true, onSelect: () => void gitRollbackChanges(tab.folder.path, relPath).then(() => { setGitStatusMsg(`Reverted ${relPath}`); refresh(); }) },
                        { id: 'gcp', label: 'Copy Relative Path', shortcut: '⌘⌥⇧C', onSelect: () => void navigator.clipboard?.writeText(relPath) },
                      ],
                    });
                  }}
                >
                  <WorkspaceButton
                    type="button"
                    onClick={() => void fetchFileDiff(tab.folder.path, relPath).then((d) => setActiveDiff({ path: relPath, original: d.original, modified: d.modified }))}
                    className="flex min-w-0 items-center gap-2 font-mono text-[12px]"
                  >
                    <span className={`w-5 shrink-0 text-[10.5px] font-semibold ${code.includes('A') || code.includes('?') ? 'text-emerald-400' : code.includes('D') ? 'text-rose-400' : 'text-amber-400'}`}>
                      {code}
                    </span>
                    <span className="truncate">{relPath}</span>
                  </WorkspaceButton>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button variant="ghost" size="sm" className="h-6 rounded-full px-2 text-[11px]" onClick={() => onOpenFile?.(relPath)}>
                      Source
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-6 rounded-full px-2 text-[11px]"
                      onClick={() => void gitRollbackChanges(tab.folder.path, relPath).then(() => { setGitStatusMsg(`Reverted ${relPath}`); refresh(); })}
                    >
                      Rollback
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="view-empty py-8">
              <GitBranch size={22} strokeWidth={1.5} />
              <p>No local changes</p>
            </div>
          )}

          <div className="mt-2 flex flex-wrap items-center gap-2 rounded-[var(--radius)] bg-[var(--surface-inset)] p-2.5">
            <span className="text-[11px] text-[var(--muted-foreground)]">Compare files</span>
            <div className="flex-1 min-w-[140px]"><Input placeholder="File A path" value={compareA} onChange={setCompareA} /></div>
            <div className="flex-1 min-w-[140px]"><Input placeholder="File B path" value={compareB} onChange={setCompareB} /></div>
            <Button
              variant="ghost"
              size="sm"
              className="rounded-full text-[11px]"
              disabled={!compareA.trim() || !compareB.trim()}
              onClick={() => {
                void fetchCompareFiles(tab.folder.path, compareA.trim(), compareB.trim()).then((r) =>
                  setActiveDiff({ path: r.pathB, original: r.original, modified: r.modified, title: `${r.pathA} ↔ ${r.pathB}` }),
                );
              }}
            >
              Compare
            </Button>
          </div>
        </div>
      )}
      <EditorContextMenu
        open={gitMenu.open}
        x={gitMenu.x}
        y={gitMenu.y}
        items={gitMenu.items}
        onClose={() => setGitMenu((p) => ({ ...p, open: false }))}
      />
      <AiSidePopover
        request={gitAiPopover}
        dark={dark}
        onClose={() => setGitAiPopover(null)}
        onOpenInSession={(title, prompt) => onAskAgent?.(title, prompt)}
      />
    </div>
  );
}

function RepositoryOverview({ tab }: { tab: RepositoryTab }) {
  const { data, error, refresh } = useRepository<ReadmeResult>(tab.folder.path, 'readme');
  const scrollRef = useRef<HTMLDivElement>(null);
  useScrollMemory(scrollRef, `swe-repo-readme-scroll-${tab.folder.path}`, Boolean(data?.found && data?.content));

  if (!data) return <div className="content-view"><Loading error={error} /></div>;
  if (!data.found || !data.content) {
    return (
      <div className="content-view">
        <div className="view-empty overview-empty">
          <FolderOpen size={28} strokeWidth={1.5} aria-hidden />
          <h2>{tab.folder.name}</h2>
        </div>
      </div>
    );
  }
  return (
    <div className="content-view">
      <header className="content-heading">
        <div className="source-breadcrumb">
          <BookOpen size={15} />
          <span className="source-breadcrumb-file">{data.name ?? 'README.md'}</span>
          <span className="source-breadcrumb-path" title={tab.folder.displayPath}>{tab.folder.displayPath}</span>
        </div>
        <Button type="button" variant="ghost" size="icon" className="size-7 text-muted-foreground hover:text-foreground" title="Refresh" aria-label="Refresh" onClick={refresh}>
          <RefreshCw size={14} strokeWidth={1.75} />
        </Button>
      </header>
      <div ref={scrollRef} className="readme-scroll">
        <Suspense fallback={<Loading />}>
          <MarkdownView content={data.content} root={tab.folder.path} />
        </Suspense>
      </div>
    </div>
  );
}

export default function RepositoryContent({
  controlRef,
  tab,
  dark,
  focusFileLine,
  roots,
  onNavigateLocation,
  onWorktree,
  onAskAgent,
  onAttachNote,
}: {
  controlRef?: Ref<RepositoryContentHandle>;
  tab: RepositoryTab;
  dark: boolean;
  focusFileLine?: { path: string; line: number; nonce: number } | null;
  roots?: { path: string; name: string }[];
  onNavigateLocation?: (loc: SemanticLocation) => void;
  onWorktree: (worktree: Worktree) => void;
  onAskAgent?: (title: string, prompt: string) => void;
  onAttachNote?: (note: AgentCodeNote) => void;
}) {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  if (tab.activeFile !== null) {
    const key = `${tab.folder.path}:${tab.activeFile}`;
    return (
      <FilePreview
        key={key}
        controlRef={controlRef}
        root={tab.folder.path}
        repoName={tab.folder.name}
        displayPath={tab.folder.displayPath}
        file={tab.activeFile}
        dark={dark}
        draft={drafts[key]}
        focusLine={focusFileLine?.path === tab.activeFile ? focusFileLine : null}
        roots={roots}
        onNavigate={onNavigateLocation}
        onDraftChange={(value) => setDrafts((previous) => ({ ...previous, [key]: value }))}
        onDraftClear={() =>
          setDrafts((previous) => {
            if (!(key in previous)) return previous;
            const next = { ...previous };
            delete next[key];
            return next;
          })
        }
        onAskAgent={onAskAgent}
        onAttachNote={onAttachNote}
      />
    );
  }
  if (tab.view === 'source') return <RepositoryOverview tab={tab} />;
  if (tab.view === 'pull-requests')
    return (
      <div className="content-view">
        <header className="content-heading">
          <div>
            <h2>Pull requests</h2>
            <p>{tab.folder.name}</p>
          </div>
        </header>
        <div className="view-empty">
          <GitPullRequest size={24} strokeWidth={1.5} />
          <p>Review checked-out PR changes in Changes, or open a PR branch in Worktrees.</p>
          <Button variant="ghost" size="sm" className="rounded-full" onClick={() => onAskAgent?.('PR Review', `Review the current branch diff in ${tab.folder.name} and leave inline suggestions.`)}>
            <Sparkles size={13} /> Review with Agent
          </Button>
        </div>
      </div>
    );
  return (
    <GitContent
      tab={tab}
      dark={dark}
      onWorktree={onWorktree}
      onAskAgent={onAskAgent}
      onOpenFile={(path, line) =>
        onNavigateLocation?.({
          repoPath: tab.folder.path,
          repoName: tab.folder.name,
          path,
          name: path.split('/').at(-1) ?? path,
          line: line ?? 1,
          text: '',
          kind: 'reference',
        })
      }
    />
  );
}
