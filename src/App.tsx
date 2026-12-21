import { WorkspaceButton } from '@/components/ui/workspace-button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  FolderOpen,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  PanelBottom,
  PanelLeft,
  PanelRight,
  Sparkles,
  Terminal,
} from 'lucide-react';
import { FileTypeIcon } from '@/components/file-type-icon';
import { ThinkingOrb } from 'thinking-orbs';
import { useScrollMemory } from '@/lib/hooks/use-scroll-memory';
import { ChevronDown, ChevronRight, Code2, FolderKanban as Folder, Moon, Plus, Sun, X } from '@/components/icons';
import type { ProjectFolder } from './FolderPicker';
import AgentSetup from './AgentSetup';
import AgentPanel, { AgentFocusView, SessionList } from './AgentSessions';
import WorktreeNav from './WorktreeNav';
import { useAgentDock } from './AgentDock';
import { SidebarSplitter, useSidebarWidth } from './SidebarDock';
import { useAgentSessions, useSessionSearch } from './agent-session-api';
import { useAgentUsage } from './agent-usage-api';
import { AgentUsageMeter } from '@/components/agents/agent-usage-meter';
import {
  SessionInlineSearchBar,
  SessionSearchTrigger,
} from '@/components/agents/session-search';
import {
  SearchEverywherePopup,
  type SearchEverywhereTab,
  type WorkspaceSearchAction,
} from '@/components/search-everywhere';
import RepositoryContent from './RepositoryContent';
import type { RepositoryContentHandle, Worktree } from './RepositoryContent';
import { EditorContextMenu, type ContextMenuItem } from '@/components/editor-context-menu';
import { gitPushChanges, gitRollbackChanges } from '@/lib/ide-api';
import type { TreeContextAction } from './SourceTree';
import { markNoteAttached, stepNavHistory, type AgentCodeNote } from '@/lib/ide-store';
import { updateChat } from './agent-session-api';
import {
  agentSections,
  agentSetupIcon as AgentSetupIcon,
  loadWorkspace,
  makeRepositoryTab,
  repositoryViews,
  workspaceKey,
} from './workspace';
import type { AgentSection, FileTab, MainTab, RepositoryTab, RepositoryView } from './workspace';

const FolderPicker = lazy(() => import('./FolderPicker'));
const SessionLauncher = lazy(() => import('./SessionLauncher'));

const shortcut = navigator.platform.includes('Mac') ? '⌘K' : 'Ctrl K';

function IconButton({
  label,
  children,
  onClick,
  pressed,
}: {
  label: string;
  children: ReactNode;
  onClick: () => void;
  pressed?: boolean;
}) {
  return (
    <WorkspaceButton
      type="button"
      className="btn-icon"
      title={label}
      aria-label={label}
      aria-pressed={pressed}
      onClick={onClick}
    >
      {children}
    </WorkspaceButton>
  );
}

function TabButton({
  label,
  title,
  icon,
  active,
  onSelect,
  onClose,
  onContextMenu,
}: {
  label: string;
  title?: string;
  icon: ReactNode;
  active: boolean;
  onSelect: () => void;
  onClose?: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active]);
  return (
    <div ref={ref} className={`workspace-tab${active ? ' active' : ''}`} onContextMenu={onContextMenu}>
      <WorkspaceButton
        type="button"
        role="tab"
        aria-selected={active}
        title={title ?? label}
        className="tab-select"
        onClick={onSelect}
      >
        {icon}
        <span>{label}</span>
      </WorkspaceButton>
      {onClose && (
        <WorkspaceButton
          type="button"
          className="tab-close"
          title={`Close ${label}`}
          aria-label={`Close ${label}`}
          onClick={onClose}
        >
          <X size={13} strokeWidth={1.75} />
        </WorkspaceButton>
      )}
    </div>
  );
}

const UI_STATE_KEY = 'swe-ui-state-v1';

interface UiState {
  agentFocused?: boolean;
  leftOpen?: boolean;
  rightOpen?: boolean;
  repositoriesOpen?: boolean;
  agentsOpen?: boolean;
  sessionsOpen?: boolean;
  expandedRepos?: string[];
  expandedWorktrees?: string[];
}

