import { useCallback, useEffect, useRef, useState } from 'react';

export type AuthProviderId = 'codex' | 'claude' | 'kiro' | 'cursor' | 'opencode';

export interface AuthModeOption {
  id: string;
  label: string;
  description?: string;
}

export interface AuthFlowState {
  state: 'running' | 'success' | 'error' | 'cancelled';
  mode: string;
  url?: string;
  code?: string;
  message?: string;
  startedAt: number;
  finishedAt?: number;
}

export interface AgentAuthStatus {
  provider: AuthProviderId;
  label: string;
  installed: boolean;
  loggedIn: boolean;
  supportsAuth: boolean;
  account?: string;
  method?: string;
  plan?: string;
  modes: AuthModeOption[];
  flow?: AuthFlowState;
  updatedAt: number;
}

export interface LoginParams {
  provider: AuthProviderId;
  mode?: string;
  email?: string;
  identityProvider?: string;
  region?: string;
  apiKey?: string;
}

export const AUTH_CHANGED_EVENT = 'swe-agent-auth-changed';
const AUTH_CACHE_KEY = 'swe-agent-auth-v1';
let memoryAuthCache: AgentAuthStatus[] | null = null;

function readCachedAuth(): AgentAuthStatus[] {
  if (memoryAuthCache) return memoryAuthCache;
  try {
    const raw = localStorage.getItem(AUTH_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      memoryAuthCache = parsed as AgentAuthStatus[];
      return memoryAuthCache;
    }
  } catch {
    // Ignore storage errors.
  }
  return [];
}

function writeCachedAuth(providers: AgentAuthStatus[]) {
  memoryAuthCache = providers;
  try {
    localStorage.setItem(AUTH_CACHE_KEY, JSON.stringify(providers));
  } catch {
    // Ignore storage errors.
  }
}

export function emitAuthChanged(provider?: AuthProviderId) {
  window.dispatchEvent(new CustomEvent(AUTH_CHANGED_EVENT, { detail: { provider } }));
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      'X-SWE-Workspace': 'agent-auth',
      ...(init?.headers ?? {}),
    },
  });
  if (!response.headers.get('Content-Type')?.includes('application/json')) {
    throw new Error('The local authentication service is unavailable.');
  }
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? 'Authentication request failed.');
  return data as T;
}

export async function listAgentAuth(): Promise<{ providers: AgentAuthStatus[]; updatedAt: number }> {
  return requestJson('/api/agent-auth', { method: 'GET' });
}

export async function startAgentLogin(params: LoginParams): Promise<AgentAuthStatus> {
  const status = await requestJson<AgentAuthStatus>('/api/agent-auth/login', {
    method: 'POST',
    body: JSON.stringify(params),
  });
  if (status.loggedIn) emitAuthChanged(params.provider);
  return status;
}

export async function cancelAgentLogin(provider: AuthProviderId): Promise<AgentAuthStatus> {
  return requestJson<AgentAuthStatus>('/api/agent-auth/cancel', {
    method: 'POST',
    body: JSON.stringify({ provider }),
  });
}

export async function logoutAgent(provider: AuthProviderId): Promise<AgentAuthStatus> {
  const status = await requestJson<AgentAuthStatus>('/api/agent-auth/logout', {
    method: 'POST',
    body: JSON.stringify({ provider }),
  });
  emitAuthChanged(provider);
  return status;
}

export function isAuthErrorText(text: string): boolean {
  return /not logged in|please log(?:in| in)|sign in|\/login\b|kiro-cli login|codex login|claude auth login|unauthorized|authentication_error|invalid api key|invalid_api_key/i.test(
    text,
  );
}

export function useAgentAuth(filterProvider?: string) {
  const [providers, setProviders] = useState<AgentAuthStatus[]>(readCachedAuth);
  const [loading, setLoading] = useState(() => readCachedAuth().length === 0);
  const mountedRef = useRef(true);
  const prevLoginState = useRef(new Map<string, boolean>());

  const refresh = useCallback(async () => {
    try {
      const payload = await listAgentAuth();
      if (!mountedRef.current) return;
      for (const item of payload.providers) {
        const wasLoggedIn = prevLoginState.current.get(item.provider);
        prevLoginState.current.set(item.provider, item.loggedIn);
        if (wasLoggedIn !== undefined && wasLoggedIn !== item.loggedIn) {
          emitAuthChanged(item.provider);
        }
      }
      writeCachedAuth(payload.providers);
      setProviders(payload.providers);
    } catch {
      // Preserve last snapshot on transient errors.
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void refresh();

    const handleChanged = () => {
      void refresh();
    };
    const handleFocus = () => {
      void refresh();
    };

    window.addEventListener(AUTH_CHANGED_EVENT, handleChanged);
    window.addEventListener('focus', handleFocus);
    return () => {
      mountedRef.current = false;
      window.removeEventListener(AUTH_CHANGED_EVENT, handleChanged);
      window.removeEventListener('focus', handleFocus);
    };
  }, [refresh]);

  const anyRunning = providers.some((item) => item.flow?.state === 'running');
  useEffect(() => {
    if (!anyRunning) return;
    const timer = window.setInterval(() => {
      void refresh();
    }, 1000);
    return () => window.clearInterval(timer);
  }, [anyRunning, refresh]);

  const byProvider = filterProvider
    ? providers.find((item) => item.provider === filterProvider)
    : undefined;

  return { providers, current: byProvider, loading, refresh };
}
