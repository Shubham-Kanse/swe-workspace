"use client";
import { WorkspaceButton } from '@/components/ui/workspace-button';

import { AnimatePresence, LayoutGroup, motion, useReducedMotion } from "motion/react";
import {
  AlignLeft,
  Eye,
  FolderGit2,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  Minimize2,
  Plus,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import {
  type ComponentType,
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import type { AgentSession, SessionSearchHit, SessionSearchMatch } from "@/agent-session-api";
import {
  fetchRepositoryFile,
  rawRepositoryFileUrl,
  searchRepositories,
  type RepoFileHit,
  type RepoFilePreview,
  type RepoTextHit,
  type RepoWorktreeHit,
  type WorkspaceSymbolHit,
} from "@/repository-api";
import type { ProjectFolder } from "@/FolderPicker";
import type { FileTab, RepositoryTab, RepositoryView } from "@/workspace";
import { formatMatchRole, HighlightText } from "@/components/agents/session-search";
import { SymbolKindIcon } from "@/components/code-semantic-bar";
import { describeFileType, FileTypeIcon, formatFileSize } from "@/components/file-type-icon";
import { Button } from "@/components/motion/button";
import { Input } from "@/components/motion/input";
import { Loader } from "@/components/motion/loader";
import { Tooltip } from "@/components/motion/tooltip";
import { Tabs, TabsList, TabsTrigger } from "@/components/motion/tabs";
import { ProviderLogo } from "@/components/provider-logo";
import { EASE_OUT } from "@/lib/ease";
import { useFocusTrap } from "@/lib/hooks/use-focus-trap";
import { useRowCursor } from "@/lib/hooks/use-row-cursor";
import { useTouchCapable } from "@/lib/hooks/use-touch-capable";
import { PresenceGate } from "@/lib/presence-gate";
import { useScrollLock } from "@/lib/scroll-lock";
import { cn } from "@/lib/utils";

const MarkdownView = lazy(() => import("@/MarkdownView"));
const CodePreview = lazy(() =>
  import("@/CodeEditor").then((module) => ({ default: module.CodePreview })),
);

export type SearchEverywhereTab =
  | "all"
  | "sessions"
  | "files"
  | "symbols"
  | "repos"
  | "text"
  | "actions";

export interface WorkspaceSearchAction {
  id: string;
  label: string;
  description?: string;
  keywords?: string[];
  hint?: string;
  icon: ComponentType<{ size?: number; strokeWidth?: number; className?: string }>;
  run: () => void;
}

const RECENT_EVERYWHERE_KEY = "swe-search-everywhere-recent-v1";
const RECENT_LIMIT = 6;
const PANEL_IN = { duration: 0.18, ease: EASE_OUT } as const;
const PANEL_OUT = { duration: 0.14, ease: EASE_OUT } as const;
const HIGHLIGHT = { duration: 0.15, ease: EASE_OUT } as const;
const DROP_PX = 8;

const KEY_CAP =
  "inline-flex h-4.5 min-w-4.5 items-center justify-center rounded bg-foreground/[0.06] px-1 font-sans text-[10.5px] text-muted-foreground";

const TABS: { id: SearchEverywhereTab; label: string }[] = [
  { id: "all", label: "All" },
  { id: "sessions", label: "Sessions" },
  { id: "files", label: "Files" },
  { id: "symbols", label: "Symbols" },
  { id: "repos", label: "Repos" },
  { id: "text", label: "Text" },
  { id: "actions", label: "Actions" },
];

const folderName = (path: string) => path.split("/").filter(Boolean).at(-1) ?? path;

function readRecent(): string[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(RECENT_EVERYWHERE_KEY) ?? "[]");
    return Array.isArray(raw)
      ? raw.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      : [];
  } catch {
    return [];
  }
}

function writeRecent(items: string[]) {
  try {
    if (items.length) localStorage.setItem(RECENT_EVERYWHERE_KEY, JSON.stringify(items));
    else localStorage.removeItem(RECENT_EVERYWHERE_KEY);
  } catch {
    // Storage is optional.
  }
}

type SearchRow =
  | {
      id: string;
      group: string;
      kind: "session";
      session: AgentSession;
      snippet?: string;
      matchCount: number;
    }
  | {
      id: string;
      group: string;
      kind: "message";
      session: AgentSession;
      match: SessionSearchMatch;
    }
  | {
      id: string;
      group: string;
      kind: "file";
      hit: RepoFileHit;
    }
  | {
      id: string;
      group: string;
      kind: "symbol";
      hit: WorkspaceSymbolHit;
    }
  | {
      id: string;
      group: string;
      kind: "text";
      hit: RepoTextHit;
    }
  | {
      id: string;
      group: string;
      kind: "repo";
      repo: ProjectFolder;
      view?: RepositoryView;
      subtitle: string;
    }
  | {
      id: string;
      group: string;
      kind: "worktree";
      worktree: RepoWorktreeHit;
    }
  | {
      id: string;
      group: string;
      kind: "action";
      action: WorkspaceSearchAction;
    };

function scoreAction(action: WorkspaceSearchAction, tokens: string[], qLower: string): number {
  const labelLower = action.label.toLowerCase();
  const extraLower = [action.description, ...(action.keywords ?? [])]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  if (!tokens.length) return 100;
  if (!tokens.every((token) => labelLower.includes(token) || extraLower.includes(token))) return 0;
  if (labelLower === qLower) return 10_000;
  if (labelLower.startsWith(qLower)) return 4_000;
  if (tokens.every((token) => labelLower.includes(token))) return 2_000;
  return 600;
}

