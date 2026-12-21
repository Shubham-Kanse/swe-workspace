import { Loader } from '@/components/motion/loader';
import { WorkspaceButton } from '@/components/ui/workspace-button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { PanelBottom, PanelRight, Pencil, RotateCcw } from 'lucide-react';
import { Plus, Terminal, X } from '@/components/icons';
import { Button } from '@/components/motion/button';
import { Card } from '@/components/motion/card';
import { Input } from '@/components/motion/input';
import { ProviderLogo } from '@/components/provider-logo';
import { formatMatchRole, HighlightText } from '@/components/agents/session-search';
import { useScrollMemory } from '@/lib/hooks/use-scroll-memory';
import { cn } from '@/lib/utils';
import { AgentSplitter } from './AgentDock';
import type { useAgentDock } from './AgentDock';
import type { AgentSession, SessionSearchHit, useAgentSessions } from './agent-session-api';

const AgentTerminal = lazy(() => import('./AgentTerminal'));
const AgentChat = lazy(() => import('./AgentChat'));
const folderName = (path: string) => path.split('/').filter(Boolean).at(-1) ?? path;

function SessionNameEditor({ initialValue, placeholder, ariaLabel, onCommit, onCancel }: {
  initialValue: string;
  placeholder: string;
  ariaLabel: string;
  onCommit: (value: string) => void | Promise<void>;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(initialValue);
  const done = useRef(false);

  function commit() {
    if (done.current) return;
    done.current = true;
    void onCommit(draft);
  }

  function cancel() {
    if (done.current) return;
    done.current = true;
    onCancel();
  }

  return (
    <Input
      className="folder-beui-input"
      classNames={{ field: 'folder-beui-field', input: 'session-rename-input' }}
      aria-label={ariaLabel}
      placeholder={placeholder}
      value={draft}
      maxLength={120}
      spellCheck={false}
      autoComplete="off"
      autoFocus
      onChange={setDraft}
      onFocus={(event) => event.currentTarget.select()}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          commit();
        } else if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          cancel();
        }
      }}
    />
  );
}

function AgentLogoStatus({ provider, status, busy, size = 14 }: { provider: string; status: AgentSession['status']; busy?: boolean; size?: number }) {
  const working = status === 'stopping' || Boolean(busy);
  return (
    <span
      className={cn('agent-logo-slot', working && 'agent-logo-working')}
      aria-label={working ? (status === 'stopping' ? 'Stopping' : 'Working') : undefined}
    >
      <ProviderLogo provider={provider} size={size} />
    </span>
  );
}

