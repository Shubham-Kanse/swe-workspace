import { useEffect, useRef, useState } from 'react';
import type { ChatModelCatalog, ChatModelSelection } from './chat-protocol';

export interface AgentProvider { id: string; label: string; executable: string }
export interface AgentSession { id: string; provider: string; label: string; name?: string; cwd: string; repoName?: string; worktree?: string; status: 'running' | 'stopping' | 'exited'; exitCode?: number; busy?: boolean; closed?: boolean }
export interface SessionSearchMatch {
  entryId?: string;
  role: 'user' | 'assistant' | 'activity' | 'command' | 'notice' | 'terminal';
  snippet: string;
}
export interface SessionSearchHit {
  session: AgentSession;
  matchedTitle: boolean;
  matchedContent: boolean;
  matchCount: number;
  matches: SessionSearchMatch[];
  latestSnippet?: string;
}
interface SessionList { providers: AgentProvider[]; sessions: AgentSession[]; defaultCwd: string }

async function request<T>(path = '', options?: RequestInit): Promise<T> {
  const response = await fetch(`/api/agent-sessions${path}`, {
    ...options,
    headers: { 'X-SWE-Workspace': 'agent-session', 'Content-Type': 'application/json', ...options?.headers },
  });
  if (!response.headers.get('Content-Type')?.includes('application/json')) {
    throw new Error('The local session server is unavailable.');
  }
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? 'Session operation failed.');
  return data;
}

export function updateChat(id: string, action: 'prompt' | 'interrupt' | 'permission', body?: object) {
  return request<{ ok: boolean }>(`/${id}/${action}`, { method: 'POST', body: JSON.stringify(body) });
}

export function getChatModels(id: string, signal?: AbortSignal) {
  return request<ChatModelCatalog>(`/${id}/models`, { signal });
}

export function setChatModel(id: string, selection: ChatModelSelection) {
  return request<{ ok: boolean }>(`/${id}/models`, { method: 'POST', body: JSON.stringify(selection) });
}

const ACTIVE_SESSION_KEY = 'swe-agent-active-id-v1';

function loadActiveSessionId(): string | null | undefined {
  try {
    const raw = window.localStorage.getItem(ACTIVE_SESSION_KEY);
    if (raw === null) return undefined;
    return raw === '__none__' ? null : raw;
  } catch {
    return undefined;
  }
}

function saveActiveSessionId(value: string | null | undefined) {
  try {
    if (value === undefined) window.localStorage.removeItem(ACTIVE_SESSION_KEY);
    else window.localStorage.setItem(ACTIVE_SESSION_KEY, value === null ? '__none__' : value);
  } catch {
    // ignore storage failures
  }
}

export function resumeChatSession(id: string) {
  return request<AgentSession>(`/${id}/resume`, { method: 'POST' });
}