function SessionStatusIndicator({ session }: { session: AgentSession }) {
  const working = session.status === "stopping" || (session.status === "running" && Boolean(session.busy));
  if (working) {
    return (
      <Loader
        variant="comet"
        size={12}
        speed={session.status === "stopping" ? 0.7 : 1.1}
        className="shrink-0 text-foreground"
      />
    );
  }
  return (
    <span className="inline-flex size-3 shrink-0 items-center justify-center">
      <span
        className={cn(
          "block size-1.5 rounded-full",
          session.status === "running" ? "bg-foreground/75" : "bg-muted-foreground/40",
        )}
      />
    </span>
  );
}

function TypedFilePreview({
  root,
  preview,
  targetLine,
  renderMarkdown,
  dark,
}: {
  root: string;
  preview: RepoFilePreview;
  targetLine?: number;
  renderMarkdown: boolean;
  dark: boolean;
}) {
  const rawUrl = rawRepositoryFileUrl(root, preview.path);

  if (preview.kind === "pdf") {
    return (
      <iframe
        src={rawUrl}
        title={preview.name}
        className="h-[220px] w-full border-0 bg-transparent"
      />
    );
  }

  if (preview.kind === "image" && preview.dataUrl) {
    return (
      <div className="flex h-[200px] items-center justify-center p-3">
        <img
          src={preview.dataUrl}
          alt={preview.name}
          className="max-h-full max-w-full rounded-lg object-contain"
        />
      </div>
    );
  }

  if (preview.kind === "audio") {
    return (
      <div className="flex h-[150px] flex-col items-center justify-center gap-2.5 px-4">
        <FileTypeIcon name={preview.name} size={22} className="text-muted-foreground" />
        <audio controls src={rawUrl} className="w-full max-w-sm" />
      </div>
    );
  }

  if (preview.kind === "video") {
    return (
      <div className="flex h-[200px] items-center justify-center p-3">
        <video controls src={rawUrl} className="max-h-full max-w-full rounded-lg" />
      </div>
    );
  }

  if (preview.kind === "binary") {
    return (
      <div className="flex h-[150px] flex-col items-center justify-center gap-1.5 px-4 text-center">
        <FileTypeIcon name={preview.name} size={22} className="text-muted-foreground" />
        <p className="text-[12.5px] font-medium text-foreground">{preview.name}</p>
        <span className="text-[11px] text-muted-foreground">
          {describeFileType(preview.name)}
          {preview.size ? ` · ${formatFileSize(preview.size)}` : ""}
        </span>
      </div>
    );
  }

  if (renderMarkdown && /\.(md|mdx|markdown)$/i.test(preview.name)) {
    const fileDir = preview.path.includes("/")
      ? preview.path.slice(0, preview.path.lastIndexOf("/"))
      : undefined;
    return (
      <div className="h-[200px] overflow-y-auto px-4 py-3 text-[12.5px] scrollbar-hide">
        <Suspense
          fallback={
            <div className="flex h-full items-center justify-center">
              <Loader variant="comet" size={13} />
            </div>
          }
        >
          <MarkdownView content={preview.content ?? ""} root={root} basePath={fileDir} />
        </Suspense>
      </div>
    );
  }

  return (
    <div className="h-[205px] min-w-0 overflow-hidden">
      <Suspense
        fallback={
          <div className="flex h-full items-center justify-center">
            <Loader variant="comet" size={13} />
          </div>
        }
      >
        <CodePreview
          filename={preview.path}
          value={preview.content ?? ""}
          dark={dark}
          highlightLine={targetLine}
          className="h-full w-full min-w-0 overflow-hidden"
        />
      </Suspense>
    </div>
  );
}

