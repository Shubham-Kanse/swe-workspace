import { useCallback, useEffect, useRef, useState } from 'react';

export type UsageProviderId = 'codex' | 'claude' | 'kiro' | 'cursor' | 'opencode';

export interface AgentUsageWindow {
  id: string;
  label: string;
  usedPercent: number;
  remainingPercent: number;
  windowMinutes: number | null;
  resetsAt: number | null;
}

export interface AgentUsageMetric {
  label: string;
  value: string;
}

export interface AgentUsageItem {
  provider: UsageProviderId;
  label: string;
  installed: boolean;
  configured: boolean;
  statusLabel: string;
  plan?: string;
  account?: string;
  percent: number | null;
  windows: AgentUsageWindow[];
  metrics: AgentUsageMetric[];
  note?: string;
  updatedAt: number;
}

interface UsagePayload {
  agents: AgentUsageItem[];
  updatedAt: number;
}

async function fetchUsage(refresh = false): Promise<UsagePayload> {
  const path = refresh ? '/api/agent-usage/refresh' : '/api/agent-usage';
  const response = await fetch(path, {
    method: refresh ? 'POST' : 'GET',
    headers: { 'X-SWE-Workspace': 'agent-usage' },
  });
  if (!response.headers.get('Content-Type')?.includes('application/json')) {
    throw new Error('The local usage server is unavailable.');
  }
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? 'Failed to load agent usage.');
  return data as UsagePayload;
}

export function useAgentUsage(refreshSignal?: unknown) {
  const [agents, setAgents] = useState<AgentUsageItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const mountedRef = useRef(true);
  const firstSignalRef = useRef(true);
  const requestSeqRef = useRef(0);

  const load = useCallback(async (forceRefresh = false) => {
    const seq = ++requestSeqRef.current;
    if (forceRefresh) setRefreshing(true);
    try {
      const payload = await fetchUsage(forceRefresh);
      if (mountedRef.current && seq === requestSeqRef.current) {
        setAgents(payload.agents);
      }
    } catch {
      // Keep last known usage snapshot if a background poll fails transiently.
    } finally {
      if (mountedRef.current && seq === requestSeqRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void load(false);

    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void load(false);
      }
    }, 15_000);

    const handleFocus = () => {
      void load(false);
    };
    const handleAuthChanged = () => {
      void load(true);
    };
    window.addEventListener('focus', handleFocus);
    window.addEventListener('swe-agent-auth-changed', handleAuthChanged);

    return () => {
      mountedRef.current = false;
      window.clearInterval(interval);
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('swe-agent-auth-changed', handleAuthChanged);
    };
  }, [load]);

  useEffect(() => {
    if (firstSignalRef.current) {
      firstSignalRef.current = false;
      return;
    }
    const timer = window.setTimeout(() => {
      void load(true);
    }, 600);
    return () => window.clearTimeout(timer);
  }, [load, refreshSignal]);

  const refresh = useCallback(() => load(true), [load]);

  return { agents, loading, refreshing, refresh };
}
