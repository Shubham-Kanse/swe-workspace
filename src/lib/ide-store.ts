import { useSyncExternalStore } from 'react';

export interface NavHistoryEntry {
  repoPath: string;
  repoName: string;
  path: string;
  name: string;
  line: number;
  snippet: string;
  timestamp: number;
}

export interface AgentCodeNote {
  id: string;
  repoPath: string;
  path: string;
  line: number;
  endLine: number;
  snippet: string;
  note: string;
  createdAt: number;
  attachedSessionId?: string;
}

export interface ReviewComment {
  id: string;
  repoPath: string;
  path: string;
  line: number;
  body: string;
  createdAt: number;
}

export interface Breakpoint {
  id: string;
  repoPath: string;
  path: string;
  line: number;
  condition?: string;
  logMessage?: string;
  enabled: boolean;
}

export interface LocalSnapshot {
  id: string;
  repoPath: string;
  path: string;
  content: string;
  label: string;
  timestamp: number;
}

export interface AiDiffProposal {
  id: string;
  repoPath: string;
  path: string;
  title: string;
  original: string;
  proposed: string;
  createdAt: number;
}

export interface AgentPreset {
  id: string;
  name: string;
  provider: string;
  model?: string;
  mode?: string;
  reasoningEffort?: string;
}

interface IdeState {
  history: NavHistoryEntry[];
  historyIndex: number;
  recentLocations: NavHistoryEntry[];
  notes: AgentCodeNote[];
  reviewComments: ReviewComment[];
  breakpoints: Breakpoint[];
  watches: string[];
  localSnapshots: LocalSnapshot[];
  aiDiffs: AiDiffProposal[];
  presets: AgentPreset[];
}

const STORAGE_KEY = 'swe-ide-state-v1';

const DEFAULT_STATE: IdeState = {
  history: [],
  historyIndex: -1,
  recentLocations: [],
  notes: [],
  reviewComments: [],
  breakpoints: [],
  watches: [],
  localSnapshots: [],
  aiDiffs: [],
  presets: [],
};

function loadState(): IdeState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_STATE;
    const parsed = JSON.parse(raw) as Partial<IdeState>;
    return {
      history: Array.isArray(parsed.history) ? parsed.history.slice(-60) : [],
      historyIndex: typeof parsed.historyIndex === 'number' ? parsed.historyIndex : -1,
      recentLocations: Array.isArray(parsed.recentLocations) ? parsed.recentLocations.slice(0, 40) : [],
      notes: Array.isArray(parsed.notes) ? parsed.notes : [],
      reviewComments: Array.isArray(parsed.reviewComments) ? parsed.reviewComments : [],
      breakpoints: Array.isArray(parsed.breakpoints) ? parsed.breakpoints : [],
      watches: Array.isArray(parsed.watches) ? parsed.watches : [],
      localSnapshots: Array.isArray(parsed.localSnapshots) ? parsed.localSnapshots.slice(0, 60) : [],
      aiDiffs: Array.isArray(parsed.aiDiffs) ? parsed.aiDiffs.slice(0, 20) : [],
      presets: Array.isArray(parsed.presets) ? parsed.presets : [],
    };
  } catch {
    return DEFAULT_STATE;
  }
}

let state: IdeState = loadState();
const listeners = new Set<() => void>();

function emit() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      ...state,
      // Cap snapshots persisted to localStorage to stay lightweight
      localSnapshots: state.localSnapshots.slice(0, 25).map((s) => ({ ...s, content: s.content.slice(0, 80_000) })),
    }));
  } catch { /* optional */ }
  for (const l of listeners) l();
}

function update(fn: (prev: IdeState) => IdeState) {
  state = fn(state);
  emit();
}

export function useIdeStore() {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => state,
  );
}

export function getIdeState() {
  return state;
}

export function recordNavLocation(entry: Omit<NavHistoryEntry, 'timestamp'>) {
  const full: NavHistoryEntry = { ...entry, timestamp: Date.now() };
  update((prev) => {
    const last = prev.history[prev.historyIndex];
    const same = last && last.repoPath === entry.repoPath && last.path === entry.path && Math.abs(last.line - entry.line) <= 2;
    const base = prev.history.slice(0, prev.historyIndex + 1);
    const history = same ? base : [...base, full].slice(-60);
    const filteredRecent = prev.recentLocations.filter(
      (r) => !(r.repoPath === entry.repoPath && r.path === entry.path && Math.abs(r.line - entry.line) <= 2),
    );
    return {
      ...prev,
      history,
      historyIndex: history.length - 1,
      recentLocations: [full, ...filteredRecent].slice(0, 40),
    };
  });
}