export function SessionList({
  sessions,
  active,
  onSelect,
  onRename,
  onRemove,
  searchQuery = '',
  searchHits,
  onClearSearch,
  onOpenSearchPopup,
}: {
  sessions: AgentSession[];
  active: AgentSession | null;
  onSelect: (id: string, entryId?: string) => void;
  onRename?: (id: string, name: string) => Promise<void>;
  onRemove?: (id: string) => Promise<void>;
  searchQuery?: string;
  searchHits?: SessionSearchHit[];
  onClearSearch?: () => void;
  onOpenSearchPopup?: () => void;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [pendingRemove, setPendingRemove] = useState<AgentSession | null>(null);
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState('');

  const trimmedQuery = searchQuery.trim();
  const isFiltering = Boolean(trimmedQuery && searchHits);
  const displayedHits: SessionSearchHit[] = isFiltering
    ? (searchHits ?? [])
    : sessions.map((session) => ({
        session,
        matchedTitle: false,
        matchedContent: false,
        matchCount: 0,
        matches: [],
      }));

  async function confirmRemove() {
    if (!pendingRemove || !onRemove || removing) return;
    setRemoving(true);
    setRemoveError('');
    try {
      await onRemove(pendingRemove.id);
      setPendingRemove(null);
    } catch (problem) {
      setRemoveError(problem instanceof Error ? problem.message : 'Could not remove session.');
    } finally {
      setRemoving(false);
    }
  }

  return (
    <>
      {displayedHits.length ? <div className="session-nav-list">{displayedHits.map((hit) => {
        const session = hit.session;
        const fallback = folderName(session.cwd);
        const displayName = session.name || fallback;
        const isActive = active?.id === session.id;
        if (editingId === session.id) {
          return (
            <div key={session.id} className="session-nav-row">
              <div className={`nav-item nav-child session-nav-item session-nav-editing${isActive ? ' active' : ''}`}>
                <AgentLogoStatus provider={session.provider} status={session.status} busy={session.busy} size={14} />
                <SessionNameEditor
                  initialValue={displayName}
                  placeholder={fallback}
                  ariaLabel={`Rename ${displayName}`}
                  onCancel={() => setEditingId(null)}
                  onCommit={async (next) => {
                    setEditingId(null);
                    const trimmed = next.trim();
                    if (!session.name && trimmed === fallback) return;
                    if (trimmed === (session.name ?? '')) return;
                    await onRename?.(session.id, trimmed);
                  }}
                />
              </div>
            </div>
          );
        }
        return (
          <div key={session.id} className="flex flex-col">
            <div className="session-nav-row">
              <WorkspaceButton
                className={`nav-item nav-child session-nav-item${isActive ? ' active' : ''}`}
                title={`${session.name ? `${session.name} · ${session.label}` : session.label} · ${session.cwd}`}
                onClick={() => onSelect(session.id, hit.matches[0]?.entryId)}
                onDoubleClick={() => onRename && setEditingId(session.id)}
              >
                <AgentLogoStatus provider={session.provider} status={session.status} busy={session.busy} size={14} />
                <span className="session-nav-title">
                  {trimmedQuery ? <HighlightText text={displayName} query={trimmedQuery} /> : displayName}
                </span>
              </WorkspaceButton>
              {(onRename || onRemove) && (
                <div className="session-nav-actions">
                  {onRename && (
                    <WorkspaceButton
                      className="session-nav-action"
                      title="Rename session"
                      aria-label={`Rename ${displayName}`}
                      onClick={() => setEditingId(session.id)}
                    >
                      <Pencil size={12} strokeWidth={1.75} />
                    </WorkspaceButton>
                  )}
                  {onRemove && (
                    <WorkspaceButton
                      className="session-nav-action"
                      title="Remove session"
                      aria-label={`Remove ${displayName}`}
                      onClick={() => {
                        setRemoveError('');
                        setPendingRemove(session);
                      }}
                    >
                      <X size={12} strokeWidth={1.75} />
                    </WorkspaceButton>
                  )}
                </div>
              )}
            </div>
            {isFiltering && hit.matches.length > 0 && (
              <div className="flex flex-col gap-0.5 pb-1 pl-[42px] pr-2">
                {hit.matches.slice(0, 2).map((match, idx) => (
                  <WorkspaceButton
                    key={match.entryId ?? idx}
                    type="button"
                    onClick={() => onSelect(session.id, match.entryId)}
                    className="flex w-full items-baseline gap-1 rounded-md px-1.5 py-0.5 text-left text-[11px] leading-snug text-muted-foreground transition-colors hover:bg-[var(--surface-hover)] hover:text-foreground"
                  >
                    <span className="shrink-0 font-medium text-foreground/65">
                      {formatMatchRole(match.role, session.label)}:
                    </span>
                    <span className="min-w-0 truncate">
                      <HighlightText text={match.snippet} query={trimmedQuery} />
                    </span>
                  </WorkspaceButton>
                ))}
              </div>
            )}
          </div>
        );
      })}</div> : isFiltering ? (
        <div className="nav-empty flex flex-col items-start gap-1.5">
          <span>No matching sessions</span>
          <div className="flex items-center gap-2 text-[11px]">
            {onOpenSearchPopup && (
              <WorkspaceButton
                type="button"
                onClick={onOpenSearchPopup}
                className="text-foreground/80 underline decoration-border underline-offset-2 hover:text-foreground"
              >
                Expand search
              </WorkspaceButton>
            )}
            {onClearSearch && (
              <WorkspaceButton
                type="button"
                onClick={onClearSearch}
                className="text-muted-foreground hover:text-foreground"
              >
                Clear
              </WorkspaceButton>
            )}
          </div>
        </div>
      ) : <p className="nav-empty">No sessions</p>}
      {pendingRemove && (
        <ConfirmDialog
          title="Remove session?"
          icon={<ProviderLogo provider={pendingRemove.provider} size={18} />}
          description={pendingRemove.status === 'running'
            ? `Stop and remove “${pendingRemove.name || folderName(pendingRemove.cwd)}”? This permanently deletes its saved history.`
            : `Remove “${pendingRemove.name || folderName(pendingRemove.cwd)}”? This permanently deletes its saved history.`}
          confirmLabel="Remove"
          loadingText="Removing…"
          pending={removing}
          error={removeError}
          onConfirm={confirmRemove}
          onClose={() => setPendingRemove(null)}
        />
      )}
    </>
  );
}

export function SessionPanel({ active, dark, showHeader = true, showWorktree = false, focusEntry, onNew, onStop, onClose, onResume, onResumed, onRename, onBusyChange, error }: {
  active: AgentSession | null; dark: boolean; showHeader?: boolean; showWorktree?: boolean; focusEntry?: { entryId: string; nonce: number } | null; onNew: () => void; onStop: (id: string) => Promise<void>; onClose: (id: string) => Promise<void>; onResume: (id: string) => Promise<void>; onResumed?: (id: string) => void; onRename?: (id: string, name: string) => Promise<void>; onBusyChange?: (id: string, busy: boolean) => void; error: string;
}) {
  const [actionError, setActionError] = useState('');
  const [editing, setEditing] = useState(false);
  useEffect(() => setEditing(false), [active?.id]);
  async function runAction(action: () => Promise<void>) {
    setActionError('');
    try { await action(); } catch (error) { setActionError(error instanceof Error ? error.message : 'Session operation failed.'); }
  }
  const statusLabel = active
    ? active.status === 'stopping'
      ? 'Stopping'
      : active.provider === 'terminal'
        ? 'Live'
        : ''
    : '';
  return active ? <div className="session-panel-body">
    {showHeader && (
    <div className="session-context-row">
      <div className="session-context">
        {editing ? (
          <div className="session-context-name session-context-editing">
            <AgentLogoStatus provider={active.provider} status={active.status} busy={active.busy} size={14} />
            <SessionNameEditor
              initialValue={active.name || active.label}
              placeholder={active.label}
              ariaLabel="Rename session"
              onCancel={() => setEditing(false)}
              onCommit={async (next) => {
                setEditing(false);
                const trimmed = next.trim();
                if (!active.name && trimmed === active.label) return;
                if (trimmed === (active.name ?? '')) return;
                await runAction(() => onRename!(active.id, trimmed));
              }}
            />
          </div>
        ) : (
          <div className="session-context-name" onDoubleClick={() => onRename && setEditing(true)}>
            <AgentLogoStatus provider={active.provider} status={active.status} busy={active.busy} size={14} />
            <strong className="session-context-label">{active.name || active.label}</strong>
            {onRename && (
              <Button
                variant="ghost"
                size="icon"
                className="session-context-rename size-5 rounded-full"
                title="Rename session"
                aria-label="Rename session"
                onClick={() => setEditing(true)}
              >
                <Pencil size={11} />
              </Button>
            )}
          </div>
        )}
      </div>
      <div className="session-context-right">
        <span className="session-context-cwd session-context-ghost" title={active.cwd}>
          {showWorktree ? (
            <>
              <span className="session-context-repo">{active.repoName || folderName(active.cwd)}</span>
              {active.worktree && (
                <span className="session-worktree-tag">worktree/{active.worktree}</span>
              )}
            </>
          ) : (
            folderName(active.cwd)
          )}
        </span>
        {active.status === 'exited' ? (
          <div className="session-context-actions">
            {active.provider === 'terminal' && (
              <Button variant="ghost" size="sm" className="h-6 rounded-full px-2.5 text-[11px] text-muted-foreground hover:text-foreground" title="Resume session" aria-label="Resume session" onClick={() => void runAction(() => onResume(active.id))}>
                <RotateCcw size={11} />
                <span>Resume</span>
              </Button>
            )}
            <Button variant="ghost" size="icon" className="size-6 rounded-full text-muted-foreground hover:text-foreground" title="Close session" aria-label="Close session" onClick={() => void runAction(() => onClose(active.id))}>
              <X size={12} />
            </Button>
          </div>
        ) : (
          <div className="session-context-actions">
            {active.busy || active.status === 'stopping' ? (
              <Button variant="ghost" size="sm" className="h-6 rounded-full bg-foreground/[0.08] px-2.5 text-[11px] text-foreground hover:bg-foreground/[0.14]" title="Stop session" aria-label="Stop session" disabled={active.status === 'stopping'} onClick={() => void runAction(() => onStop(active.id))}>
                {active.status === 'stopping' ? 'Stopping' : 'Stop'}
              </Button>
            ) : null}
            <Button variant="ghost" size="icon" className="size-6 rounded-full text-muted-foreground hover:text-foreground" title="Close session" aria-label="Close session" onClick={() => void runAction(() => onClose(active.id))}>
              <X size={12} />
            </Button>
          </div>
        )}
      </div>
    </div>
    )}
    {active.provider === 'terminal' ? (
      <Suspense fallback={<div className="agent-empty"><Loader variant="spinner" size={20} /></div>}>
        <AgentTerminal key={active.id} sessionId={active.id} dark={dark} />
      </Suspense>
    ) : (
      <Suspense fallback={<div className="agent-empty"><Loader variant="spinner" size={20} /></div>}>
        <AgentChat key={active.id} session={active} dark={dark} focusEntry={focusEntry} onBusyChange={(busy) => onBusyChange?.(active.id, busy)} onResumed={() => onResumed?.(active.id)} />
      </Suspense>
    )}
    {statusLabel && <div className="session-footer"><span>{statusLabel}</span></div>}
    {actionError && <p className="session-error" role="alert">{actionError}</p>}
  </div> : <div className="agent-empty"><Terminal size={24} strokeWidth={1.5} aria-hidden /><p>{error || 'Select or start a session.'}</p><Button variant="secondary" size="sm" className="h-8 border-0 bg-muted px-3.5 text-[13px] font-medium hover:opacity-85" onClick={onNew}><Plus size={15} /> New session</Button></div>;
}

function SessionTabBar({
  sessions,
  activeId,
  onSelect,
  onClose,
}: {
  sessions: AgentSession[];
  activeId?: string;
  onSelect: (id: string) => void;
  onClose: (id: string) => Promise<void>;
}) {
  const activeTabRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    activeTabRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeId]);

  if (!sessions.length) return null;

  return (
    <div className="child-tab-bar session-tab-bar" role="tablist" aria-label="Open agent session tabs">
      {sessions.map((session) => {
        const isActive = session.id === activeId;
        const displayName = session.name || folderName(session.cwd);
        return (
          <div
            key={session.id}
            ref={isActive ? activeTabRef : undefined}
            className={`workspace-tab${isActive ? ' active' : ''}`}
          >
            <WorkspaceButton
              role="tab"
              aria-selected={isActive}
              title={`${session.label} · ${displayName} (${session.cwd})`}
              className="tab-select"
              onClick={() => onSelect(session.id)}
            >
              <AgentLogoStatus provider={session.provider} status={session.status} busy={session.busy} size={12} />
              <span>{displayName}</span>
            </WorkspaceButton>
            <WorkspaceButton
              className="tab-close"
              title={`Close ${displayName} tab`}
              aria-label={`Close ${displayName} tab`}
              onClick={() => {
                void onClose(session.id);
              }}
            >
              <X size={12} strokeWidth={1.75} />
            </WorkspaceButton>
          </div>
        );
      })}
    </div>
  );
}

