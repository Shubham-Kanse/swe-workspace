import { useCallback, useEffect, useState } from 'react';
import type { AgentAuthStatus } from '@/agent-auth-api';

export type QuickAiProvider = 'codex' | 'claude' | 'kiro';
export type DefaultAiAgentChoice = QuickAiProvider;

export interface QuickAiModelSelection {
  model?: string;
  effort?: string;
}

interface StoredAiSettings {
  choice?: DefaultAiAgentChoice;
  models: Partial<Record<QuickAiProvider, QuickAiModelSelection>>;
}

export const QUICK_AI_PROVIDER_ORDER: QuickAiProvider[] = ['codex', 'claude', 'kiro'];

export const QUICK_AI_META: Record<
  QuickAiProvider,
  { label: string; fastModelId: string; fastModelLabel: string; fastEffort?: string }
> = {
  codex: {
    label: 'Codex',
    fastModelId: 'gpt-6-luna',
    fastModelLabel: 'GPT-6 Luna',
    fastEffort: 'low',
  },
  claude: {
    label: 'Claude Code',
    fastModelId: 'haiku',
    fastModelLabel: 'Claude Haiku',
    fastEffort: 'low',
  },
  kiro: {
    label: 'Kiro',
    fastModelId: 'claude-haiku-4.5',
    fastModelLabel: 'claude-haiku-4.5',
  },
};

const STORAGE_KEY = 'swe-workspace-default-ai-v1';
const CHANGE_EVENT = 'swe-workspace-ai-changed';

function isValidChoice(value: unknown): value is DefaultAiAgentChoice {
  return value === 'codex' || value === 'claude' || value === 'kiro';
}

function readSettings(): StoredAiSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { models: {} };
    if (isValidChoice(raw)) return { choice: raw, models: {} };
    const parsed = JSON.parse(raw) as Partial<StoredAiSettings> | null;
    if (parsed && typeof parsed === 'object') {
      return {
        choice: isValidChoice(parsed.choice) ? parsed.choice : undefined,
        models: parsed.models && typeof parsed.models === 'object' ? parsed.models : {},
      };
    }
  } catch {
    // Storage may be disabled.
  }
  return { models: {} };
}

function writeSettings(next: StoredAiSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Storage may be disabled.
  }
  window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: next }));
}

export function getDefaultAiAgent(): DefaultAiAgentChoice | undefined {
  return readSettings().choice;
}

export function setDefaultAiAgent(choice: DefaultAiAgentChoice): void {
  const current = readSettings();
  writeSettings({ ...current, choice });
}

export function resolveDefaultAiAgent(
  choice: DefaultAiAgentChoice | undefined,
  authProviders: AgentAuthStatus[],
): QuickAiProvider {
  if (choice) return choice;
  const signedIn = QUICK_AI_PROVIDER_ORDER.find((id) =>
    authProviders.some((p) => p.provider === id && p.installed && p.loggedIn),
  );
  if (signedIn) return signedIn;
  const installed = QUICK_AI_PROVIDER_ORDER.find((id) =>
    authProviders.some((p) => p.provider === id && p.installed),
  );
  return installed ?? 'codex';
}

export function useDefaultAiAgent() {
  const [settings, setSettings] = useState<StoredAiSettings>(readSettings);

  useEffect(() => {
    const onChanged = () => setSettings(readSettings());
    window.addEventListener(CHANGE_EVENT, onChanged);
    window.addEventListener('storage', onChanged);
    return () => {
      window.removeEventListener(CHANGE_EVENT, onChanged);
      window.removeEventListener('storage', onChanged);
    };
  }, []);

  const setChoice = useCallback((choice: DefaultAiAgentChoice) => {
    const current = readSettings();
    const next = { ...current, choice };
    writeSettings(next);
    setSettings(next);
  }, []);

  const setModelSelection = useCallback((provider: QuickAiProvider, selection: QuickAiModelSelection) => {
    const current = readSettings();
    const next: StoredAiSettings = {
      ...current,
      models: {
        ...current.models,
        [provider]: selection,
      },
    };
    writeSettings(next);
    setSettings(next);
  }, []);

  const getSelection = useCallback(
    (provider: QuickAiProvider): QuickAiModelSelection => {
      const saved = settings.models[provider];
      const meta = QUICK_AI_META[provider];
      return {
        model: saved?.model || meta.fastModelId,
        effort: saved?.effort ?? meta.fastEffort,
      };
    },
    [settings.models],
  );

  return {
    choice: settings.choice,
    models: settings.models,
    setChoice,
    setModelSelection,
    getSelection,
  };
}
