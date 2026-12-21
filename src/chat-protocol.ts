export interface ChatCommand {
  name: string;
  description: string;
  argumentHint?: string;
}

export interface ChatModel {
  id: string;
  label: string;
  detail?: string;
  efforts: string[];
  defaultEffort?: string;
}

export interface ChatModelSelection {
  model: string;
  effort?: string;
  mode?: 'default' | 'plan';
}

export interface ChatModelCatalog {
  models: ChatModel[];
  selection?: ChatModelSelection;
  modes?: boolean;
}

export interface ChatQuestion {
  id: string;
  label: string;
  options?: string[];
  allowOther?: boolean;
  secret?: boolean;
}

export type ChatActivityKind = 'thinking' | 'tool' | 'search' | 'step' | 'trace';
export type ChatActivityStatus = 'active' | 'complete' | 'failed';

export interface ChatActivitySearchResult {
  id: string;
  title: string;
  domain?: string;
  url?: string;
}

export interface ChatActivityMeta {
  kind: ChatActivityKind;
  action?: string;
  target?: string;
  status?: ChatActivityStatus;
  additions?: number;
  deletions?: number;
  exitCode?: number;
  startedAt?: number;
  endedAt?: number;
  durationMs?: number;
  query?: string;
  results?: ChatActivitySearchResult[];
  moreCount?: number;
  meta?: string;
}

export interface ChatEntry {
  id: string;
  role: 'user' | 'assistant' | 'activity' | 'notice';
  text: string;
  channel?: 'command';
  detail?: string;
  activity?: ChatActivityMeta;
  permission?: { options: { id: string; label: string }[] };
  questions?: ChatQuestion[];
}

export interface ChatUpdate {
  type: 'chat';
  entries: ChatEntry[];
  busy: boolean;
  commands?: ChatCommand[];
  canSteer?: boolean;
  model?: string;
  modelLabel?: string;
  effort?: string;
  mode?: 'default' | 'plan';
  canSelectModel?: boolean;
}
