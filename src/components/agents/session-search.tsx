"use client";
import { WorkspaceButton } from '@/components/ui/workspace-button';

import { AnimatePresence, LayoutGroup, motion, useReducedMotion } from "motion/react";
import { Maximize2, Minimize2, Plus, Search, Sparkles, X } from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import type { AgentSession, SessionSearchHit, SessionSearchMatch } from "@/agent-session-api";
import { AnimatedBadge } from "@/components/motion/animated-badge";
import { Button } from "@/components/motion/button";
import { Input } from "@/components/motion/input";
import { Loader } from "@/components/motion/loader";
import { ProviderLogo } from "@/components/provider-logo";
import { Tooltip } from "@/components/motion/tooltip";
import { Tabs, TabsList, TabsTrigger } from "@/components/motion/tabs";
import { EASE_OUT } from "@/lib/ease";
import { useFocusTrap } from "@/lib/hooks/use-focus-trap";
import { useRowCursor } from "@/lib/hooks/use-row-cursor";
import { useTouchCapable } from "@/lib/hooks/use-touch-capable";
import { PresenceGate } from "@/lib/presence-gate";
import { useScrollLock } from "@/lib/scroll-lock";
import { cn } from "@/lib/utils";

const RECENT_SEARCHES_KEY = "swe-session-search-recent-v1";
const RECENT_LIMIT = 5;
const PANEL_IN = { duration: 0.18, ease: EASE_OUT } as const;
const PANEL_OUT = { duration: 0.14, ease: EASE_OUT } as const;
const HIGHLIGHT = { duration: 0.15, ease: EASE_OUT } as const;
const DROP_PX = 8;

const KEY_CAP =
  "inline-flex h-5 min-w-5 items-center justify-center rounded-md bg-muted px-1 font-sans text-[11px] text-muted-foreground";

const folderName = (path: string) => path.split("/").filter(Boolean).at(-1) ?? path;

function readRecentQueries(): string[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(RECENT_SEARCHES_KEY) ?? "[]");
    return Array.isArray(raw)
      ? raw.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      : [];
  } catch {
    return [];
  }
}