export function stepNavHistory(delta: -1 | 1): NavHistoryEntry | null {
  const nextIndex = state.historyIndex + delta;
  if (nextIndex < 0 || nextIndex >= state.history.length) return null;
  update((prev) => ({ ...prev, historyIndex: nextIndex }));
  return state.history[nextIndex] ?? null;
}

export function addAgentNote(note: Omit<AgentCodeNote, 'id' | 'createdAt'>): AgentCodeNote {
  const created: AgentCodeNote = {
    ...note,
    id: `note-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    createdAt: Date.now(),
  };
  update((prev) => ({ ...prev, notes: [created, ...prev.notes] }));
  return created;
}

export function removeAgentNote(id: string) {
  update((prev) => ({ ...prev, notes: prev.notes.filter((n) => n.id !== id) }));
}

export function markNoteAttached(id: string, sessionId: string) {
  update((prev) => ({
    ...prev,
    notes: prev.notes.map((n) => (n.id === id ? { ...n, attachedSessionId: sessionId } : n)),
  }));
}

export function addReviewComment(comment: Omit<ReviewComment, 'id' | 'createdAt'>) {
  const created: ReviewComment = {
    ...comment,
    id: `rev-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    createdAt: Date.now(),
  };
  update((prev) => ({ ...prev, reviewComments: [created, ...prev.reviewComments] }));
  return created;
}

export function removeReviewComment(id: string) {
  update((prev) => ({ ...prev, reviewComments: prev.reviewComments.filter((c) => c.id !== id) }));
}

export function toggleBreakpoint(repoPath: string, path: string, line: number) {
  update((prev) => {
    const existing = prev.breakpoints.find((b) => b.repoPath === repoPath && b.path === path && b.line === line);
    if (existing) {
      return { ...prev, breakpoints: prev.breakpoints.filter((b) => b.id !== existing.id) };
    }
    return {
      ...prev,
      breakpoints: [
        ...prev.breakpoints,
        { id: `bp-${Date.now()}-${line}`, repoPath, path, line, enabled: true },
      ],
    };
  });
}

export function updateBreakpoint(id: string, patch: Partial<Pick<Breakpoint, 'condition' | 'logMessage' | 'enabled'>>) {
  update((prev) => ({
    ...prev,
    breakpoints: prev.breakpoints.map((b) => (b.id === id ? { ...b, ...patch } : b)),
  }));
}

export function addWatch(expr: string) {
  const clean = expr.trim();
  if (!clean) return;
  update((prev) => ({ ...prev, watches: prev.watches.includes(clean) ? prev.watches : [...prev.watches, clean] }));
}

export function removeWatch(expr: string) {
  update((prev) => ({ ...prev, watches: prev.watches.filter((w) => w !== expr) }));
}

export function saveLocalSnapshot(repoPath: string, path: string, content: string, label = 'Saved') {
  update((prev) => {
    const latest = prev.localSnapshots.find((s) => s.repoPath === repoPath && s.path === path);
    if (latest && latest.content === content) return prev;
    const snap: LocalSnapshot = {
      id: `snap-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      repoPath,
      path,
      content,
      label,
      timestamp: Date.now(),
    };
    return { ...prev, localSnapshots: [snap, ...prev.localSnapshots].slice(0, 60) };
  });
}

export function addAiDiffProposal(proposal: Omit<AiDiffProposal, 'id' | 'createdAt'>): AiDiffProposal {
  const item: AiDiffProposal = {
    ...proposal,
    id: `diff-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    createdAt: Date.now(),
  };
  update((prev) => ({ ...prev, aiDiffs: [item, ...prev.aiDiffs].slice(0, 20) }));
  return item;
}

export function removeAiDiffProposal(id: string) {
  update((prev) => ({ ...prev, aiDiffs: prev.aiDiffs.filter((d) => d.id !== id) }));
}

export function saveAgentPreset(preset: Omit<AgentPreset, 'id'>) {
  const item: AgentPreset = { ...preset, id: `preset-${Date.now()}` };
  update((prev) => ({ ...prev, presets: [...prev.presets, item] }));
  return item;
}

export function removeAgentPreset(id: string) {
  update((prev) => ({ ...prev, presets: prev.presets.filter((p) => p.id !== id) }));
}