export function AgentFocusView({
  sessions,
  dark,
  focusEntry,
  onNew,
  onExit,
}: {
  sessions: ReturnType<typeof useAgentSessions>;
  dark: boolean;
  focusEntry?: { sessionId: string; entryId: string; nonce: number } | null;
  onNew: () => void;
  onExit: () => void;
}) {
  const openSessions = sessions.sessions.filter((session) => !session.closed || session.id === sessions.active?.id);
  const closedSessions = sessions.sessions.filter((session) => session.closed && session.id !== sessions.active?.id);
  const cardRefs = useRef(new Map<string, HTMLDivElement>());
  const focusScrollRef = useRef<HTMLDivElement>(null);
  const hydratedActiveRef = useRef(false);
  const prevActiveIdRef = useRef<string | undefined>(undefined);

  useScrollMemory(focusScrollRef, 'swe-focus-scroll', openSessions.length > 0);

  useEffect(() => {
    const id = sessions.active?.id;
    if (!id) return;
    if (!hydratedActiveRef.current) {
      hydratedActiveRef.current = true;
      prevActiveIdRef.current = id;
      return;
    }
    if (prevActiveIdRef.current === id) return;
    prevActiveIdRef.current = id;
    cardRefs.current.get(id)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [sessions.active?.id]);

  return (
    <div className="content-view agent-focus-view">
      <header className="content-heading">
        <div>
          <h2>Agent sessions</h2>
          <p>
            {openSessions.length
              ? openSessions.length === 1 ? '1 active session' : `${openSessions.length} active views side by side`
              : 'Focus on multiple agent sessions at once'}
          </p>
        </div>
        <div className="setup-header-actions">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="h-8 gap-1.5 border-0 bg-muted px-3 text-xs font-medium hover:opacity-85"
            onClick={onNew}
          >
            <Plus size={14} />
            <span>New session</span>
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            title="Exit agent focus mode"
            aria-label="Exit agent focus mode"
            onClick={onExit}
          >
            <X size={15} />
          </Button>
        </div>
      </header>

      {openSessions.length ? (
        <div ref={focusScrollRef} className="agent-focus-scroll">
          <div
            className={cn('agent-focus-grid', openSessions.length <= 2 && 'is-compact', openSessions.length === 1 && 'is-single', openSessions.length === 2 && 'is-two')}
          >
            {openSessions.map((session) => {
              const isFocused = session.id === sessions.active?.id;
              return (
                <Card
                  key={session.id}
                  ref={(node) => {
                    if (node) cardRefs.current.set(session.id, node);
                    else cardRefs.current.delete(session.id);
                  }}
                  variant="muted"
                  size="compact"
                  className={cn(
                    'agent-focus-card border-0 bg-popover/75 p-2 shadow-[var(--shadow-panel)] transition-[background-color,box-shadow] hover:bg-popover hover:shadow-[var(--shadow-float),inset_0_0_0_1px_var(--border-subtle)] focus-within:bg-popover focus-within:shadow-[var(--shadow-float),inset_0_0_0_1px_var(--border-subtle)]',
                    isFocused && 'is-focused',
                  )}
                  onPointerDown={() => {
                    if (!isFocused) sessions.select(session.id);
                  }}
                  onFocusCapture={() => {
                    if (!isFocused) sessions.select(session.id);
                  }}
                >
                  <SessionPanel
                    active={session}
                    dark={dark}
                    showWorktree
                    focusEntry={focusEntry?.sessionId === session.id ? focusEntry : null}
                    onNew={onNew}
                    onStop={sessions.stop}
                    onClose={sessions.close}
                    onResume={sessions.resume}
                    onResumed={sessions.markRunning}
                    onRename={sessions.rename}
                    onBusyChange={sessions.setBusy}
                    error={sessions.error}
                  />
                </Card>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="agent-empty">
          <Terminal size={24} strokeWidth={1.5} aria-hidden />
          <p>{sessions.error || 'Open sessions from the sidebar or start a new one.'}</p>
          <Button
            variant="secondary"
            size="sm"
            className="h-8 border-0 bg-muted px-3.5 text-[13px] font-medium hover:opacity-85"
            onClick={onNew}
          >
            <Plus size={15} /> New session
          </Button>
          {closedSessions.length > 0 && (
            <div className="agent-focus-recent">
              {closedSessions.slice(-6).reverse().map((session) => (
                <Button
                  key={session.id}
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 gap-1.5 px-2.5 text-xs"
                  onClick={() => sessions.select(session.id)}
                >
                  <ProviderLogo provider={session.provider} size={12} />
                  <span>{session.name || folderName(session.cwd)}</span>
                </Button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default function AgentPanel({ sessions, dark, focusEntry, onHide, onNew, layout }: {
  sessions: ReturnType<typeof useAgentSessions>; dark: boolean; focusEntry?: { sessionId: string; entryId: string; nonce: number } | null; onHide: () => void; onNew: () => void;
  layout: ReturnType<typeof useAgentDock>;
}) {
  const dockAction = layout.dock === 'right' ? 'Dock agent panel at bottom' : 'Dock agent panel on right';
  const DockIcon = layout.dock === 'right' ? PanelBottom : PanelRight;
  const openTabs = sessions.sessions.filter((session) => !session.closed || session.id === sessions.active?.id);

  return (
    <div className="agent-dock">
      <AgentSplitter layout={layout} />
        <aside id="agent-panel" className="surface-panel agent-panel" aria-label="Agent session workspace">
          <header className="panel-heading">
            <div className="panel-title"><span>Agent sessions</span></div>
            <div className="session-toolbar">
              <Button variant="ghost" size="icon" title="New agent session" aria-label="New agent session" onClick={onNew}><Plus size={16} /></Button>
              <Button variant="ghost" size="icon" title={dockAction} aria-label={dockAction} onClick={layout.toggle}><DockIcon size={16} /></Button>
              <Button variant="ghost" size="icon" title="Hide agent panel" aria-label="Hide agent panel" onClick={onHide}><X size={15} /></Button>
            </div>
          </header>
          <SessionTabBar
            sessions={openTabs}
            activeId={sessions.active?.id}
            onSelect={sessions.select}
            onClose={sessions.close}
          />
          <SessionPanel active={sessions.active} dark={dark} showHeader={false} focusEntry={focusEntry && sessions.active?.id === focusEntry.sessionId ? focusEntry : null} onNew={onNew} onStop={sessions.stop} onClose={sessions.close} onResume={sessions.resume} onResumed={sessions.markRunning} onRename={sessions.rename} onBusyChange={sessions.setBusy} error={sessions.error} />
        </aside>
    </div>
  );
}