function writeRecentQueries(queries: string[]) {
  try {
    if (queries.length) localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(queries));
    else localStorage.removeItem(RECENT_SEARCHES_KEY);
  } catch {
    // Storage is optional.
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function HighlightText({
  text,
  query,
  className,
}: {
  text: string;
  query: string;
  className?: string;
}) {
  const tokens = [...new Set(query.trim().toLowerCase().split(/\s+/).filter(Boolean))].slice(0, 8);
  if (!tokens.length || !text) return <span className={className}>{text}</span>;

  const pattern = new RegExp(`(${tokens.map(escapeRegExp).join("|")})`, "gi");
  const parts = text.split(pattern);
  const tokenSet = new Set(tokens);

  return (
    <span className={className}>
      {parts.map((part, index) =>
        part && tokenSet.has(part.toLowerCase()) ? (
          <mark
            key={index}
            className="rounded-[2px] bg-foreground/[0.12] font-semibold text-foreground"
          >
            {part}
          </mark>
        ) : (
          <span key={index}>{part}</span>
        ),
      )}
    </span>
  );
}

export function formatMatchRole(role: SessionSearchMatch["role"], providerLabel: string): string {
  switch (role) {
    case "user":
      return "You";
    case "assistant":
      return providerLabel;
    case "activity":
      return "Activity";
    case "command":
      return "Command";
    case "terminal":
      return "Terminal";
    case "notice":
      return "Notice";
  }
}

function SessionStatusBadge({ session }: { session: AgentSession }) {
  const working = session.status === "stopping" || (session.status === "running" && Boolean(session.busy));
  if (working) {
    return (
      <Loader
        variant="comet"
        size={12}
        speed={session.status === "stopping" ? 0.7 : 1.1}
        label={session.status === "stopping" ? "Stopping" : "Working"}
        className="shrink-0 text-foreground"
      />
    );
  }
  return (
    <span
      className="inline-flex size-3 shrink-0 items-center justify-center"
      aria-label={session.status === "running" ? "Running" : "Ended"}
    >
      <span
        className={cn(
          "block size-1.5 rounded-full",
          session.status === "running"
            ? "bg-foreground/75"
            : "bg-muted-foreground/40",
        )}
      />
    </span>
  );
}

export function SessionSearchTrigger({
  expanded,
  onExpand,
}: {
  expanded: boolean;
  onExpand: () => void;
}) {
  if (expanded) return null;
  return (
    <Tooltip content="Search sessions" side="top">
      <WorkspaceButton
        type="button"
        className="btn-icon"
        aria-label="Search agent sessions"
        onClick={onExpand}
      >
        <Search size={14} strokeWidth={1.85} />
      </WorkspaceButton>
    </Tooltip>
  );
}

export function SessionInlineSearchBar({
  expanded,
  query,
  loading,
  onQueryChange,
  onClose,
  onExpandPopup,
  onSubmitTop,
}: {
  expanded: boolean;
  query: string;
  loading?: boolean;
  onQueryChange: (next: string) => void;
  onClose: () => void;
  onExpandPopup: () => void;
  onSubmitTop?: () => void;
}) {
  const reduce = useReducedMotion();
  const inputRef = useRef<HTMLInputElement>(null);
  const keepOpenRef = useRef(false);

  useEffect(() => {
    if (!expanded) return;
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [expanded]);

  return (
    <AnimatePresence initial={false}>
      {expanded ? (
        <motion.div
          key="inline-session-search"
          initial={reduce ? { opacity: 0 } : { opacity: 0, width: 32 }}
          animate={reduce ? { opacity: 1 } : { opacity: 1, width: "100%" }}
          exit={reduce ? { opacity: 0 } : { opacity: 0, width: 32 }}
          transition={{ duration: 0.16, ease: EASE_OUT }}
          className="flex h-[30px] min-w-0 flex-1 items-center gap-1.5 overflow-hidden rounded-full border-0 bg-[var(--surface-inset)] px-2.5 text-foreground transition-colors focus-within:bg-muted/80"
        >
          {loading && query.trim() ? (
            <Loader variant="comet" size={12} className="shrink-0 text-muted-foreground" />
          ) : (
            <Search size={12.5} strokeWidth={1.85} className="shrink-0 text-muted-foreground" />
          )}
          <Input
            ref={inputRef}
            type="text"
            value={query}
            placeholder="Search sessions…"
            aria-label="Search agent sessions and messages"
            spellCheck={false}
            autoComplete="off"
            onChange={onQueryChange}
            onBlur={() => {
              if (keepOpenRef.current) {
                keepOpenRef.current = false;
                return;
              }
              if (!query.trim()) onClose();
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                if (query.trim()) onQueryChange("");
                else onClose();
              } else if (event.key === "ArrowDown") {
                event.preventDefault();
                keepOpenRef.current = true;
                onExpandPopup();
              } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                if (event.metaKey || event.ctrlKey) {
                  keepOpenRef.current = true;
                  onExpandPopup();
                } else {
                  onSubmitTop?.();
                }
              }
            }}
            className="min-w-0 flex-1 gap-0"
            classNames={{
              field: "h-auto min-h-0 rounded-none border-0 bg-transparent p-0 ring-0 shadow-none",
              input: "h-auto border-0 bg-transparent px-0 text-[12px] leading-normal text-foreground placeholder:text-muted-foreground/70 outline-none shadow-none",
            }}
          />
          <WorkspaceButton
            type="button"
            className="grid size-5 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/[0.08] hover:text-foreground"
            title={query ? "Clear search" : "Close search"}
            aria-label={query ? "Clear search" : "Close search"}
            onMouseDown={(event) => {
              event.preventDefault();
              keepOpenRef.current = true;
            }}
            onClick={() => {
              if (query) {
                onQueryChange("");
                inputRef.current?.focus();
              } else {
                onClose();
              }
            }}
          >
            <X size={11.5} strokeWidth={1.9} />
          </WorkspaceButton>
          <Tooltip content="Expand search" side="top">
            <WorkspaceButton
              type="button"
              className="grid size-5 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-foreground/[0.08] hover:text-foreground"
              aria-label="Expand search popup"
              onMouseDown={(event) => {
                event.preventDefault();
                keepOpenRef.current = true;
              }}
              onClick={onExpandPopup}
            >
              <Maximize2 size={11} strokeWidth={1.85} />
            </WorkspaceButton>
          </Tooltip>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

type SearchScope = "all" | "sessions" | "content" | "active";

type PopupRow =
  | {
      id: string;
      kind: "session";
      group: string;
      session: AgentSession;
      snippet?: string;
      matchCount: number;
    }
  | {
      id: string;
      kind: "match";
      group: string;
      session: AgentSession;
      match: SessionSearchMatch;
    };

export function SessionSearchPopup({
  open,
  onOpenChange,
  query,
  onQueryChange,
  hits,
  sessions,
  loading,
  onSelectHit,
  onNewSession,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  query: string;
  onQueryChange: (query: string) => void;
  hits: SessionSearchHit[];
  sessions: AgentSession[];
  loading: boolean;
  onSelectHit: (sessionId: string, entryId?: string) => void;
  onNewSession: () => void;
}) {
  const [mounted, setMounted] = useState(false);
  const [scope, setScope] = useState<SearchScope>("all");
  const [recentQueries, setRecentQueries] = useState<string[]>(() =>
    open ? readRecentQueries() : [],
  );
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
    setRecentQueries(readRecentQueries());
    setScope("all");
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const trimmed = query.trim();

  // Derive concise 1-click suggestion chips (recent queries, active repos, installed providers).
  const suggestionChips = useMemo(() => {
    if (trimmed) return [] as { label: string; value: string; isRecent?: boolean }[];
    const chips: { label: string; value: string; isRecent?: boolean }[] = [];
    const seen = new Set<string>();

    for (const q of recentQueries) {
      const key = q.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      chips.push({ label: q, value: q, isRecent: true });
    }
    for (const session of sessions) {
      const repo = session.repoName || folderName(session.cwd);
      if (repo && !seen.has(repo.toLowerCase())) {
        seen.add(repo.toLowerCase());
        chips.push({ label: repo, value: repo });
      }
      if (session.label && !seen.has(session.label.toLowerCase())) {
        seen.add(session.label.toLowerCase());
        chips.push({ label: session.label, value: session.label });
      }
      if (chips.length >= 6) break;
    }
    return chips.slice(0, 6);
  }, [recentQueries, sessions, trimmed]);

  const grouped = useMemo(() => {
    const filteredHits =
      scope === "active"
        ? hits.filter((hit) => !hit.session.closed)
        : hits;

    if (!trimmed) {
      const activeRows: PopupRow[] = [];
      const historyRows: PopupRow[] = [];
      for (const hit of filteredHits) {
        const row: PopupRow = {
          id: `suggest:${hit.session.id}`,
          kind: "session",
          group: hit.session.closed ? "Closed history" : "Suggested sessions",
          session: hit.session,
          snippet: hit.latestSnippet,
          matchCount: 0,
        };
        if (hit.session.closed) historyRows.push(row);
        else activeRows.push(row);
      }
      const sections: [string, PopupRow[]][] = [];
      if (activeRows.length) sections.push(["Suggested sessions", activeRows]);
      if (historyRows.length) sections.push(["Closed history", historyRows]);
      return sections;
    }

    const sessionRows: PopupRow[] = [];
    const contentRows: PopupRow[] = [];

    for (const hit of filteredHits) {
      if (scope !== "content" && (hit.matchedTitle || scope === "sessions")) {
        sessionRows.push({
          id: `session:${hit.session.id}`,
          kind: "session",
          group: "Sessions",
          session: hit.session,
          snippet: hit.matches[0]?.snippet ?? hit.latestSnippet,
          matchCount: hit.matchCount,
        });
      }
      if (scope !== "sessions") {
        for (let idx = 0; idx < hit.matches.length; idx += 1) {
          const match = hit.matches[idx];
          contentRows.push({
            id: `match:${hit.session.id}:${match.entryId ?? idx}:${idx}`,
            kind: "match",
            group: "Inside conversations",
            session: hit.session,
            match,
          });
        }
      }
    }

    const sections: [string, PopupRow[]][] = [];
    if (sessionRows.length) sections.push(["Sessions", sessionRows]);
    if (contentRows.length) sections.push(["Inside conversations", contentRows]);
    return sections;
  }, [hits, scope, trimmed]);

  const rows = useMemo(() => grouped.flatMap(([, list]) => list), [grouped]);
  const { activeIndex: active, moveTo, moveActive } = useRowCursor(rows, `${trimmed}:${scope}`);

  useEffect(() => {
    if (!open || rows.length === 0) return;
    const targetRow = rows[active];
    if (!targetRow) return;
    rowRefs.current.get(targetRow.id)?.scrollIntoView({ block: "nearest" });
  }, [active, open, rows]);

  const selectRow = useCallback(
    (row: PopupRow) => {
      if (trimmed) {
        const next = [trimmed, ...readRecentQueries().filter((item) => item !== trimmed)].slice(
          0,
          RECENT_LIMIT,
        );
        writeRecentQueries(next);
        setRecentQueries(next);
      }
      onSelectHit(row.session.id, row.kind === "match" ? row.match.entryId : undefined);
      close();
    },
    [close, onSelectHit, trimmed],
  );

  const clearRecent = () => {
    writeRecentQueries([]);
    setRecentQueries([]);
    inputRef.current?.focus();
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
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

  const scopes: { id: SearchScope; label: string }[] = [
    { id: "all", label: "All" },
    { id: "sessions", label: "Sessions" },
    { id: "content", label: "Messages" },
    { id: "active", label: "Active" },
  ];

  return createPortal(
    <AnimatePresence initial={false}>
      {open ? (
        <PresenceGate key="session-search-backdrop">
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
        <PresenceGate key="session-search-panel">
          {({ isPresent, gate }) => (
            <div
              inert={!isPresent}
              className="pointer-events-none fixed inset-x-3 bottom-4 top-[13vh] z-[100] flex items-start justify-center sm:inset-x-4"
            >
              <motion.div
                ref={panelRef}
                tabIndex={-1}
                role="dialog"
                aria-modal="true"
                aria-label="Search agent sessions and messages"
                initial={{ opacity: 0, y: reduce ? 0 : -DROP_PX }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: reduce ? 0 : -DROP_PX, transition: PANEL_OUT }}
                transition={PANEL_IN}
                {...gate}
                onKeyDown={onKeyDown}
                className="pointer-events-auto flex w-full max-w-2xl flex-col overflow-hidden rounded-2xl border-0 bg-popover text-popover-foreground shadow-[var(--shadow-float)] outline-none"
              >
                {/* Search bar */}
                <div className="flex items-center gap-2.5 bg-foreground/[0.025] px-4">
                  {loading ? (
                    <Loader variant="comet" size={15} className="shrink-0 text-muted-foreground" />
                  ) : (
                    <Search aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                  )}
                  <Input
                    ref={inputRef}
                    value={query}
                    onChange={onQueryChange}
                    placeholder="Search agent sessions, repos, or messages…"
                    role="combobox"
                    aria-expanded="true"
                    aria-controls={`${uid}-list`}
                    aria-activedescendant={rows[active] ? `${uid}-opt-${active}` : undefined}
                    aria-autocomplete="list"
                    spellCheck={false}
                    autoComplete="off"
                    className="min-w-0 flex-1 gap-0"
                    classNames={{
                      field: "h-12 min-h-0 rounded-none border-0 bg-transparent p-0 ring-0 shadow-none",
                      input: cn(
                        "h-full border-0 bg-transparent px-0 text-sm text-foreground placeholder:text-muted-foreground outline-none shadow-none",
                        canTouch && "text-base",
                      ),
                    }}
                  />
                  {query ? (
                    <WorkspaceButton
                      type="button"
                      onClick={() => {
                        onQueryChange("");
                        inputRef.current?.focus();
                      }}
                      className="rounded-full px-2 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    >
                      Clear
                    </WorkspaceButton>
                  ) : null}
                  <WorkspaceButton
                    type="button"
                    onClick={close}
                    aria-label="Collapse search"
                    title="Collapse search"
                    className="grid size-7 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  >
                    <Minimize2 className="size-3.5" />
                  </WorkspaceButton>
                </div>

                {/* Scope pills + quick suggestion chips */}
                <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
                  <Tabs<SearchScope> value={scope} onValueChange={setScope} className="min-w-0 max-w-full">
                    <TabsList aria-label="Search filter" className="gap-1 bg-transparent p-0">
                      {scopes.map((item) => (
                        <TabsTrigger key={item.id} value={item.id} className="px-2.5 py-1 text-[11px]">
                          {item.label}
                        </TabsTrigger>
                      ))}
                    </TabsList>
                  </Tabs>
                  {suggestionChips.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1" aria-label="Quick suggestions">
                      {suggestionChips.map((chip) => (
                        <WorkspaceButton
                          key={chip.label}
                          type="button"
                          onClick={() => {
                            onQueryChange(chip.value);
                            inputRef.current?.focus();
                          }}
                          className="inline-flex items-center gap-1 rounded-full bg-muted/70 px-2.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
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
                </div>

                {/* Results & suggestions */}
                <div
                  id={`${uid}-list`}
                  role="listbox"
                  aria-label="Session search suggestions"
                  className="scrollbar-hide max-h-[54vh] min-h-[200px] overflow-y-auto overscroll-contain px-2 pb-2"
                >
                  {sessions.length === 0 ? (
                    <div className="flex h-48 flex-col items-center justify-center gap-3 text-center text-sm text-muted-foreground">
                      <span className="flex size-10 items-center justify-center rounded-full bg-muted/70">
                        <Search className="size-4" />
                      </span>
                      <p>No agent sessions yet</p>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        className="h-8 border-0 bg-muted px-3 text-xs font-medium"
                        onClick={() => {
                          close();
                          onNewSession();
                        }}
                      >
                        <Plus className="size-3.5" />
                        <span>New session</span>
                      </Button>
                    </div>
                  ) : rows.length === 0 ? (
                    <div className="flex h-48 flex-col items-center justify-center gap-3 text-center text-sm text-muted-foreground">
                      <span className="flex size-10 items-center justify-center rounded-full bg-muted/70">
                        <Search className="size-4" />
                      </span>
                      <p>
                        {trimmed
                          ? `No results for “${trimmed}”`
                          : "No sessions in this filter"}
                      </p>
                      {trimmed || scope !== "all" ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-7 px-3 text-xs"
                          onClick={() => {
                            onQueryChange("");
                            setScope("all");
                            inputRef.current?.focus();
                          }}
                        >
                          Reset search
                        </Button>
                      ) : null}
                    </div>
                  ) : (
                    <LayoutGroup id={`${uid}-${trimmed}-${scope}`}>
                      <div className="flex flex-col gap-3 pt-1">
                        {(() => {
                          let runningIndex = 0;
                          return grouped.map(([groupName, groupRows]) => (
                            <div key={groupName} className="flex flex-col gap-0.5">
                              <div className="px-3 pb-1 pt-1 text-[11px] font-medium text-muted-foreground">
                                {groupName}
                              </div>
                              {groupRows.map((row) => {
                                const idx = runningIndex++;
                                const isActive = idx === active;
                                const session = row.session;
                                const displayName = session.name || folderName(session.cwd);
                                const repoContext = session.repoName || folderName(session.cwd);
                                const subtitle =
                                  row.kind === "match"
                                    ? row.match.snippet
                                    : row.snippet;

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
                                      "relative isolate flex w-full flex-col gap-1 rounded-xl px-3 py-2 text-left transition-colors duration-150",
                                      isActive ? "text-foreground" : "text-muted-foreground",
                                    )}
                                  >
                                    {isActive ? (
                                      <motion.span
                                        layoutId="session-search-active"
                                        className="absolute inset-0 z-0 rounded-xl bg-foreground/[0.06]"
                                        transition={reduce ? { duration: 0 } : HIGHLIGHT}
                                      />
                                    ) : null}

                                    <div className="relative z-10 flex w-full items-center gap-2 min-w-0">
                                      <ProviderLogo provider={session.provider} size={14} />
                                      <span className="truncate text-[13px] font-medium text-foreground">
                                        {row.kind === "session" && trimmed ? (
                                          <HighlightText text={displayName} query={trimmed} />
                                        ) : (
                                          displayName
                                        )}
                                      </span>
                                      {row.kind === "match" ? (
                                        <AnimatedBadge
                                          status="neutral"
                                          size="sm"
                                          showIcon={false}
                                          className="shrink-0 border-0 bg-foreground/[0.07] px-1.5 py-0 text-[10px] font-medium text-muted-foreground"
                                        >
                                          {formatMatchRole(row.match.role, session.label)}
                                        </AnimatedBadge>
                                      ) : null}
                                      <span className="min-w-0 truncate text-[11px] text-muted-foreground/75">
                                        {repoContext}
                                        {session.worktree ? ` · worktree/${session.worktree}` : ""}
                                      </span>
                                      <span className="ml-auto flex shrink-0 items-center gap-1.5">
                                        {row.kind === "session" && row.matchCount > 0 ? (
                                          <span className="text-[10.5px] text-muted-foreground">
                                            {row.matchCount} {row.matchCount === 1 ? "hit" : "hits"}
                                          </span>
                                        ) : null}
                                        <SessionStatusBadge session={session} />
                                      </span>
                                    </div>

                                    {subtitle ? (
                                      <p className="relative z-10 line-clamp-2 pl-[22px] text-[12px] leading-relaxed text-muted-foreground">
                                        {trimmed ? (
                                          <HighlightText text={subtitle} query={trimmed} />
                                        ) : (
                                          subtitle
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

                {/* Keyboard hints footer */}
                {canTouch && recentQueries.length === 0 ? null : (
                  <div className="flex h-10 shrink-0 items-center gap-4 bg-foreground/[0.02] px-4 text-xs text-muted-foreground">
                    {canTouch ? null : (
                      <>
                        <span aria-hidden="true" className="inline-flex items-center gap-1.5">
                          <kbd className={KEY_CAP}>↑</kbd>
                          <kbd className={KEY_CAP}>↓</kbd>
                          Navigate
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
                          onClick={clearRecent}
                          className="-mx-2 rounded-full px-2 py-1 outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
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