export function useAgentSessions() {
  const [data, setData] = useState<SessionList>({ providers: [], sessions: [], defaultCwd: '' });
  const [hasLoaded, setHasLoaded] = useState(false);
  const [error, setError] = useState('');
  const [activeId, setActiveId] = useState<string | null | undefined>(loadActiveSessionId);
  const revision = useRef(0);
  const localBusyRef = useRef(new Set<string>());

  useEffect(() => {
    saveActiveSessionId(activeId);
  }, [activeId]);

  useEffect(() => {
    const controller = new AbortController();
    let pending = false;
    async function refresh() {
      if (pending) return;
      pending = true;
      const currentRevision = revision.current;
      try {
        const result = await request<SessionList>('', { signal: controller.signal });
        if (!controller.signal.aborted && revision.current === currentRevision) {
          const merged: SessionList = {
            ...result,
            sessions: result.sessions.map((item) =>
              localBusyRef.current.has(item.id) ? { ...item, busy: true } : item,
            ),
          };
          setData((previous) => JSON.stringify(previous) === JSON.stringify(merged) ? previous : merged);
          setHasLoaded(true);
          setError('');
        }
      } catch (error) {
        if (!controller.signal.aborted) setError(error instanceof Error ? error.message : 'Cannot reach the local session server.');
      } finally { pending = false; }
    }
    void refresh();
    const interval = window.setInterval(refresh, 2000);
    return () => { controller.abort(); window.clearInterval(interval); };
  }, []);

  const openSessions = data.sessions.filter((session) => !session.closed);
  const fallbackSession = openSessions.filter((session) => session.provider !== 'terminal').at(-1) ?? null;
  const matchedSession = typeof activeId === 'string'
    ? data.sessions.find((session) => session.id === activeId) ?? null
    : null;

  useEffect(() => {
    if (!hasLoaded || typeof activeId !== 'string') return;
    if (!matchedSession) {
      setActiveId(fallbackSession?.id ?? null);
    }
  }, [activeId, fallbackSession?.id, hasLoaded, matchedSession]);

  const active = matchedSession
    ?? (activeId === undefined || (hasLoaded && typeof activeId === 'string' && !matchedSession) ? fallbackSession : null)
    ?? null;

  function select(id: string) {
    setActiveId(id);
    const target = data.sessions.find((session) => session.id === id);
    if (target?.closed) {
      revision.current += 1;
      setData((previous) => ({
        ...previous,
        sessions: previous.sessions.map((item) => item.id === id ? { ...item, closed: false } : item),
      }));
      void request<AgentSession>(`/${id}/open`, { method: 'POST' })
        .then((session) => {
          revision.current += 1;
          setData((previous) => ({
            ...previous,
            sessions: previous.sessions.map((item) => item.id === id ? session : item),
          }));
        })
        .catch(() => { /* The periodic refresh reconciles state. */ });
    }
  }

  async function create(provider: string, cwd: string, options?: { name?: string; initialPrompt?: string }) {
    const session = await request<AgentSession>('', {
      method: 'POST',
      body: JSON.stringify({ provider, cwd, cols: 80, rows: 24, ...options }),
    });
    revision.current += 1;
    setData((previous) => ({ ...previous, sessions: [...previous.sessions.filter((item) => item.id !== session.id), session] }));
    setActiveId(session.id);
    return session;
  }
  async function stop(id: string) {
    const session = await request<AgentSession>(`/${id}/stop`, { method: 'POST' });
    revision.current += 1;
    setData((previous) => ({ ...previous, sessions: previous.sessions.map((item) => item.id === id ? session : item) }));
  }
  async function close(id: string) {
    const session = await request<AgentSession>(`/${id}/close`, { method: 'POST' });
    revision.current += 1;
    const nextOpen = data.sessions.filter((item) => item.id !== id && !item.closed && item.provider !== 'terminal').at(-1)?.id ?? null;
    setData((previous) => ({ ...previous, sessions: previous.sessions.map((item) => item.id === id ? session : item) }));
    setActiveId((previous) => previous === id || previous === undefined ? nextOpen : previous);
  }
  async function resume(id: string) {
    const session = await request<AgentSession>(`/${id}/resume`, { method: 'POST' });
    revision.current += 1;
    setData((previous) => ({ ...previous, sessions: previous.sessions.map((item) => item.id === id ? session : item) }));
    setActiveId(id);
  }
  async function remove(id: string) {
    await request(`/${id}`, { method: 'DELETE' });
    revision.current += 1;
    setData((previous) => ({ ...previous, sessions: previous.sessions.filter((item) => item.id !== id) }));
    setActiveId((previous) => previous === id ? null : previous);
  }
  async function rename(id: string, name: string) {
    const session = await request<AgentSession>(`/${id}/rename`, { method: 'POST', body: JSON.stringify({ name }) });
    revision.current += 1;
    setData((previous) => ({ ...previous, sessions: previous.sessions.map((item) => item.id === id ? session : item) }));
  }
  function setBusy(id: string, busy: boolean) {
    if (busy) localBusyRef.current.add(id);
    else localBusyRef.current.delete(id);
    revision.current += 1;
    setData((previous) => {
      const target = previous.sessions.find((item) => item.id === id);
      if (!target) return previous;
      const needsResume = busy && target.status === 'exited';
      if (Boolean(target.busy) === busy && !needsResume) return previous;
      return {
        ...previous,
        sessions: previous.sessions.map((item) => item.id === id
          ? { ...item, busy, ...(needsResume ? { status: 'running' as const, closed: false, exitCode: undefined } : {}) }
          : item),
      };
    });
  }
  function markRunning(id: string) {
    revision.current += 1;
    setData((previous) => {
      const target = previous.sessions.find((item) => item.id === id);
      if (!target || (target.status === 'running' && !target.closed)) return previous;
      return {
        ...previous,
        sessions: previous.sessions.map((item) => item.id === id ? { ...item, status: 'running', closed: false, exitCode: undefined } : item),
      };
    });
  }
  return { ...data, error, active, select, create, stop, close, resume, remove, rename, setBusy, markRunning };
}