export function SearchEverywherePopup({
  open,
  onOpenChange,
  tab,
  onTabChange,
  query,
  onQueryChange,
  dark,
  repositories,
  currentRepo,
  sessionHits,
  sessions,
  sessionSearchLoading,
  actions,
  onSelectSession,
  onSelectFile,
  onSelectRepo,
  onSelectWorktree,
  onNewSession,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tab: SearchEverywhereTab;
  onTabChange: (tab: SearchEverywhereTab) => void;
  query: string;
  onQueryChange: (query: string) => void;
  dark: boolean;
  repositories: ProjectFolder[];
  currentRepo: RepositoryTab | null;
  sessionHits: SessionSearchHit[];
  sessions: AgentSession[];
  sessionSearchLoading: boolean;
  actions: WorkspaceSearchAction[];
  onSelectSession: (sessionId: string, entryId?: string) => void;
  onSelectFile: (repoPath: string, repoName: string, file: FileTab, line?: number) => void;
  onSelectRepo: (repo: ProjectFolder, view?: RepositoryView) => void;
  onSelectWorktree: (worktree: RepoWorktreeHit) => void;
  onNewSession: () => void;
}) {
  const [mounted, setMounted] = useState(false);
  const [includeIgnored, setIncludeIgnored] = useState(false);
  const [useRegex, setUseRegex] = useState(false);
  const [currentRepoOnly, setCurrentRepoOnly] = useState(false);
  const [showPreview, setShowPreview] = useState(() => window.innerWidth >= 640);
  const [recentQueries, setRecentQueries] = useState<string[]>(() =>
    open ? readRecent() : [],
  );
  const [repoResult, setRepoResult] = useState<{
    files: RepoFileHit[];
    text: RepoTextHit[];
    worktrees: RepoWorktreeHit[];
    symbols: WorkspaceSymbolHit[];
  }>({ files: [], text: [], worktrees: [], symbols: [] });
  const [repoLoading, setRepoLoading] = useState(false);
  const [previewState, setPreviewState] = useState<{
    key: string;
    loading: boolean;
    data?: RepoFilePreview;
    error?: string;
  } | null>(null);

  const previewCache = useRef(new Map<string, RepoFilePreview>());
  const uid = useId();
  const reduce = useReducedMotion() ?? false;
  const canTouch = useTouchCapable();
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef(new Map<string, HTMLButtonElement>());

  useEffect(() => setMounted(true), []);

  const close = useCallback(() => onOpenChange(false), [onOpenChange]);
  useFocusTrap(open && mounted, panelRef, { onEscape: close });
  useScrollLock(open);

  useEffect(() => {
    if (!open) return;
    setRecentQueries(readRecent());
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const effectiveRepoOnly = currentRepoOnly && Boolean(currentRepo);
  const searchRoots = useMemo(() => {
    if (effectiveRepoOnly && currentRepo) {
      return [{ path: currentRepo.folder.path, name: currentRepo.label }];
    }
    const list: { path: string; name: string }[] = repositories.map((repo) => ({
      path: repo.path,
      name: repo.name,
    }));
    if (currentRepo && !list.some((item) => item.path === currentRepo.folder.path)) {
      list.unshift({ path: currentRepo.folder.path, name: currentRepo.label });
    }
    return list;
  }, [currentRepo, effectiveRepoOnly, repositories]);

  const trimmed = query.trim();
  const queryLower = trimmed.toLowerCase();
  const tokens = useMemo(
    () => [...new Set(queryLower.split(/\s+/).filter(Boolean))].slice(0, 6),
    [queryLower],
  );

  const needRepoApi =
    open &&
    searchRoots.length > 0 &&
    (tab === "all" || tab === "files" || tab === "symbols" || tab === "repos" || tab === "text");

  const repoRootsKey = searchRoots.map((r) => r.path).join("|");

  useEffect(() => {
    if (!needRepoApi) {
      setRepoLoading(false);
      return;
    }
    const mode =
      tab === "files"
        ? "files"
        : tab === "text"
          ? "text"
          : tab === "repos"
            ? "repos"
            : tab === "symbols"
              ? "symbols"
              : "all";
    const controller = new AbortController();
    setRepoLoading(true);
    const delay = trimmed ? 90 : 0;
    const timer = window.setTimeout(() => {
      void searchRepositories(searchRoots, trimmed, mode, includeIgnored, controller.signal, useRegex)
        .then((data) => {
          if (!controller.signal.aborted) {
            setRepoResult({
              files: data.files,
              text: data.text,
              worktrees: data.worktrees,
              symbols: data.symbols ?? [],
            });
            setRepoLoading(false);
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) setRepoLoading(false);
        });
    }, delay);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [includeIgnored, needRepoApi, repoRootsKey, tab, trimmed, useRegex]);

  const suggestionChips = useMemo(() => {
    if (trimmed) return [] as { label: string; value: string; isRecent?: boolean }[];
    const chips: { label: string; value: string; isRecent?: boolean }[] = [];
    const seen = new Set<string>();
    for (const q of recentQueries) {
      const k = q.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      chips.push({ label: q, value: q, isRecent: true });
    }
    for (const repo of repositories) {
      if (!seen.has(repo.name.toLowerCase())) {
        seen.add(repo.name.toLowerCase());
        chips.push({ label: repo.name, value: repo.name });
      }
      if (chips.length >= 6) break;
    }
    for (const session of sessions) {
      if (chips.length >= 6) break;
      if (session.label && !seen.has(session.label.toLowerCase())) {
        seen.add(session.label.toLowerCase());
        chips.push({ label: session.label, value: session.label });
      }
    }
    return chips.slice(0, 6);
  }, [recentQueries, repositories, sessions, trimmed]);

  const grouped = useMemo(() => {
    const sections: [string, SearchRow[]][] = [];

    const wantSessions = tab === "all" || tab === "sessions";
    const wantMessages = tab === "all" || tab === "sessions" || tab === "text";
    const wantFiles = tab === "all" || tab === "files";
    const wantSymbols = (tab === "all" && Boolean(trimmed)) || tab === "symbols";
    const wantRepos = tab === "all" || tab === "repos";
    const wantText = tab === "all" || tab === "text";
    const wantActions = tab === "all" || tab === "actions";

    if (wantSessions) {
      const maxSessions = tab === "all" ? (trimmed ? 6 : 4) : 40;
      const filteredSessionHits = effectiveRepoOnly && currentRepo
        ? sessionHits.filter(
            (hit) =>
              hit.session.cwd === currentRepo.folder.path ||
              hit.session.repoName === currentRepo.folder.name,
          )
        : sessionHits;

      const sessionRows: SearchRow[] = filteredSessionHits
        .filter((hit) => !trimmed || hit.matchedTitle || tab === "sessions")
        .slice(0, maxSessions)
        .map((hit) => ({
          id: `session:${hit.session.id}`,
          group: trimmed ? "Sessions" : "Recent sessions",
          kind: "session",
          session: hit.session,
          snippet: hit.matches[0]?.snippet ?? hit.latestSnippet,
          matchCount: hit.matchCount,
        }));
      if (sessionRows.length) {
        sections.push([trimmed ? "Sessions" : "Recent sessions", sessionRows]);
      }
    }

    if (wantMessages && trimmed) {
      const filteredSessionHits = effectiveRepoOnly && currentRepo
        ? sessionHits.filter(
            (hit) =>
              hit.session.cwd === currentRepo.folder.path ||
              hit.session.repoName === currentRepo.folder.name,
          )
        : sessionHits;
      const msgRows: SearchRow[] = [];
      const limit = tab === "all" ? 8 : 30;
      for (const hit of filteredSessionHits) {
        for (let idx = 0; idx < hit.matches.length; idx += 1) {
          const match = hit.matches[idx];
          msgRows.push({
            id: `msg:${hit.session.id}:${match.entryId ?? idx}:${idx}`,
            group: "Conversations",
            kind: "message",
            session: hit.session,
            match,
          });
          if (msgRows.length >= limit) break;
        }
        if (msgRows.length >= limit) break;
      }
      if (msgRows.length) sections.push(["Conversations", msgRows]);
    }

    if (wantFiles) {
      const limit = tab === "all" ? (trimmed ? 8 : 5) : 45;
      const fileRows: SearchRow[] = repoResult.files.slice(0, limit).map((hit) => ({
        id: `file:${hit.repoPath}:${hit.path}`,
        group: "Files",
        kind: "file",
        hit,
      }));
      if (fileRows.length) {
        sections.push([trimmed ? "Files" : "Suggested files", fileRows]);
      }
    }

    if (wantSymbols) {
      const limit = tab === "all" ? 6 : 45;
      const symbolRows: SearchRow[] = repoResult.symbols.slice(0, limit).map((hit) => ({
        id: `sym:${hit.repoPath}:${hit.path}:${hit.line}:${hit.name}`,
        group: "Symbols",
        kind: "symbol",
        hit,
      }));
      if (symbolRows.length) {
        sections.push(["Symbols", symbolRows]);
      }
    }

    if (wantText && trimmed) {
      const limit = tab === "all" ? 8 : 45;
      const textRows: SearchRow[] = repoResult.text.slice(0, limit).map((hit) => ({
        id: `text:${hit.repoPath}:${hit.path}:${hit.line}`,
        group: "Text in files",
        kind: "text",
        hit,
      }));
      if (textRows.length) sections.push(["Text in files", textRows]);
    }

    if (wantRepos) {
      const repoRows: SearchRow[] = [];
      const visibleRepos = effectiveRepoOnly && currentRepo
        ? repositories.filter((repo) => repo.path === currentRepo.folder.path)
        : repositories;

      for (const repo of visibleRepos) {
        const matchStr = `${repo.name} ${repo.displayPath}`.toLowerCase();
        if (!tokens.length || tokens.every((token) => matchStr.includes(token))) {
          repoRows.push({
            id: `repo:${repo.path}`,
            group: "Repositories",
            kind: "repo",
            repo,
            subtitle: repo.displayPath,
          });
        }
        if (tab === "repos" && trimmed) {
          const subViews: { id: RepositoryView; label: string }[] = [
            { id: "changes", label: "Changes" },
            { id: "commits", label: "Commits" },
            { id: "pull-requests", label: "Pull requests" },
          ];
          for (const view of subViews) {
            const viewStr = `${repo.name} ${view.label}`.toLowerCase();
            if (tokens.every((token) => viewStr.includes(token))) {
              repoRows.push({
                id: `repo-view:${repo.path}:${view.id}`,
                group: "Repositories",
                kind: "repo",
                repo,
                view: view.id,
                subtitle: `${repo.name} · ${view.label}`,
              });
            }
          }
        }
      }

      const worktreeRows: SearchRow[] = [];
      for (const wt of repoResult.worktrees) {
        const matchStr = `${wt.branch} ${wt.name} ${wt.repoName} ${wt.path}`.toLowerCase();
        if (!tokens.length || tokens.every((token) => matchStr.includes(token))) {
          worktreeRows.push({
            id: `wt:${wt.path}`,
            group: "Worktrees",
            kind: "worktree",
            worktree: wt,
          });
        }
      }

      const maxRepos = tab === "all" ? 5 : 30;
      const combined = [...repoRows, ...worktreeRows].slice(0, maxRepos);
      if (combined.length) sections.push(["Repositories & worktrees", combined]);
    }

    if (wantActions) {
      const scored = actions
        .map((action) => ({ action, score: scoreAction(action, tokens, queryLower) }))
        .filter((item) => item.score > 0)
        .sort((a, b) => b.score - a.score);
      const limit = tab === "all" ? (trimmed ? 5 : 4) : 40;
      const actionRows: SearchRow[] = scored.slice(0, limit).map(({ action }) => ({
        id: `action:${action.id}`,
        group: "Actions",
        kind: "action",
        action,
      }));
      if (actionRows.length) sections.push(["Actions", actionRows]);
    }

    return sections;
  }, [
    actions,
    currentRepo,
    effectiveRepoOnly,
    queryLower,
    repoResult.files,
    repoResult.symbols,
    repoResult.text,
    repoResult.worktrees,
    repositories,
    sessionHits,
    tab,
    tokens,
    trimmed,
  ]);

  const rows = useMemo(() => grouped.flatMap(([, list]) => list), [grouped]);
  const { activeIndex: active, moveTo, moveActive } = useRowCursor(
    rows,
    `${trimmed}:${tab}:${effectiveRepoOnly}:${includeIgnored}`,
  );
  const activeRow = rows[active] ?? null;

  useEffect(() => {
    if (!open || rows.length === 0 || !activeRow) return;
    rowRefs.current.get(activeRow.id)?.scrollIntoView({ block: "nearest" });
  }, [activeRow, open, rows.length]);

  const previewTarget = useMemo(() => {
    if (!open || !showPreview || !activeRow) return null;
    if (activeRow.kind === "file") {
      return {
        key: `${activeRow.hit.repoPath}:${activeRow.hit.path}`,
        root: activeRow.hit.repoPath,
        path: activeRow.hit.path,
        line: undefined as number | undefined,
      };
    }
    if (activeRow.kind === "text" || activeRow.kind === "symbol") {
      return {
        key: `${activeRow.hit.repoPath}:${activeRow.hit.path}`,
        root: activeRow.hit.repoPath,
        path: activeRow.hit.path,
        line: activeRow.hit.line,
      };
    }
    return null;
  }, [activeRow, open, showPreview]);

  useEffect(() => {
    if (!previewTarget) {
      setPreviewState(null);
      return;
    }
    const cached = previewCache.current.get(previewTarget.key);
    if (cached) {
      setPreviewState({ key: previewTarget.key, loading: false, data: cached });
      return;
    }
    const controller = new AbortController();
    setPreviewState({ key: previewTarget.key, loading: true });
    const timer = window.setTimeout(() => {
      void fetchRepositoryFile(previewTarget.root, previewTarget.path, controller.signal)
        .then((data) => {
          if (controller.signal.aborted) return;
          if (previewCache.current.size > 40) previewCache.current.clear();
          previewCache.current.set(previewTarget.key, data);
          setPreviewState({ key: previewTarget.key, loading: false, data });
        })
        .catch((err) => {
          if (!controller.signal.aborted) {
            setPreviewState({
              key: previewTarget.key,
              loading: false,
              error: err instanceof Error ? err.message : "Preview unavailable.",
            });
          }
        });
    }, 60);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [previewTarget?.key, previewTarget?.path, previewTarget?.root]);

  const recordRecent = useCallback(() => {
    if (!trimmed) return;
    const next = [trimmed, ...readRecent().filter((item) => item !== trimmed)].slice(
      0,
      RECENT_LIMIT,
    );
    writeRecent(next);
    setRecentQueries(next);
  }, [trimmed]);

  const selectRow = useCallback(
    (row: SearchRow) => {
      recordRecent();
      switch (row.kind) {
        case "session":
          onSelectSession(row.session.id);
          break;
        case "message":
          onSelectSession(row.session.id, row.match.entryId);
          break;
        case "file":
          onSelectFile(row.hit.repoPath, row.hit.repoName, {
            name: row.hit.name,
            path: row.hit.path,
          });
          break;
        case "text":
          onSelectFile(
            row.hit.repoPath,
            row.hit.repoName,
            { name: row.hit.name, path: row.hit.path },
            row.hit.line,
          );
          break;
        case "symbol":
          onSelectFile(
            row.hit.repoPath,
            row.hit.repoName,
            { name: row.hit.fileName, path: row.hit.path },
            row.hit.line,
          );
          break;
        case "repo":
          onSelectRepo(row.repo, row.view);
          break;
        case "worktree":
          onSelectWorktree(row.worktree);
          break;
        case "action":
          row.action.run();
          break;
      }
      close();
    },
    [
      close,
      onSelectFile,
      onSelectRepo,
      onSelectSession,
      onSelectWorktree,
      recordRecent,
    ],
  );

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.defaultPrevented) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveActive(1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      moveActive(-1);
    } else if (event.key === "Enter") {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (event.target !== inputRef.current) return;
      event.preventDefault();
      const chosen = rows[active];
      if (chosen) selectRow(chosen);
    }
  };

  if (!mounted) return null;

  const loading = sessionSearchLoading || repoLoading;
  const placeholderByTab: Record<SearchEverywhereTab, string> = {
    all: "Search everything…",
    sessions: "Search agent sessions and conversations…",
    files: "Search files across repositories…",
    symbols: "Search classes, functions, interfaces, types…",
    repos: "Search repositories, branches, and worktrees…",
    text: "Search text inside files and conversations…",
    actions: "Search workspace actions and agent setup…",
  };

  function rowIcon(row: SearchRow): ReactNode {
    switch (row.kind) {
      case "session":
      case "message":
        return <ProviderLogo provider={row.session.provider} size={14} />;
      case "file":
        return <FileTypeIcon name={row.hit.name} size={14} className="shrink-0 text-muted-foreground" />;
      case "symbol":
        return <SymbolKindIcon kind={row.hit.symbolKind} size={14} className="text-muted-foreground" />;
      case "text":
        return <AlignLeft className="size-3.5 shrink-0 text-muted-foreground" />;
      case "repo":
        return row.view === "changes" ? (
          <GitBranch className="size-3.5 shrink-0 text-muted-foreground" />
        ) : row.view === "commits" ? (
          <GitCommitHorizontal className="size-3.5 shrink-0 text-muted-foreground" />
        ) : row.view === "pull-requests" ? (
          <GitPullRequest className="size-3.5 shrink-0 text-muted-foreground" />
        ) : (
          <FolderGit2 className="size-3.5 shrink-0 text-muted-foreground" />
        );
      case "worktree":
        return <GitBranch className="size-3.5 shrink-0 text-muted-foreground" />;
      case "action": {
        const Icon = row.action.icon;
        return <Icon className="size-3.5 shrink-0 text-muted-foreground" />;
      }
    }
  }

  function renderPreviewPane() {
    if (!showPreview || !activeRow) return null;

    if (activeRow.kind === "file" || activeRow.kind === "text" || activeRow.kind === "symbol") {
      const targetPath = activeRow.hit.path;
      const repoPath = activeRow.hit.repoPath;
      const repoLabel = activeRow.hit.repoName;
      const targetLine = activeRow.kind === "file" ? undefined : activeRow.hit.line;
      return (
        <div className="flex flex-col bg-foreground/[0.03]">
          {previewState?.loading ? (
            <div className="flex h-[180px] items-center justify-center gap-2 text-xs text-muted-foreground">
              <Loader variant="comet" size={13} />
              <span>Loading preview…</span>
            </div>
          ) : previewState?.error ? (
            <div className="flex h-[140px] items-center justify-center px-4 text-xs text-muted-foreground">
              {previewState.error}
            </div>
          ) : previewState?.data ? (
            <TypedFilePreview
              root={repoPath}
              preview={previewState.data}
              targetLine={targetLine}
              renderMarkdown={activeRow.kind === "file"}
              dark={dark}
            />
          ) : null}
          <div className="flex items-center justify-between gap-3 px-4 py-1.5 text-[11px] text-muted-foreground/80">
            <span className="min-w-0 truncate font-mono">{targetPath}</span>
            <span className="shrink-0">{repoLabel}</span>
          </div>
        </div>
      );
    }

    if (activeRow.kind === "session" || activeRow.kind === "message") {
      const s = activeRow.session;
      const text = activeRow.kind === "message" ? activeRow.match.snippet : activeRow.snippet;
      return (
        <div className="flex flex-col gap-1.5 bg-foreground/[0.03] px-4 py-3">
          <div className="flex items-center gap-2 text-xs">
            <ProviderLogo provider={s.provider} size={13} />
            <span className="font-medium text-foreground">{s.name || folderName(s.cwd)}</span>
            <span className="text-muted-foreground">
              {s.label}
              {s.worktree ? ` · worktree/${s.worktree}` : ""}
            </span>
          </div>
          <p className="line-clamp-3 text-[12px] leading-relaxed text-muted-foreground">
            {text ? (trimmed ? <HighlightText text={text} query={trimmed} /> : text) : s.cwd}
          </p>
        </div>
      );
    }

    return (
      <div className="flex items-center justify-between gap-3 bg-foreground/[0.03] px-4 py-2.5 text-[12px] text-muted-foreground">
        <span className="truncate">
          {activeRow.kind === "repo"
            ? activeRow.subtitle
            : activeRow.kind === "worktree"
              ? activeRow.worktree.path
              : activeRow.action.description || activeRow.action.label}
        </span>
        {activeRow.kind === "action" && activeRow.action.hint ? (
          <kbd className={KEY_CAP}>{activeRow.action.hint}</kbd>
        ) : null}
      </div>
    );
  }

  return createPortal(
    <AnimatePresence initial={false}>
      {open ? (
        <PresenceGate key="search-everywhere-backdrop">
          {({ gate }) => (
            <motion.div
              aria-hidden="true"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0, transition: PANEL_OUT }}
              transition={PANEL_IN}
              {...gate}
              onClick={close}
              className="pointer-events-auto fixed inset-0 z-[100] bg-black/25 dark:bg-black/50"
            />
          )}
        </PresenceGate>
      ) : null}

      {open ? (
        <PresenceGate key="search-everywhere-panel">
          {({ isPresent, gate }) => (
            <div
              inert={!isPresent}
              className="pointer-events-none fixed inset-0 z-[100] flex items-center justify-center p-4"
            >
              <motion.div
                ref={panelRef}
                tabIndex={-1}
                role="dialog"
                aria-modal="true"
                aria-label="Search everywhere"
                initial={{ opacity: 0, y: reduce ? 0 : -DROP_PX }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: reduce ? 0 : -DROP_PX, transition: PANEL_OUT }}
                transition={PANEL_IN}
                {...gate}
                onKeyDown={onKeyDown}
                className="pointer-events-auto flex max-h-[84vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border-0 bg-popover text-popover-foreground shadow-[var(--shadow-float)] outline-none"
              >
                {/* Minimal borderless filter tabs + scope pills */}
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 pt-2.5 pb-1">
                  <Tabs<SearchEverywhereTab>
                    value={tab}
                    onValueChange={onTabChange}
                    className="min-w-0 max-w-full"
                  >
                    <TabsList aria-label="Search scope" className="gap-0.5 bg-transparent p-0">
                      {TABS.map((item) => (
                        <TabsTrigger
                          key={item.id}
                          value={item.id}
                          onClick={(event) => { if (event.detail > 0) inputRef.current?.focus(); }}
                          className="px-2.5 py-1 text-[12px]"
                        >
                          {item.label}
                        </TabsTrigger>
                      ))}
                    </TabsList>
                  </Tabs>

                  <div className="flex items-center gap-1">
                    {currentRepo ? (
                      <WorkspaceButton
                        type="button"
                        onClick={() => {
                          setCurrentRepoOnly((prev) => !prev);
                          inputRef.current?.focus();
                        }}
                        aria-pressed={currentRepoOnly}
                        className={cn(
                          "rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors",
                          currentRepoOnly
                            ? "bg-foreground/[0.08] text-foreground"
                            : "text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground",
                        )}
                      >
                        {currentRepo.label} only
                      </WorkspaceButton>
                    ) : null}
                    {(tab === "text" || tab === "all") && (
                      <WorkspaceButton
                        type="button"
                        title="Regex search"
                        onClick={() => {
                          setUseRegex((prev) => !prev);
                          inputRef.current?.focus();
                        }}
                        aria-pressed={useRegex}
                        className={cn(
                          "rounded-full px-2 py-1 font-mono text-[11px] font-medium transition-colors",
                          useRegex
                            ? "bg-foreground/[0.12] text-foreground"
                            : "text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground",
                        )}
                      >
                        .*
                      </WorkspaceButton>
                    )}
                    <WorkspaceButton
                      type="button"
                      onClick={() => {
                        setIncludeIgnored((prev) => !prev);
                        inputRef.current?.focus();
                      }}
                      aria-pressed={includeIgnored}
                      className={cn(
                        "rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors",
                        includeIgnored
                          ? "bg-foreground/[0.08] text-foreground"
                          : "text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground",
                      )}
                    >
                      Include ignored
                    </WorkspaceButton>
                    <Tooltip content={showPreview ? "Hide preview" : "Show preview"} side="top">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className={cn(
                          "size-7 rounded-full border-0",
                          showPreview ? "text-foreground" : "text-muted-foreground",
                        )}
                        aria-label={showPreview ? "Hide preview" : "Show preview"}
                        aria-pressed={showPreview}
                        onClick={() => setShowPreview((prev) => !prev)}
                      >
                        <Eye className="size-3.5" />
                      </Button>
                    </Tooltip>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-7 rounded-full border-0 text-muted-foreground hover:text-foreground"
                      aria-label="Close search"
                      onClick={close}
                    >
                      <Minimize2 className="size-3.5" />
                    </Button>
                  </div>
                </div>

                {/* Borderless search input */}
                <div className="flex items-center gap-2.5 px-4">
                  {loading ? (
                    <Loader variant="comet" size={14} className="shrink-0 text-muted-foreground" />
                  ) : (
                    <Search aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                  )}
                  <Input
                    ref={inputRef}
                    value={query}
                    onChange={onQueryChange}
                    placeholder={placeholderByTab[tab]}
                    role="combobox"
                    aria-expanded="true"
                    aria-controls={`${uid}-list`}
                    aria-activedescendant={rows[active] ? `${uid}-opt-${active}` : undefined}
                    aria-autocomplete="list"
                    spellCheck={false}
                    autoComplete="off"
                    className="min-w-0 flex-1 gap-0"
                    classNames={{
                      field: "h-11 min-h-0 rounded-none border-0 bg-transparent p-0 ring-0 shadow-none",
                      input: cn(
                        "h-full border-0 bg-transparent px-0 text-sm text-foreground placeholder:text-muted-foreground outline-none shadow-none",
                        canTouch && "text-base",
                      ),
                    }}
                  />
                  {query ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-6 rounded-full border-0 text-muted-foreground hover:text-foreground"
                      onClick={() => {
                        onQueryChange("");
                        inputRef.current?.focus();
                      }}
                      aria-label="Clear query"
                    >
                      <X className="size-3.5" />
                    </Button>
                  ) : null}
                </div>

                {/* Quick suggestion chips when empty */}
                {suggestionChips.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 px-4 pb-2" aria-label="Suggestions">
                    {suggestionChips.map((chip) => (
                      <WorkspaceButton
                        key={chip.label}
                        type="button"
                        onClick={() => {
                          onQueryChange(chip.value);
                          inputRef.current?.focus();
                        }}
                        className="inline-flex items-center gap-1 rounded-full bg-foreground/[0.05] px-2.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-foreground/[0.09] hover:text-foreground"
                      >
                        {chip.isRecent ? (
                          <Search className="size-2.5 opacity-60" />
                        ) : (
                          <Sparkles className="size-2.5 opacity-60" />
                        )}
                        <span>{chip.label}</span>
                      </WorkspaceButton>
                    ))}
                  </div>
                )}

                {/* Results list */}
                <div
                  id={`${uid}-list`}
                  role="listbox"
                  aria-label="Search results"
                  className={cn(
                    "scrollbar-hide min-h-[150px] overflow-y-auto overscroll-contain px-2 pb-2",
                    showPreview && activeRow ? "max-h-[230px]" : "max-h-[420px]",
                  )}
                >
                  {rows.length === 0 ? (
                    <div className="flex h-36 flex-col items-center justify-center gap-2 text-center text-sm text-muted-foreground">
                      <Search className="size-4 opacity-50" />
                      <p>
                        {trimmed
                          ? `No results for “${trimmed}”`
                          : tab === "text"
                            ? "Type text to search across files and conversations"
                            : repositories.length === 0 && sessions.length === 0
                              ? "Open a repository or start an agent session to search"
                              : "No items in this view"}
                      </p>
                      <div className="flex items-center gap-2">
                        {trimmed ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-7 rounded-full border-0 px-3 text-xs"
                            onClick={() => {
                              onQueryChange("");
                              inputRef.current?.focus();
                            }}
                          >
                            Clear search
                          </Button>
                        ) : null}
                        {sessions.length === 0 && tab === "sessions" ? (
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            className="h-7 rounded-full border-0 bg-muted px-3 text-xs"
                            onClick={() => {
                              close();
                              onNewSession();
                            }}
                          >
                            <Plus className="size-3.5" />
                            <span>New session</span>
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  ) : (
                    <LayoutGroup id={`${uid}-${trimmed}-${tab}`}>
                      <div className="flex flex-col gap-1.5 pt-0.5">
                        {(() => {
                          let runningIdx = 0;
                          return grouped.map(([groupName, groupRows]) => (
                            <div key={groupName} className="flex flex-col gap-0.5">
                              <div className="px-3 pb-0.5 pt-1 text-[11px] font-medium text-muted-foreground/80">
                                {groupName}
                              </div>
                              {groupRows.map((row) => {
                                const idx = runningIdx++;
                                const isActive = idx === active;

                                let primaryText = "";
                                let inlineMeta: string | null = null;
                                let rightContext = "";
                                let secondaryLine: string | null = null;
                                let kbdHint: string | undefined;

                                switch (row.kind) {
                                  case "session":
                                    primaryText = row.session.name || folderName(row.session.cwd);
                                    inlineMeta = row.session.closed ? "closed" : null;
                                    rightContext = row.session.repoName
                                      ? `${row.session.repoName}${row.session.worktree ? ` · ${row.session.worktree}` : ""}`
                                      : row.session.label;
                                    secondaryLine = row.snippet ?? null;
                                    break;
                                  case "message":
                                    primaryText = row.match.snippet;
                                    inlineMeta = formatMatchRole(row.match.role, row.session.label);
                                    rightContext = row.session.name || folderName(row.session.cwd);
                                    break;
                                  case "file":
                                    primaryText = row.hit.name;
                                    rightContext = row.hit.path !== row.hit.name
                                      ? `${row.hit.repoName} · ${row.hit.path}`
                                      : row.hit.repoName;
                                    break;
                                  case "symbol":
                                    primaryText = row.hit.name;
                                    inlineMeta = row.hit.symbolKind;
                                    rightContext = `${row.hit.repoName} · ${row.hit.path}:${row.hit.line}`;
                                    break;
                                  case "text":
                                    primaryText = row.hit.text;
                                    inlineMeta = `${row.hit.name}:${row.hit.line}`;
                                    rightContext = row.hit.repoName;
                                    break;
                                  case "repo":
                                    primaryText = row.view
                                      ? `${row.repo.name} · ${row.view === "pull-requests" ? "Pull requests" : row.view.charAt(0).toUpperCase() + row.view.slice(1)}`
                                      : row.repo.name;
                                    rightContext = row.repo.displayPath;
                                    break;
                                  case "worktree":
                                    primaryText = row.worktree.branch;
                                    inlineMeta = "worktree";
                                    rightContext = row.worktree.repoName;
                                    break;
                                  case "action":
                                    primaryText = row.action.label;
                                    kbdHint = row.action.hint;
                                    rightContext = row.action.description ?? "";
                                    break;
                                }

                                return (
                                  <WorkspaceButton
                                    key={row.id}
                                    ref={(node) => {
                                      if (node) rowRefs.current.set(row.id, node);
                                      else rowRefs.current.delete(row.id);
                                    }}
                                    type="button"
                                    id={`${uid}-opt-${idx}`}
                                    role="option"
                                    aria-selected={isActive}
                                    onMouseEnter={() => moveTo(row.id)}
                                    onClick={() => selectRow(row)}
                                    className={cn(
                                      "relative isolate flex w-full flex-col gap-0.5 rounded-lg px-3 py-1.5 text-left transition-colors duration-150",
                                      isActive ? "text-foreground" : "text-muted-foreground",
                                    )}
                                  >
                                    {isActive ? (
                                      <motion.span
                                        layoutId="search-everywhere-active"
                                        className="absolute inset-0 z-0 rounded-lg bg-foreground/[0.06]"
                                        transition={reduce ? { duration: 0 } : HIGHLIGHT}
                                      />
                                    ) : null}

                                    <div className="relative z-10 flex w-full items-center gap-2 min-w-0">
                                      {rowIcon(row)}
                                      <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground">
                                        {trimmed ? (
                                          <HighlightText text={primaryText} query={trimmed} />
                                        ) : (
                                          primaryText
                                        )}
                                      </span>
                                      {inlineMeta ? (
                                        <span className="shrink-0 font-mono text-[11px] text-muted-foreground/75">
                                          {inlineMeta}
                                        </span>
                                      ) : null}
                                      {rightContext ? (
                                        <span className="max-w-[40%] shrink-0 truncate text-[11px] text-muted-foreground/70">
                                          {rightContext}
                                        </span>
                                      ) : null}
                                      {row.kind === "session" ? (
                                        <SessionStatusIndicator session={row.session} />
                                      ) : null}
                                      {kbdHint ? <kbd className={KEY_CAP}>{kbdHint}</kbd> : null}
                                    </div>

                                    {!showPreview && secondaryLine ? (
                                      <p className="relative z-10 line-clamp-1 pl-[22px] text-[11.5px] text-muted-foreground">
                                        {trimmed ? (
                                          <HighlightText text={secondaryLine} query={trimmed} />
                                        ) : (
                                          secondaryLine
                                        )}
                                      </p>
                                    ) : null}
                                  </WorkspaceButton>
                                );
                              })}
                            </div>
                          ));
                        })()}
                      </div>
                    </LayoutGroup>
                  )}
                </div>

                {/* Unified minimal preview */}
                {renderPreviewPane()}

                {/* Footer */}
                {canTouch && recentQueries.length === 0 ? null : (
                  <div className="flex h-9 shrink-0 items-center gap-4 px-4 text-[11px] text-muted-foreground">
                    {canTouch ? null : (
                      <>
                        <span aria-hidden="true" className="inline-flex items-center gap-1.5">
                          <kbd className={KEY_CAP}>↑</kbd>
                          <kbd className={KEY_CAP}>↓</kbd>
                          Navigate
                        </span>
                        <span aria-hidden="true" className="inline-flex items-center gap-1.5">
                          <kbd className={KEY_CAP}>Tab</kbd>
                          Focus
                        </span>
                        <span aria-hidden="true" className="inline-flex items-center gap-1.5">
                          <kbd className={KEY_CAP}>↵</kbd>
                          Open
                        </span>
                      </>
                    )}
                    <span className="ml-auto inline-flex items-center gap-4">
                      {recentQueries.length ? (
                        <WorkspaceButton
                          type="button"
                          onClick={() => {
                            writeRecent([]);
                            setRecentQueries([]);
                            inputRef.current?.focus();
                          }}
                          className="-mx-2 rounded-full px-2 py-0.5 outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          Clear recent
                        </WorkspaceButton>
                      ) : null}
                      {canTouch ? null : (
                        <span aria-hidden="true" className="inline-flex items-center gap-1.5">
                          <kbd className={KEY_CAP}>Esc</kbd>
                          Close
                        </span>
                      )}
                    </span>
                  </div>
                )}
              </motion.div>
            </div>
          )}
        </PresenceGate>
      ) : null}
    </AnimatePresence>,
    document.body,
  );
}