function loadUiState(): UiState {
  try {
    const raw = localStorage.getItem(UI_STATE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as UiState;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export default function App() {
  const [initialUi] = useState(loadUiState);
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'));
  const [leftOpen, setLeftOpen] = useState(() => initialUi.leftOpen ?? window.innerWidth >= 768);
  const [rightOpen, setRightOpen] = useState(() => initialUi.rightOpen ?? window.innerWidth >= 768);
  const [agentFocused, setAgentFocused] = useState(() => initialUi.agentFocused ?? false);
  const sidebarDock = useSidebarWidth();
  const agentDock = useAgentDock(leftOpen, sidebarDock.size);
  const [repositoriesOpen, setRepositoriesOpen] = useState(() => initialUi.repositoriesOpen ?? true);
  const [agentsOpen, setAgentsOpen] = useState(() => initialUi.agentsOpen ?? true);
  const [sessionsOpen, setSessionsOpen] = useState(() => initialUi.sessionsOpen ?? true);
  const [workspace, setWorkspace] = useState(loadWorkspace);
  const [expandedRepos, setExpandedRepos] = useState<string[]>(() => Array.isArray(initialUi.expandedRepos) ? initialUi.expandedRepos : []);
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);
  const [sessionLauncherOpen, setSessionLauncherOpen] = useState(false);
  const [sessionSearchOpen, setSessionSearchOpen] = useState(false);
  const [sessionSearchQuery, setSessionSearchQuery] = useState('');
  const [searchEverywhereOpen, setSearchEverywhereOpen] = useState(false);
  const [searchEverywhereTab, setSearchEverywhereTab] = useState<SearchEverywhereTab>('all');
  const [searchEverywhereQuery, setSearchEverywhereQuery] = useState('');
  const [focusEntry, setFocusEntry] = useState<{ sessionId: string; entryId: string; nonce: number } | null>(null);
  const [focusFileLine, setFocusFileLine] = useState<{ path: string; line: number; nonce: number } | null>(null);
  const repoControlRef = useRef<RepositoryContentHandle>(null);
  const [tabMenu, setTabMenu] = useState<{ open: boolean; x: number; y: number; items: ContextMenuItem[] }>({
    open: false, x: 0, y: 0, items: [],
  });
  const [navScrolling, setNavScrolling] = useState(false);
  const navScrollTimer = useRef<number | undefined>(undefined);
  const editorScrollTimers = useRef(new WeakMap<Element, number>());
  const navRef = useRef<HTMLElement>(null);
  useScrollMemory(navRef, 'swe-nav-scroll', leftOpen);
  const agentSessions = useAgentSessions();
  const sessionSearch = useSessionSearch(
    searchEverywhereOpen ? searchEverywhereQuery : sessionSearchQuery,
    agentSessions.sessions,
    sessionSearchOpen || searchEverywhereOpen,
  );
  const usageSignal = agentSessions.sessions
    .map((session) => `${session.id}:${session.status}:${session.busy ? '1' : '0'}`)
    .join(',');
  const agentUsage = useAgentUsage(usageSignal);
  const [expandedWorktrees, setExpandedWorktrees] = useState<string[]>(() => Array.isArray(initialUi.expandedWorktrees) ? initialUi.expandedWorktrees : []);
  const [pendingRemoveRepo, setPendingRemoveRepo] = useState<ProjectFolder | null>(null);
  const [actionError, setActionError] = useState('');
  const activeTab = workspace.tabs.find((tab) => tab.id === workspace.activeId);
  const currentRepo = activeTab?.type === 'repository' ? activeTab : null;
  const currentRepoRef = useRef(currentRepo);
  currentRepoRef.current = currentRepo;
  const reposRef = useRef(workspace.repositories);
  reposRef.current = workspace.repositories;
  const sessionsRef = useRef(agentSessions);
  sessionsRef.current = agentSessions;

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', dark ? '#0d0d0d' : '#ffffff');
    try {
      localStorage.setItem('swe-theme', dark ? 'dark' : 'light');
    } catch {
      /* Storage is optional. */
    }
  }, [dark]);

  useEffect(() => {
    try {
      localStorage.setItem(workspaceKey, JSON.stringify(workspace));
    } catch {
      /* Storage is optional. */
    }
  }, [workspace]);

  useEffect(() => {
    try {
      localStorage.setItem(UI_STATE_KEY, JSON.stringify({
        agentFocused,
        leftOpen,
        rightOpen,
        repositoriesOpen,
        agentsOpen,
        sessionsOpen,
        expandedRepos,
        expandedWorktrees,
      }));
    } catch {
      /* Storage is optional. */
    }
  }, [agentFocused, leftOpen, rightOpen, repositoriesOpen, agentsOpen, sessionsOpen, expandedRepos, expandedWorktrees]);
  useEffect(() => {
    if (sessionSearchQuery.trim()) setSessionsOpen(true);
  }, [sessionSearchQuery]);

  useEffect(() => {
    let shiftAlone = false;
    let lastShiftUpAt = 0;

    function handleShortcut(event: KeyboardEvent) {
      if (event.isComposing) return;
      if (event.key === 'Shift') {
        shiftAlone = !event.repeat && !event.ctrlKey && !event.metaKey && !event.altKey;
        return;
      }
      shiftAlone = false;
      if (event.ctrlKey && !event.metaKey && event.target instanceof Element && event.target.closest('.terminal-surface')) return;
      const mod = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();
      // Find Action (⌘⇧A / Ctrl+Shift+A)
      if (mod && event.shiftKey && key === 'a') {
        event.preventDefault();
        setSearchEverywhereTab('actions');
        setSearchEverywhereOpen(true);
        return;
      }
      // Go to File (⌘⇧O / Ctrl+Shift+N)
      if ((mod && event.shiftKey && key === 'o') || (event.ctrlKey && event.shiftKey && key === 'n')) {
        event.preventDefault();
        setSearchEverywhereTab('files');
        setSearchEverywhereOpen(true);
        return;
      }
      // Git Push (⌘⇧K / Ctrl+Shift+K)
      if (mod && event.shiftKey && key === 'k') {
        event.preventDefault();
        const repo = currentRepoRef.current;
        if (repo) void gitPushChanges(repo.folder.path).catch(() => {});
        return;
      }
      if (mod && !event.shiftKey && key === 'k') {
        event.preventDefault();
        if (!event.repeat) setFolderPickerOpen((open) => !open);
        return;
      }
      // Go to Symbol (⌘⌥O / Ctrl+Alt+Shift+N)
      if ((mod && event.altKey && key === 'o') || (event.ctrlKey && event.altKey && event.shiftKey && key === 'n')) {
        event.preventDefault();
        setSearchEverywhereTab('symbols');
        setSearchEverywhereOpen(true);
        return;
      }
      // Find in Files (⌘⇧F)
      if (mod && event.shiftKey && key === 'f') {
        event.preventDefault();
        setSearchEverywhereTab('text');
        setSearchEverywhereOpen(true);
        return;
      }
      // Recent Locations (⌘⇧E)
      if (mod && event.shiftKey && key === 'e') {
        event.preventDefault();
        repoControlRef.current?.openRecentLocations();
        return;
      }
      // Back / Forward (⌘[ / ⌘] / Ctrl+Alt+ArrowLeft/Right)
      if ((mod && !event.shiftKey && (event.key === '[' || event.key === ']')) || (event.ctrlKey && event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight'))) {
        const entry = stepNavHistory(event.key === '[' || event.key === 'ArrowLeft' ? -1 : 1);
        if (entry) {
          event.preventDefault();
          const folder: ProjectFolder = { name: entry.repoName, path: entry.repoPath, displayPath: entry.repoPath };
          openSourceFile(folder, entry.repoPath, { name: entry.name, path: entry.path });
          setFocusFileLine((prev) => ({ path: entry.path, line: entry.line, nonce: (prev?.nonce ?? 0) + 1 }));
        }
        return;
      }
      // Problems (⌘6 / Alt+6) & Structure (⌘7 / Alt+7)
      if ((mod || event.altKey) && event.key === '6') {
        event.preventDefault();
        repoControlRef.current?.openDrawer('problems');
        return;
      }
      if ((mod || event.altKey) && event.key === '7') {
        event.preventDefault();
        repoControlRef.current?.openDrawer('structure');
        return;
      }
      // Run (⌃R / Shift+F10), Build (⌘F9 / Ctrl+F9), Debug (⌃D / Shift+F9)
      if ((event.ctrlKey && !event.metaKey && !event.shiftKey && key === 'r') || (event.shiftKey && event.key === 'F10') || (mod && event.key === 'F9')) {
        event.preventDefault();
        repoControlRef.current?.openDrawer('run');
        return;
      }
      if ((event.ctrlKey && !event.metaKey && !event.shiftKey && key === 'd') || (event.shiftKey && event.key === 'F9')) {
        event.preventDefault();
        repoControlRef.current?.openDrawer('debug');
        return;
      }
      // Integrated Terminal (⌥F12)
      if (event.altKey && event.key === 'F12') {
        event.preventDefault();
        const svc = sessionsRef.current;
        const cwd = currentRepoRef.current?.folder.path ?? reposRef.current[0]?.path ?? svc.defaultCwd;
        const term = svc.sessions.find((s) => s.provider === 'terminal' && !s.closed);
        if (term) svc.select(term.id);
        else void svc.create('terminal', cwd);
        setRightOpen(true);
        return;
      }
    }

    function handleKeyUp(event: KeyboardEvent) {
      if (event.key !== 'Shift') return;
      const valid = shiftAlone && !event.ctrlKey && !event.metaKey && !event.altKey;
      shiftAlone = false;
      if (!valid) return;
      const now = performance.now();
      if (now - lastShiftUpAt <= 360) {
        lastShiftUpAt = 0;
        setFolderPickerOpen(false);
        setSessionLauncherOpen(false);
        setSearchEverywhereTab('all');
        setSearchEverywhereOpen((open) => !open);
      } else {
        lastShiftUpAt = now;
      }
    }

    window.addEventListener('keydown', handleShortcut);
    window.addEventListener('keyup', handleKeyUp);
    return () => {
      window.removeEventListener('keydown', handleShortcut);
      window.removeEventListener('keyup', handleKeyUp);
      window.clearTimeout(navScrollTimer.current);
    };
  }, []);

  function openProject() {
    setFolderPickerOpen(true);
  }
  function selectMainTab(id: string) {
    setAgentFocused(false);
    setWorkspace((previous) => ({ ...previous, activeId: id }));
  }

  function closeMainTab(id: string) {
    setWorkspace((previous) => {
      const index = previous.tabs.findIndex((tab) => tab.id === id);
      const tabs = previous.tabs.filter((tab) => tab.id !== id);
      return {
        ...previous,
        tabs,
        activeId:
          previous.activeId === id
            ? (tabs[Math.min(index, tabs.length - 1)]?.id ?? null)
            : previous.activeId,
      };
    });
  }

  function openRepository(
    folder: ProjectFolder,
    view?: RepositoryView,
    repositoryPath = folder.path,
    label = folder.name,
  ) {
    setAgentFocused(false);
    setWorkspace((previous) => {
      const existing = previous.tabs.find((tab) => tab.id === folder.path);
      const tab =
        existing?.type === 'repository'
          ? existing
          : makeRepositoryTab(folder, repositoryPath, label);
      const next = view ? { ...tab, view, activeFile: null } : tab;
      const repositories =
        repositoryPath === folder.path &&
        !previous.repositories.some((repo) => repo.path === folder.path)
          ? [...previous.repositories, folder]
          : previous.repositories;
      const tabs: MainTab[] = existing
        ? previous.tabs.map((item) => (item.id === next.id ? next : item))
        : [...previous.tabs, next];
      return { repositories, tabs, activeId: next.id };
    });
    setRepositoriesOpen(true);
    setFolderPickerOpen(false);
  }

  function forgetRepository(path: string) {
    setWorkspace((previous) => {
      const tabs = previous.tabs.filter(
        (tab) => tab.type !== 'repository' || tab.repositoryPath !== path,
      );
      return {
        repositories: previous.repositories.filter((repo) => repo.path !== path),
        tabs,
        activeId: tabs.some((tab) => tab.id === previous.activeId)
          ? previous.activeId
          : (tabs.at(-1)?.id ?? null),
      };
    });
    setExpandedRepos((previous) => previous.filter((item) => item !== path));
    setExpandedWorktrees((previous) => previous.filter((item) => item !== path));
  }

  function openAgentSetup(section: AgentSection) {
    setAgentFocused(false);
    setWorkspace((previous) => {
      const tab: MainTab = { type: 'agents', id: 'agents', section };
      const tabs = previous.tabs.some((item) => item.id === tab.id)
        ? previous.tabs.map((item) => (item.id === tab.id ? tab : item))
        : [...previous.tabs, tab];
      return { ...previous, tabs, activeId: tab.id };
    });
  }

  function updateRepositoryTab(id: string, update: (tab: RepositoryTab) => RepositoryTab) {
    setWorkspace((previous) => ({
      ...previous,
      tabs: previous.tabs.map((tab) =>
        tab.type === 'repository' && tab.id === id ? update(tab) : tab,
      ),
    }));
  }

  function openSourceFile(folder: ProjectFolder, repositoryPath: string, file: FileTab) {
    setAgentFocused(false);
    setWorkspace((previous) => {
      const existing = previous.tabs.find((tab) => tab.id === folder.path);
      const tab = existing?.type === 'repository' ? existing : makeRepositoryTab(folder, repositoryPath);
      const next: RepositoryTab = {
        ...tab, view: 'source', activeFile: file.path,
        files: tab.files.some((item) => item.path === file.path) ? tab.files : [...tab.files, file],
      };
      return { ...previous, activeId: next.id, tabs: existing ? previous.tabs.map((item) => item.id === next.id ? next : item) : [...previous.tabs, next] };
    });
  }
  function newSession() { setSessionLauncherOpen(true); }
  function selectSession(id: string, entryId?: string) {
    agentSessions.select(id);
    if (!agentFocused) setRightOpen(true);
    if (entryId) {
      setFocusEntry((previous) => ({
        sessionId: id,
        entryId,
        nonce: (previous?.nonce ?? 0) + 1,
      }));
    }
  }
  function closeFile(tab: RepositoryTab, path: string) {
    updateRepositoryTab(tab.id, (previous) => {
      const index = previous.files.findIndex((file) => file.path === path);
      const files = previous.files.filter((file) => file.path !== path);
      return {
        ...previous,
        files,
        activeFile:
          previous.activeFile === path
            ? (files[Math.min(index, files.length - 1)]?.path ?? null)
            : previous.activeFile,
      };
    });
  }

  function openWorktree(tab: RepositoryTab, worktree: Worktree) {
    const parent = workspace.repositories.find((repo) => repo.path === tab.repositoryPath);
    openRepository(
      { name: worktree.name, path: worktree.path, displayPath: worktree.path },
      'source',
      tab.repositoryPath,
      `${parent?.name ?? tab.label} · ${worktree.branch}`,
    );
  }

  const activeView = currentRepo
    ? repositoryViews.find((view) => view.id === currentRepo.view)!
    : null;
  const showRightPanel = rightOpen && !agentFocused;

  const openExpandSessionSearch = () => {
    setSearchEverywhereQuery(sessionSearchQuery);
    setSearchEverywhereTab('sessions');
    setSearchEverywhereOpen(true);
  };

  const handleTreeAction = (repo: ProjectFolder, folder: ProjectFolder, action: TreeContextAction) => {
    if (action.kind === 'find-in-files') {
      setSearchEverywhereTab('text');
      setSearchEverywhereOpen(true);
      return;
    }
    if (action.kind === 'rollback' && !action.isDir) {
      void gitRollbackChanges(folder.path, action.path).catch(() => {});
      return;
    }
    if (action.kind === 'ask-agent' && !action.isDir) {
      void askAgentWithContext(`Ask about ${action.path}`, `Review and explain \`${action.path}\` in repository \`${repo.name}\`.`);
      return;
    }
    if (!action.isDir) {
      openSourceFile(folder, repo.path, { name: action.path.split('/').at(-1) ?? action.path, path: action.path });
      window.setTimeout(() => {
        if (action.kind === 'inspect') repoControlRef.current?.runAction('inspect');
        else if (action.kind === 'diff') repoControlRef.current?.runAction('diff');
        else if (action.kind === 'history') repoControlRef.current?.openDrawer('history');
        else if (action.kind === 'run') repoControlRef.current?.openDrawer('run');
      }, 180);
    } else if (action.kind === 'inspect') {
      repoControlRef.current?.runAction('inspect');
    }
  };

  const askAgentWithContext = async (title: string, prompt: string) => {
    const cwd = currentRepo?.folder.path ?? workspace.repositories[0]?.path ?? agentSessions.defaultCwd;
    const provider = agentSessions.providers.find((p) => p.id !== 'terminal')?.id ?? 'claude';
    await agentSessions.create(provider, cwd, { name: title, initialPrompt: prompt });
    setRightOpen(true);
    setSessionsOpen(true);
  };

  const attachNoteToSession = async (note: AgentCodeNote) => {
    const text = `Code note for \`${note.path}:${note.line}${note.endLine !== note.line ? `-${note.endLine}` : ''}\`:\n${note.note}${note.snippet ? `\n\`\`\`\n${note.snippet}\n\`\`\`` : ''}`;
    setActionError('');
    try {
      const active = agentSessions.active;
      if (active && active.provider !== 'terminal' && active.status === 'running') {
        await updateChat(active.id, 'prompt', { prompt: text });
        markNoteAttached(note.id, active.id);
        setRightOpen(true);
        return;
      }
      const created = await agentSessions.create(
        agentSessions.providers.find((p) => p.id !== 'terminal')?.id ?? 'claude',
        note.repoPath,
        { name: `Note · ${note.path.split('/').at(-1) ?? note.path}`, initialPrompt: text },
      );
      markNoteAttached(note.id, created.id);
      setRightOpen(true);
      setSessionsOpen(true);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not attach the code note.');
    }
  };

  const workspaceActions = useMemo<WorkspaceSearchAction[]>(() => {
    const items: WorkspaceSearchAction[] = [
      {
        id: 'open-repository',
        label: 'Open repository…',
        description: 'Add or switch a workspace repository',
        keywords: ['folder', 'project', 'repo', 'add'],
        hint: shortcut,
        icon: FolderOpen,
        run: () => setFolderPickerOpen(true),
      },
      {
        id: 'new-session',
        label: 'Start new agent session',
        description: 'Launch Claude Code, Codex, Kiro, or Terminal',
        keywords: ['agent', 'chat', 'claude', 'codex', 'kiro', 'terminal'],
        icon: Terminal,
        run: () => setSessionLauncherOpen(true),
      },
      {
        id: 'toggle-agent-focused',
        label: agentFocused ? 'Exit Agent focused mode' : 'Enter Agent focused mode',
        description: 'View multiple active agent sessions side by side',
        keywords: ['focus', 'multi', 'sessions', 'split'],
        icon: Sparkles,
        run: () => setAgentFocused((prev) => !prev),
      },
      {
        id: 'toggle-theme',
        label: dark ? 'Switch to light theme' : 'Switch to dark theme',
        description: 'Appearance',
        keywords: ['theme', 'dark', 'light', 'mode', 'color'],
        icon: dark ? Sun : Moon,
        run: () => setDark((prev) => !prev),
      },
      {
        id: 'toggle-left-nav',
        label: leftOpen ? 'Hide left navigation' : 'Show left navigation',
        description: 'Sidebar',
        keywords: ['sidebar', 'navigation', 'panel', 'left'],
        icon: PanelLeft,
        run: () => setLeftOpen((prev) => !prev),
      },
      {
        id: 'toggle-right-panel',
        label: rightOpen ? 'Hide agent panel' : 'Show agent panel',
        description: 'Agent panel',
        keywords: ['agent', 'panel', 'right', 'dock'],
        icon: PanelRight,
        run: () => setRightOpen((prev) => !prev),
      },
      {
        id: 'toggle-agent-dock',
        label: agentDock.dock === 'right' ? 'Dock agent panel at bottom' : 'Dock agent panel on right',
        description: 'Layout',
        keywords: ['dock', 'layout', 'bottom', 'right'],
        icon: PanelBottom,
        run: () => agentDock.toggle(),
      },
      ...agentSections.map((section) => ({
        id: `agent-setup:${section.id}`,
        label: `Agent setup: ${section.label}`,
        description: 'Configure agent tools & rules',
        keywords: ['agents', 'setup', section.id, section.label.toLowerCase()],
        icon: section.icon,
        run: () => openAgentSetup(section.id),
      })),
      { id: 'ide:find-in-files', label: 'Find in Files…', description: 'Search code across repositories', keywords: ['grep', 'text', 'search'], hint: '⌘⇧F', icon: Code2, run: () => { setSearchEverywhereTab('text'); setSearchEverywhereOpen(true); } },
      { id: 'ide:go-to-file', label: 'Go to File…', description: 'Jump to any file', keywords: ['open', 'file'], hint: '⌘⇧O', icon: Folder, run: () => { setSearchEverywhereTab('files'); setSearchEverywhereOpen(true); } },
      { id: 'ide:go-to-symbol', label: 'Go to Symbol…', description: 'Search classes, functions & types', keywords: ['symbol', 'class', 'fn'], hint: '⌘⌥O', icon: Code2, run: () => { setSearchEverywhereTab('symbols'); setSearchEverywhereOpen(true); } },
      { id: 'ide:recent-locations', label: 'Recent Locations', description: 'Revisit recently viewed snippets', keywords: ['recent', 'history'], hint: '⌘⇧E', icon: Code2, run: () => repoControlRef.current?.openRecentLocations() },
      { id: 'ide:structural-search', label: 'Structural Search…', description: 'Search using $VAR AST patterns', keywords: ['pattern', 'structural'], icon: Code2, run: () => repoControlRef.current?.openStructuralSearch() },
      { id: 'ide:problems', label: 'Problems Panel', description: 'View inline and project inspections', keywords: ['errors', 'warnings', 'lint'], hint: '⌘6', icon: Code2, run: () => repoControlRef.current?.openDrawer('problems') },
      { id: 'ide:inspect-code', label: 'Inspect Code (Project)', description: 'Run deterministic static inspections', keywords: ['analyze', 'audit'], icon: Code2, run: () => repoControlRef.current?.runAction('inspect') },
      { id: 'ide:structure', label: 'Structure Window', description: 'File classes, methods & outline', keywords: ['outline', 'symbols'], hint: '⌘7', icon: Code2, run: () => repoControlRef.current?.openDrawer('structure') },
      { id: 'ide:run', label: 'Run / Tests Panel', description: 'Run scripts, builds, tests & view stack traces', keywords: ['test', 'build', 'maven', 'gradle', 'npm', 'pytest'], hint: '⌃R', icon: Terminal, run: () => repoControlRef.current?.openDrawer('run') },
      { id: 'ide:debug', label: 'Debug Panel', description: 'Breakpoints, watches, evaluate expression', keywords: ['breakpoint', 'watch', 'eval'], hint: '⌃D', icon: Code2, run: () => repoControlRef.current?.openDrawer('debug') },
      { id: 'ide:terminal', label: 'Integrated Terminal', description: 'Open shell terminal in repository', keywords: ['shell', 'bash', 'zsh'], hint: '⌥F12', icon: Terminal, run: () => { const cwd = currentRepo?.folder.path ?? workspace.repositories[0]?.path ?? agentSessions.defaultCwd; void agentSessions.create('terminal', cwd); setRightOpen(true); } },
      { id: 'ide:notes', label: 'Agent Notes', description: 'View anchored code notes for agents', keywords: ['note', 'anchor', 'feedback'], icon: Sparkles, run: () => repoControlRef.current?.openDrawer('notes') },
      { id: 'ide:add-note', label: 'Add Note for Agent', description: 'Anchor feedback to current code selection', keywords: ['note', 'comment'], hint: '⌥⇧K', icon: Sparkles, run: () => repoControlRef.current?.openAddNote() },
      { id: 'ide:blame', label: 'Annotate with Git Blame', description: 'Show author & date inline in gutter', keywords: ['git', 'blame', 'annotate'], icon: GitCommitHorizontal, run: () => repoControlRef.current?.runAction('blame') },
      { id: 'ide:history', label: 'Show File & Local History', description: 'Commits & local snapshots', keywords: ['history', 'local'], icon: GitCommitHorizontal, run: () => repoControlRef.current?.openDrawer('history') },
      { id: 'ide:diff', label: 'Show Diff', description: 'Compare working file with HEAD', keywords: ['diff', 'compare'], hint: '⌘D', icon: GitBranch, run: () => repoControlRef.current?.runAction('diff') },
      { id: 'ide:ai-diff', label: 'AI Diff Review', description: 'Accept or discard AI-proposed changes', keywords: ['ai', 'diff'], icon: Sparkles, run: () => repoControlRef.current?.openDrawer('ai-diff') },
      { id: 'ide:split-right', label: 'Split Editor Right', description: 'Toggle side-by-side split editor', keywords: ['split', 'vertical'], icon: PanelRight, run: () => repoControlRef.current?.runAction('split-right') },
      { id: 'ide:split-down', label: 'Split Editor Down', description: 'Toggle top/bottom split editor', keywords: ['split', 'horizontal'], icon: PanelBottom, run: () => repoControlRef.current?.runAction('split-down') },
      { id: 'ide:reformat', label: 'Reformat Code', description: 'Format active file', keywords: ['format', 'prettier'], hint: '⌘⌥L', icon: Code2, run: () => repoControlRef.current?.runAction('reformat') },
      { id: 'ide:fold-all', label: 'Fold All', description: 'Collapse all code regions', keywords: ['fold', 'collapse'], icon: Code2, run: () => repoControlRef.current?.runAction('fold-all') },
      { id: 'ide:unfold-all', label: 'Unfold All', description: 'Expand all code regions', keywords: ['unfold', 'expand'], icon: Code2, run: () => repoControlRef.current?.runAction('unfold-all') },
      { id: 'ide:deps', label: 'Dependency & Data Flow Analysis', description: 'Inspect imports, dependents & variable flow', keywords: ['flow', 'deps', 'imports'], icon: Code2, run: () => repoControlRef.current?.openDrawer('deps') },
    ];

    if (currentRepo) {
      items.push(
        {
          id: 'repo-view:source',
          label: `${currentRepo.label}: Overview`,
          description: 'Repository README',
          keywords: ['overview', 'readme', currentRepo.label],
          icon: Folder,
          run: () => updateRepositoryTab(currentRepo.id, (tab) => ({ ...tab, view: 'source', activeFile: null })),
        },
        {
          id: 'repo-view:changes',
          label: `${currentRepo.label}: Changes`,
          description: 'Git status and diff',
          keywords: ['git', 'diff', 'changes', currentRepo.label],
          icon: GitBranch,
          run: () => updateRepositoryTab(currentRepo.id, (tab) => ({ ...tab, view: 'changes', activeFile: null })),
        },
        {
          id: 'repo-view:commits',
          label: `${currentRepo.label}: Commits`,
          description: 'Git commit history',
          keywords: ['git', 'history', 'commits', currentRepo.label],
          icon: GitCommitHorizontal,
          run: () => updateRepositoryTab(currentRepo.id, (tab) => ({ ...tab, view: 'commits', activeFile: null })),
        },
        {
          id: 'repo-view:pull-requests',
          label: `${currentRepo.label}: Pull requests`,
          description: 'Repository PRs',
          keywords: ['pr', 'pull requests', currentRepo.label],
          icon: GitPullRequest,
          run: () => updateRepositoryTab(currentRepo.id, (tab) => ({ ...tab, view: 'pull-requests', activeFile: null })),
        },
      );
    }
    return items;
  }, [agentDock, agentFocused, currentRepo, dark, leftOpen, rightOpen]);

  const themeToggle = (
    <IconButton
      label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
      onClick={() => setDark(!dark)}
    >
      {dark ? <Moon size={17} strokeWidth={1.75} /> : <Sun size={17} strokeWidth={1.75} />}
    </IconButton>
  );

  const agentFocusedButton = (
    <WorkspaceButton
      aria-label={agentFocused ? 'Exit agent focused mode' : 'Agent focused mode'}
      title={agentFocused ? 'Exit agent focused mode' : 'Agent focused mode'}
      aria-pressed={agentFocused}
      className={`inline-flex h-8 shrink-0 items-center gap-2 rounded-full border-0 px-3 text-[12px] font-medium transition-colors ${
        agentFocused
          ? 'bg-foreground/[0.14] text-foreground'
          : 'bg-foreground/[0.06] text-muted-foreground hover:bg-foreground/[0.11] hover:text-foreground'
      }`}
      onClick={() => setAgentFocused(!agentFocused)}
    >
      <ThinkingOrb
        state={agentFocused ? 'working' : 'listening'}
        size={20}
        theme={dark ? 'dark' : 'light'}
        speed={agentFocused ? 1 : 0.75}
        aria-hidden="true"
        className="shrink-0"
      />
      <span className="whitespace-nowrap">Agent focused</span>
    </WorkspaceButton>
  );

  return (
    <div className={`workspace${leftOpen ? ' has-left' : ''}${showRightPanel ? ` dock-${agentDock.dock}` : ''}`}
      style={{
        ['--agent-panel-size' as string]: `${agentDock.size}px`,
        ['--sidebar-size' as string]: `${sidebarDock.size}px`,
      }}>
      {folderPickerOpen && (
        <Suspense>
          <FolderPicker
            onClose={() => setFolderPickerOpen(false)}
            onSelect={(folder) => openRepository(folder, 'source')}
          />
        </Suspense>
      )}
      {sessionLauncherOpen && (
        <Suspense>
          <SessionLauncher
            providers={agentSessions.providers}
            repositories={workspace.repositories}
            cwd={currentRepo?.folder.path ?? workspace.repositories[0]?.path ?? agentSessions.defaultCwd}
            onClose={() => setSessionLauncherOpen(false)}
            onLaunch={async (provider, cwd) => {
              await agentSessions.create(provider, cwd);
              setSessionLauncherOpen(false);
              setRightOpen(true);
              setSessionsOpen(true);
            }}
          />
        </Suspense>
      )}
      {leftOpen && (
        <aside className="surface-panel sidebar" aria-label="Workspace navigation">
          <SidebarSplitter layout={sidebarDock} />
          <div className="brand-row">
            <div className="brand" aria-label="SWE Workspace">
              <div className="brand-mark">
                <Code2 size={19} strokeWidth={2} />
              </div>
              <span>SWE Workspace</span>
            </div>
            <IconButton label="Hide navigation" onClick={() => setLeftOpen(false)}>
              <PanelLeft size={16} />
            </IconButton>
          </div>
          <nav
            ref={navRef}
            className={`navigation workspace-navigation${navScrolling ? ' is-scrolling' : ''}`}
            onScroll={() => {
              if (!navScrolling) setNavScrolling(true);
              window.clearTimeout(navScrollTimer.current);
              navScrollTimer.current = window.setTimeout(() => setNavScrolling(false), 800);
            }}
          >
            <div className="nav-group agents-group">
              <div className="group-row">
                <WorkspaceButton
                  className="group-toggle"
                  aria-expanded={agentsOpen}
                  onClick={() => setAgentsOpen(!agentsOpen)}
                >
                  {agentsOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />} Agents
                </WorkspaceButton>
              </div>
              {agentsOpen &&
                agentSections.map(({ id, label, icon: Icon }) => (
                  <WorkspaceButton
                    key={id}
                    className={`nav-item nav-child${activeTab?.type === 'agents' && activeTab.section === id ? ' active' : ''}`}
                    onClick={() => openAgentSetup(id)}
                  >
                    <Icon size={15} strokeWidth={1.75} />
                    {label}
                  </WorkspaceButton>
                ))}
            </div>
            <div className="nav-group repositories-group">
              <div className="group-row">
                <WorkspaceButton
                  className="group-toggle"
                  aria-expanded={repositoriesOpen}
                  onClick={() => setRepositoriesOpen(!repositoriesOpen)}
                >
                  {repositoriesOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}{' '}
                  Repositories
                </WorkspaceButton>
                <IconButton label="Add repository" onClick={openProject}>
                  <Plus size={15} />
                </IconButton>
              </div>
              {repositoriesOpen && (
                <div className="repository-list">
                  {workspace.repositories.length ? (
                    workspace.repositories.map((repo) => {
                      const expanded = expandedRepos.includes(repo.path);
                      const worktreesExpanded = expandedWorktrees.includes(repo.path);
                      const isActive = !agentFocused && currentRepo?.repositoryPath === repo.path;
                      const childItemVisible =
                        expanded && (currentRepo?.view !== 'source' || worktreesExpanded);
                      return (
                        <div className="repository-nav" key={repo.path}>
                          <div className={`repository-row${isActive && !childItemVisible ? ' current' : ''}`}>
                            <WorkspaceButton
                              className="repo-disclosure"
                              aria-label={`${expanded ? 'Collapse' : 'Expand'} ${repo.name}`}
                              aria-expanded={expanded}
                              onClick={() =>
                                setExpandedRepos((old) =>
                                  expanded
                                    ? old.filter((path) => path !== repo.path)
                                    : [...old, repo.path],
                                )
                              }
                            >
                              {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                            </WorkspaceButton>
                            <WorkspaceButton
                              className="repo-name"
                              title={repo.displayPath}
                              onClick={() => openRepository(repo)}
                            >
                              <Folder size={16} strokeWidth={1.75} />
                              <span>{repo.name}</span>
                            </WorkspaceButton>
                            <WorkspaceButton
                              className="repo-remove"
                              title="Remove from workspace"
                              aria-label={`Remove ${repo.name} from workspace`}
                              onClick={() => setPendingRemoveRepo(repo)}
                            >
                              <X size={13} strokeWidth={1.75} />
                            </WorkspaceButton>
                          </div>
                          {expanded && (
                            <div className="repository-children">
                              {repositoryViews.filter(({ id }) => id !== 'source' && id !== 'worktrees').map(({ id, label, icon: Icon }) => (
                                <WorkspaceButton key={id} className={`nav-item repo-child${isActive && currentRepo.view === id && currentRepo.activeFile === null ? ' active' : ''}`} onClick={() => isActive ? updateRepositoryTab(currentRepo.id, (tab) => ({ ...tab, view: id, activeFile: null })) : openRepository(repo, id)}><Icon size={15} strokeWidth={1.75} />{label}</WorkspaceButton>
                              ))}
                              <WorktreeNav
                                repo={repo}
                                activePath={
                                  isActive && (currentRepo.view === 'source' || currentRepo.activeFile !== null)
                                    ? currentRepo.folder.path
                                    : null
                                }
                                activeFile={isActive ? currentRepo.activeFile : null}
                                expanded={worktreesExpanded}
                                onToggle={() =>
                                  setExpandedWorktrees((previous) =>
                                    previous.includes(repo.path)
                                      ? previous.filter((path) => path !== repo.path)
                                      : [...previous, repo.path],
                                  )
                                }
                                onSelect={(worktree, isLocal) =>
                                  openRepository(
                                    { name: worktree.name, path: worktree.path, displayPath: worktree.path },
                                    'source',
                                    repo.path,
                                    isLocal ? repo.name : `${repo.name} · ${worktree.branch}`,
                                  )
                                }
                                onFile={(folder, file) => openSourceFile(folder, repo.path, file)}
                                onTreeAction={(folder, action) => handleTreeAction(repo, folder, action)}
                              />
                            </div>
                          )}
                        </div>
                      );
                    })
                  ) : (
                    <p className="nav-empty">No repositories</p>
                  )}
                </div>
              )}
            </div>
            <div className="nav-group sessions-group">
              <div className="group-row">
                {sessionSearchOpen ? (
                  <SessionInlineSearchBar
                    expanded={sessionSearchOpen}
                    query={sessionSearchQuery}
                    loading={sessionSearch.loading}
                    onQueryChange={setSessionSearchQuery}
                    onClose={() => {
                      setSessionSearchQuery('');
                      setSessionSearchOpen(false);
                    }}
                    onExpandPopup={openExpandSessionSearch}
                    onSubmitTop={() => {
                      const top = sessionSearch.hits[0];
                      if (top) selectSession(top.session.id, top.matches[0]?.entryId);
                    }}
                  />
                ) : (
                  <WorkspaceButton
                    className="group-toggle"
                    aria-expanded={sessionsOpen}
                    onClick={() => setSessionsOpen(!sessionsOpen)}
                  >
                    {sessionsOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />} Agent
                    sessions
                  </WorkspaceButton>
                )}
                <div className="group-row-actions">
                  <SessionSearchTrigger
                    expanded={sessionSearchOpen}
                    onExpand={() => setSessionSearchOpen(true)}
                  />
                  <IconButton label="Start new agent session" onClick={newSession}>
                    <Plus size={15} />
                  </IconButton>
                </div>
              </div>
              {sessionsOpen && (
                <SessionList
                  sessions={agentSessions.sessions}
                  active={rightOpen || agentFocused ? agentSessions.active : null}
                  onSelect={selectSession}
                  onRename={agentSessions.rename}
                  onRemove={agentSessions.remove}
                  searchQuery={sessionSearchOpen ? sessionSearchQuery : ''}
                  searchHits={sessionSearchOpen ? sessionSearch.hits : undefined}
                  onClearSearch={() => setSessionSearchQuery('')}
                  onOpenSearchPopup={openExpandSessionSearch}
                />
              )}
            </div>
          </nav>
          <div className="sidebar-bottom">
            <WorkspaceButton
              className="primary-button full-width"
              onClick={openProject}
              aria-keyshortcuts="Meta+K Control+K"
            >
              <FolderOpen size={16} strokeWidth={1.8} /> Open repository{' '}
              <kbd className="workspace-action-key" aria-hidden>
                {shortcut}
              </kbd>
            </WorkspaceButton>
          </div>
        </aside>
      )}
      <main className="main-area">
        <header className="workspace-header">
          {!leftOpen && (
            <IconButton label="Show navigation" onClick={() => setLeftOpen(true)}>
              <PanelLeft size={17} />
            </IconButton>
          )}
          <div className="main-tab-bar" role="tablist" aria-label="Open workspace tabs">
            {workspace.tabs.length ? (
              workspace.tabs.map((tab) => (
                <TabButton
                  key={tab.id}
                  label={tab.type === 'agents' ? 'Agent setup' : tab.label}
                  title={tab.type === 'repository' ? tab.folder.displayPath : undefined}
                  icon={tab.type === 'agents' ? <AgentSetupIcon size={15} /> : <Folder size={15} />}
                  active={tab.id === workspace.activeId}
                  onSelect={() => selectMainTab(tab.id)}
                  onClose={() => closeMainTab(tab.id)}
                />
              ))
            ) : (
              <span className="tab-placeholder">Workspace</span>
            )}
          </div>
          <div className="toolbar">
            {themeToggle}
            {!agentFocused && (
              <IconButton
                label={showRightPanel ? 'Hide agent panel' : 'Show agent panel'}
                pressed={showRightPanel}
                onClick={() => setRightOpen(!rightOpen)}
              >
                <PanelRight size={17} strokeWidth={1.75} />
              </IconButton>
            )}
            {agentFocusedButton}
            {(!showRightPanel || agentDock.dock !== 'right') && agentUsage.agents.length > 0 && (
              <div className="usage-toolbar" aria-label="Configured agent usage">
                {agentUsage.agents.map((agent) => (
                  <AgentUsageMeter
                    key={agent.provider}
                    agent={agent}
                    refreshing={agentUsage.refreshing}
                    onRefresh={agentUsage.refresh}
                  />
                ))}
              </div>
            )}
          </div>
        </header>
        <section
          className={agentFocused ? 'editor agent-focus-shell' : 'surface-panel editor'}
          aria-label={agentFocused ? 'Agent focus workspace' : 'Editor workspace'}
          onScrollCapture={(event) => {
            const target = event.target;
            if (!(target instanceof HTMLElement) || target.dataset.restoringScroll) return;
            target.classList.add('is-scrolling');
            const prev = editorScrollTimers.current.get(target);
            if (prev !== undefined) window.clearTimeout(prev);
            const timer = window.setTimeout(() => {
              target.classList.remove('is-scrolling');
              editorScrollTimers.current.delete(target);
            }, 800);
            editorScrollTimers.current.set(target, timer);
          }}
        >
          {agentFocused ? (
            <AgentFocusView
              sessions={agentSessions}
              dark={dark}
              focusEntry={focusEntry}
              onNew={newSession}
              onExit={() => setAgentFocused(false)}
            />
          ) : currentRepo && activeView ? (
            <>
              <div
                className="child-tab-bar"
                role="tablist"
                aria-label={`${currentRepo.label} file tabs`}
              >
                <TabButton
                  label={currentRepo.view === 'source' ? 'Overview' : activeView.label}
                  icon={<activeView.icon size={14} />}
                  active={currentRepo.activeFile === null}
                  onSelect={() =>
                    updateRepositoryTab(currentRepo.id, (tab) => ({ ...tab, activeFile: null }))
                  }
                />
                {currentRepo.files.map((file) => (
                  <TabButton
                    key={file.path}
                    label={file.name}
                    title={file.path}
                    icon={<FileTypeIcon name={file.name} size={14} />}
                    active={currentRepo.activeFile === file.path}
                    onSelect={() =>
                      updateRepositoryTab(currentRepo.id, (tab) => ({
                        ...tab,
                        activeFile: file.path,
                      }))
                    }
                    onClose={() => closeFile(currentRepo, file.path)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setTabMenu({
                        open: true,
                        x: e.clientX,
                        y: e.clientY,
                        items: [
                          { id: 't-sr', label: 'Split Right', onSelect: () => { updateRepositoryTab(currentRepo.id, (tab) => ({ ...tab, activeFile: file.path })); window.setTimeout(() => repoControlRef.current?.runAction('split-right'), 80); } },
                          { id: 't-sd', label: 'Split Down', onSelect: () => { updateRepositoryTab(currentRepo.id, (tab) => ({ ...tab, activeFile: file.path })); window.setTimeout(() => repoControlRef.current?.runAction('split-down'), 80); } },
                          { id: 't-sep1', label: '', separator: true },
                          { id: 't-diff', label: 'Show Diff', shortcut: '⌘D', onSelect: () => { updateRepositoryTab(currentRepo.id, (tab) => ({ ...tab, activeFile: file.path })); window.setTimeout(() => repoControlRef.current?.runAction('diff'), 80); } },
                          { id: 't-hist', label: 'Show History', onSelect: () => { updateRepositoryTab(currentRepo.id, (tab) => ({ ...tab, activeFile: file.path })); window.setTimeout(() => repoControlRef.current?.openDrawer('history'), 80); } },
                          { id: 't-cp', label: 'Copy Relative Path', shortcut: '⌘⌥⇧C', onSelect: () => void navigator.clipboard?.writeText(file.path) },
                          { id: 't-sep2', label: '', separator: true },
                          { id: 't-cl', label: 'Close Tab', onSelect: () => closeFile(currentRepo, file.path) },
                        ],
                      });
                    }}
                  />
                ))}
              </div>
              <RepositoryContent
                controlRef={repoControlRef}
                tab={currentRepo}
                dark={dark}
                focusFileLine={currentRepo.activeFile && focusFileLine?.path === currentRepo.activeFile ? focusFileLine : null}
                roots={workspace.repositories.map((repo) => ({ path: repo.path, name: repo.name }))}
                onNavigateLocation={(loc) => {
                  const matchedRepo = workspace.repositories.find((r) => r.path === loc.repoPath);
                  const isCurrentWorktree = currentRepo.folder.path === loc.repoPath;
                  const folder: ProjectFolder = isCurrentWorktree
                    ? currentRepo.folder
                    : matchedRepo ?? {
                        name: loc.repoName,
                        path: loc.repoPath,
                        displayPath: loc.repoPath,
                      };
                  openSourceFile(
                    folder,
                    isCurrentWorktree ? currentRepo.repositoryPath : (matchedRepo?.path ?? loc.repoPath),
                    { name: loc.name, path: loc.path },
                  );
                  setFocusFileLine((previous) => ({
                    path: loc.path,
                    line: loc.line,
                    nonce: (previous?.nonce ?? 0) + 1,
                  }));
                }}
                onWorktree={(worktree) => openWorktree(currentRepo, worktree)}
                onAskAgent={(title, prompt) => void askAgentWithContext(title, prompt)}
                onAttachNote={(note) => void attachNoteToSession(note)}
              />
              {actionError && <p className="session-error" role="alert">{actionError}</p>}
            </>
          ) : activeTab?.type === 'agents' ? (
            <AgentSetup
              section={activeTab.section}
              providers={agentSessions.providers}
              projectPath={[...workspace.tabs].reverse().find((tab): tab is RepositoryTab => tab.type === 'repository')?.folder.path ?? workspace.repositories[0]?.path}
              onOpenAccounts={() => openAgentSetup('accounts')}
              onCreateSkillSession={async (provider, name, initialPrompt) => {
                const targetCwd = [...workspace.tabs].reverse().find((tab): tab is RepositoryTab => tab.type === 'repository')?.folder.path
                  ?? workspace.repositories[0]?.path
                  ?? agentSessions.defaultCwd;
                await agentSessions.create(provider, targetCwd, { name, initialPrompt });
                setRightOpen(true);
                setSessionsOpen(true);
              }}
            />
          ) : (
            <div className="editor-body">
              <div className="empty-state">
                <FolderOpen className="empty-icon" size={30} strokeWidth={1.5} aria-hidden />
                <h1>Your workspace</h1>
                <p>Open a repository to get started.</p>
                <WorkspaceButton
                  className="primary-button editor-action"
                  onClick={openProject}
                  aria-keyshortcuts="Meta+K Control+K"
                >
                  Open repository{' '}
                  <kbd className="workspace-action-key" aria-hidden>
                    {shortcut}
                  </kbd>
                </WorkspaceButton>
              </div>
            </div>
          )}
        </section>
      </main>
      {showRightPanel && agentDock.dock === 'right' ? (
        <div className="right-column">
          <header className="right-header">
            {agentUsage.agents.length > 0 && (
              <div className="usage-toolbar" aria-label="Configured agent usage">
                {agentUsage.agents.map((agent) => (
                  <AgentUsageMeter
                    key={agent.provider}
                    agent={agent}
                    refreshing={agentUsage.refreshing}
                    onRefresh={agentUsage.refresh}
                  />
                ))}
              </div>
            )}
          </header>
          <AgentPanel
            sessions={agentSessions}
            dark={dark}
            focusEntry={focusEntry}
            layout={agentDock}
            onNew={newSession}
            onHide={() => setRightOpen(false)}
          />
        </div>
      ) : (
        showRightPanel && (
          <AgentPanel
            sessions={agentSessions}
            dark={dark}
            focusEntry={focusEntry}
            layout={agentDock}
            onNew={newSession}
            onHide={() => setRightOpen(false)}
          />
        )
      )}
      <SearchEverywherePopup
        open={searchEverywhereOpen}
        onOpenChange={setSearchEverywhereOpen}
        tab={searchEverywhereTab}
        onTabChange={setSearchEverywhereTab}
        query={searchEverywhereQuery}
        onQueryChange={setSearchEverywhereQuery}
        dark={dark}
        repositories={workspace.repositories}
        currentRepo={currentRepo}
        sessionHits={sessionSearch.hits}
        sessions={agentSessions.sessions}
        sessionSearchLoading={sessionSearch.loading}
        actions={workspaceActions}
        onSelectSession={(sessionId, entryId) => selectSession(sessionId, entryId)}
        onSelectFile={(repoPath, repoName, file, line) => {
          const folder: ProjectFolder = workspace.repositories.find((r) => r.path === repoPath)
            ?? { name: repoName, path: repoPath, displayPath: repoPath };
          openSourceFile(folder, repoPath, file);
          if (line) {
            setFocusFileLine((previous) => ({
              path: file.path,
              line,
              nonce: (previous?.nonce ?? 0) + 1,
            }));
          }
        }}
        onSelectRepo={(repo, view) => openRepository(repo, view)}
        onSelectWorktree={(wt) =>
          openRepository(
            { name: wt.name, path: wt.path, displayPath: wt.path },
            'source',
            wt.repoPath,
            `${wt.repoName} · ${wt.branch}`,
          )
        }
        onNewSession={newSession}
      />
      <EditorContextMenu
        open={tabMenu.open}
        x={tabMenu.x}
        y={tabMenu.y}
        items={tabMenu.items}
        onClose={() => setTabMenu((p) => ({ ...p, open: false }))}
      />
      {pendingRemoveRepo && (
        <ConfirmDialog
          title="Remove repository?"
          icon={<Folder size={17} />}
          description={`Remove “${pendingRemoveRepo.name}” from your workspace? Files on disk will not be deleted.`}
          confirmLabel="Remove"
          onConfirm={() => {
            forgetRepository(pendingRemoveRepo.path);
            setPendingRemoveRepo(null);
          }}
          onClose={() => setPendingRemoveRepo(null)}
        />
      )}
    </div>
  );
}