export function filterSessionHitsLocally(sessions: AgentSession[], query: string): SessionSearchHit[] {
  const tokens = [...new Set(query.trim().toLowerCase().split(/\s+/).filter(Boolean))];
  if (!tokens.length) {
    return [...sessions]
      .reverse()
      .map((session) => ({
        session,
        matchedTitle: false,
        matchedContent: false,
        matchCount: 0,
        matches: [],
      }));
  }
  const hits: SessionSearchHit[] = [];
  for (let i = sessions.length - 1; i >= 0; i -= 1) {
    const session = sessions[i];
    const folder = session.cwd.split('/').filter(Boolean).at(-1) ?? session.cwd;
    const text = [
      session.name,
      session.label,
      session.provider,
      session.repoName,
      session.worktree,
      folder,
      session.cwd,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    if (tokens.every((token) => text.includes(token))) {
      hits.push({
        session,
        matchedTitle: true,
        matchedContent: false,
        matchCount: 0,
        matches: [],
      });
    }
  }
  return hits;
}

export function useSessionSearch(query: string, sessions: AgentSession[], enabled: boolean) {
  const [hits, setHits] = useState<SessionSearchHit[]>(() => filterSessionHitsLocally(sessions, query));
  const [resolvedQuery, setResolvedQuery] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const sessionSignature = sessions
    .map((session) => `${session.id}:${session.name ?? ''}:${session.status}:${session.closed ? '1' : '0'}:${session.busy ? '1' : '0'}`)
    .join('|');

  useEffect(() => {
    if (!enabled) {
      setLoading(false);
      return;
    }

    const trimmed = query.trim();
    const controller = new AbortController();
    setLoading(true);

    const runSearch = async () => {
      try {
        const params = new URLSearchParams();
        if (trimmed) params.set('q', trimmed);
        const suffix = params.toString() ? `/search?${params.toString()}` : '/search';
        const result = await request<{ query: string; hits: SessionSearchHit[] }>(suffix, {
          signal: controller.signal,
        });
        if (!controller.signal.aborted) {
          setHits(result.hits);
          setResolvedQuery(trimmed);
          setLoading(false);
        }
      } catch {
        if (!controller.signal.aborted) {
          setHits(filterSessionHitsLocally(sessions, trimmed));
          setLoading(false);
        }
      }
    };

    const delay = trimmed ? 80 : 0;
    const timer = window.setTimeout(() => {
      void runSearch();
    }, delay);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [enabled, query, sessionSignature]);

  const trimmed = query.trim();
  const effectiveHits = useMemoFallback(hits, resolvedQuery, trimmed, sessions);
  return { hits: effectiveHits, loading, resolved: resolvedQuery === trimmed };
}

function useMemoFallback(
  serverHits: SessionSearchHit[],
  resolvedQuery: string | null,
  trimmedQuery: string,
  sessions: AgentSession[],
): SessionSearchHit[] {
  if (resolvedQuery === trimmedQuery) return serverHits;
  const local = filterSessionHitsLocally(sessions, trimmedQuery);
  const byId = new Map(local.map((hit) => [hit.session.id, hit]));
  const tokens = [...new Set(trimmedQuery.toLowerCase().split(/\s+/).filter(Boolean))];
  if (!tokens.length) return local;
  for (const hit of serverHits) {
    if (byId.has(hit.session.id)) continue;
    const stillMatchesContent = hit.matches.some((match) => {
      const lower = match.snippet.toLowerCase();
      return tokens.every((token) => lower.includes(token));
    });
    if (stillMatchesContent) byId.set(hit.session.id, hit);
  }
  return [...byId.values()];
}
