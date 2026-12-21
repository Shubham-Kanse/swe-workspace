import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { List, Wrench } from 'lucide-react';
import { BorderBeam } from 'border-beam';
import { ArrowUp, Plus, X } from '@/components/icons';
import {
  AgentActivity,
  type AgentActivityItem,
  type AgentActivityTrace,
  type AgentExecutionStatus,
} from '@/components/agents/agent-activity';
import { ThinkingShimmer } from '@/components/agents/loading-states/thinking-shimmer';
import {
  Message,
  MessageBubble,
  MessageBubbleContent,
  MessageContent,
  MessageGroup,
  MessageHeader,
  MessageMarker,
  MessageScroller,
  MessageTyping,
} from '@/components/agents/message';
import { PromptInput } from '@/components/agents/prompt-input';
import { ApprovalCard } from '@/components/agents/approval-card';
import { Collapsible, CollapsibleContent, CollapsibleIndicator, CollapsibleTrigger } from '@/components/motion/collapsible';
import { ToolResultOutput } from '@/components/agents/tool-result';
import { MarkdownCodeBlock } from '@/components/ui/markdown-code-block';
import { Button } from '@/components/motion/button/base';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/motion/dropdown-menu';
import { WorkspaceInput as Input } from '@/components/ui/workspace-input';
import { ProviderLogo } from '@/components/provider-logo';
import { AgentAuthCard, AgentAuthEmpty } from '@/components/agents/agent-auth-panel';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/motion/select';
import { isAuthErrorText, useAgentAuth } from './agent-auth-api';
import { resumeChatSession, updateChat } from './agent-session-api';
import type { AgentSession } from './agent-session-api';
import type { ChatCommand, ChatEntry, ChatUpdate } from './chat-protocol';
import AgentModelPicker, { effortLabel, modelLabel } from './AgentModelPicker';
import ComposerPopover from './ComposerPopover';

interface OptimisticPrompt {
  id: string;
  text: string;
  baseUserCount: number;
}

type TimelineBlock =
  | { kind: 'entry'; entry: ChatEntry; showHeader: boolean }
  | { kind: 'activity-run'; id: string; entries: ChatEntry[]; active: boolean };

function formatDurationMs(durationMs?: number): string | undefined {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 100) return undefined;
  if (durationMs < 1000) return `${Math.round(durationMs)}ms`;
  const seconds = durationMs / 1000;
  if (seconds < 60) return `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)}s`;
  const mins = Math.floor(seconds / 60);
  const rem = Math.round(seconds % 60);
  return rem === 0 ? `${mins}m` : `${mins}m ${rem}s`;
}

function formatSummarySeconds(totalSeconds: number): string {
  const seconds = Math.max(0, Math.round(totalSeconds));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return remainder === 0 ? `${minutes}m` : `${minutes}m ${remainder}s`;
}

function formatToolDuration(durationMs?: number, exitCode?: number): string | undefined {
  const parts: string[] = [];
  if (typeof exitCode === 'number' && exitCode !== 0) parts.push(`exit ${exitCode}`);
  const formatted = formatDurationMs(durationMs);
  if (formatted) parts.push(formatted);
  return parts.length ? parts.join(' · ') : undefined;
}

function toAgentActivityItem(entry: ChatEntry, blockActive: boolean, isActiveLast: boolean): AgentActivityItem {
  const meta = entry.activity;
  if (meta) {
    const resolvedStatus: AgentExecutionStatus = !blockActive && meta.status === 'active'
      ? 'complete'
      : meta.status ?? (blockActive && isActiveLast ? 'active' : 'complete');

    if (meta.kind === 'thinking') {
      return {
        id: entry.id,
        type: 'text',
        content: entry.text,
        status: resolvedStatus,
        timestamp: formatDurationMs(meta.durationMs),
        detail: entry.detail,
      };
    }

    if (meta.kind === 'search') {
      return {
        id: entry.id,
        type: 'search',
        query: meta.query || meta.target || entry.text,
        results: meta.results,
        moreCount: meta.moreCount,
        status: resolvedStatus,
        timestamp: formatDurationMs(meta.durationMs),
        detail: entry.detail,
      };
    }

    if (meta.kind === 'tool') {
      return {
        id: entry.id,
        type: 'tool',
        action: meta.action || 'run',
        target: meta.target || entry.text,
        additions: meta.additions,
        deletions: meta.deletions,
        status: resolvedStatus,
        durationLabel: formatToolDuration(meta.durationMs, meta.exitCode),
        detail: entry.detail,
      };
    }

    if (meta.kind === 'trace') {
      const rawTarget = meta.target || entry.text;
      const splitIndex = rawTarget.indexOf(' · ');
      const label = splitIndex > 0 ? rawTarget.slice(0, splitIndex) : rawTarget;
      const detail = splitIndex > 0 ? rawTarget.slice(splitIndex + 3) : meta.meta;
      return {
        id: entry.id,
        type: 'trace',
        kind: (meta.action as AgentActivityTrace['kind']) || 'run',
        label,
        detail,
        status: resolvedStatus,
        durationLabel: formatToolDuration(meta.durationMs, meta.exitCode),
        rawDetail: entry.detail,
      };
    }

    return {
      id: entry.id,
      type: 'step',
      label: meta.target || entry.text,
      status: resolvedStatus === 'active' ? 'active' : 'complete',
      meta: meta.meta || formatDurationMs(meta.durationMs),
      detail: entry.detail,
    };
  }

  const lines = entry.text.split('\n').map((line) => line.trim()).filter(Boolean);
  const title = lines[0] || entry.text.trim();
  const sub = lines.slice(1).join(' ').trim();
  const detailPreview = sub || entry.detail?.split('\n')[0]?.trim()?.slice(0, 120);
  const fallbackStatus: AgentExecutionStatus = blockActive && isActiveLast ? 'active' : 'complete';

  const readMatch = /^(?:read|reading|view|viewing|inspect|inspecting)\s+(.+)/i.exec(title);
  if (readMatch) {
    return { id: entry.id, type: 'tool', action: 'read', target: readMatch[1], status: fallbackStatus, detail: entry.detail };
  }

  const editMatch = /^(?:edit|edited|write|wrote|update|updated|create|created|patch|patched)\s+(.+)/i.exec(title);
  if (editMatch) {
    return { id: entry.id, type: 'tool', action: 'edit', target: editMatch[1], status: fallbackStatus, detail: entry.detail };
  }

  const runMatch = /^(?:run|ran|exec|execute|executed|command)\s+(.+)/i.exec(title);
  if (runMatch) {
    return { id: entry.id, type: 'tool', action: 'run', target: runMatch[1], status: fallbackStatus, detail: entry.detail };
  }

  const searchMatch = /^(?:search|searching|searched|glob|grep|find)\s+(.+)/i.exec(title);
  if (searchMatch) {
    return { id: entry.id, type: 'search', query: searchMatch[1], results: [], status: fallbackStatus, detail: entry.detail };
  }

  if (/^(?:think|thinking|reason|reasoning|plan|planning)\b/i.test(title)) {
    return {
      id: entry.id,
      type: 'text',
      content: sub ? `${title}\n${sub}` : title,
      status: fallbackStatus,
      detail: entry.detail,
    };
  }

  if (detailPreview) {
    return {
      id: entry.id,
      type: 'trace',
      kind: 'run',
      label: title,
      detail: detailPreview,
      status: fallbackStatus,
      rawDetail: entry.detail,
    };
  }

  return {
    id: entry.id,
    type: 'step',
    label: title,
    status: fallbackStatus === 'active' ? 'active' : 'complete',
    detail: entry.detail,
  };
}

function activeWorkingLabel(entries: ChatEntry[], elapsedSec: number): string {
  const activeEntry = [...entries].reverse().find((item) => item.activity?.status === 'active') ?? entries.at(-1);
  const meta = activeEntry?.activity;
  let base = 'Working…';
  if (meta?.kind === 'thinking') base = 'Thinking…';
  else if (meta?.kind === 'search') base = 'Searching the web…';
  else if (meta?.kind === 'tool') {
    if (meta.action === 'run') base = 'Running command…';
    else if (meta.action === 'read') base = 'Reading files…';
    else if (meta.action === 'list') base = 'Listing files…';
    else if (meta.action === 'edit' || meta.action === 'write') base = 'Editing files…';
    else if (meta.action === 'search' || meta.action === 'fetch') base = 'Searching…';
    else base = 'Running tool…';
  } else if (meta?.kind === 'trace') base = 'Running tool…';
  return elapsedSec >= 1 ? `${base} ${formatSummarySeconds(elapsedSec)}` : base;
}

const ActivityRunBlock = memo(function ActivityRunBlock({
  entries,
  active,
  fallbackStart,
  fallbackDuration,
  animateIn,
}: {
  entries: ChatEntry[];
  active: boolean;
  fallbackStart?: number;
  fallbackDuration: number;
  animateIn: boolean;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);

  const items = useMemo(
    () => entries.map((entry, idx) => toAgentActivityItem(entry, active, idx === entries.length - 1)),
    [entries, active],
  );

  const timing = useMemo(() => {
    let minStart: number | undefined;
    let maxEnd: number | undefined;
    let thinkingMs = 0;
    let thinkingStart: number | undefined;
    for (const entry of entries) {
      const m = entry.activity;
      if (!m) continue;
      if (typeof m.startedAt === 'number') {
        minStart = minStart === undefined ? m.startedAt : Math.min(minStart, m.startedAt);
        if (m.kind === 'thinking') {
          thinkingStart = thinkingStart === undefined ? m.startedAt : Math.min(thinkingStart, m.startedAt);
        }
      }
      if (typeof m.endedAt === 'number') {
        maxEnd = maxEnd === undefined ? m.endedAt : Math.max(maxEnd, m.endedAt);
      }
      if (m.kind === 'thinking') {
        if (typeof m.durationMs === 'number') thinkingMs += m.durationMs;
        else if (typeof m.startedAt === 'number' && typeof m.endedAt === 'number') {
          thinkingMs += Math.max(0, m.endedAt - m.startedAt);
        }
      }
    }
    const start = minStart ?? fallbackStart;
    const totalSec = active && start
      ? Math.max(0, (now - start) / 1000)
      : maxEnd && start
        ? Math.max(0, (maxEnd - start) / 1000)
        : fallbackDuration;
    const thinkingSec = thinkingMs > 0 ? thinkingMs / 1000 : totalSec;
    return { start, thinkingStart, totalSec, thinkingSec };
  }, [entries, active, now, fallbackStart, fallbackDuration]);

  const counts = useMemo(() => {
    let thinking = 0;
    let searches = 0;
    let tools = 0;
    let steps = 0;
    for (const item of items) {
      if (item.type === 'text') thinking += 1;
      else if (item.type === 'search') searches += 1;
      else if (item.type === 'tool' || item.type === 'trace') tools += 1;
      else steps += 1;
    }
    return { thinking, searches, tools, steps };
  }, [items]);

  const workingLabel = useMemo(
    () => activeWorkingLabel(entries, timing.totalSec),
    [entries, timing.totalSec],
  );

  return (
    <Message
      from="assistant"
      animateIn={animateIn}
      data-entry-ids={entries.map((entry) => entry.id).join(' ')}
    >
      <MessageContent>
        <AgentActivity
          items={items}
          status={active ? 'working' : 'complete'}
          duration={timing.totalSec}
          defaultOpen={false}
          collapseOnComplete
          maxHeight={260}
          className="w-full"
          renderWorkingStatus={() => (
            <ThinkingShimmer>{workingLabel}</ThinkingShimmer>
          )}
          renderCompletedStatus={() => {
            const parts: string[] = [];
            if (counts.thinking > 0) {
              const sec = Math.max(1, Math.round(timing.thinkingSec));
              parts.push(`Thought for ${formatSummarySeconds(sec)}`);
            }
            if (counts.tools > 0) {
              parts.push(
                counts.thinking > 0
                  ? `${counts.tools} ${counts.tools === 1 ? 'tool' : 'tools'}`
                  : `Ran ${counts.tools} ${counts.tools === 1 ? 'tool' : 'tools'}`,
              );
            }
            if (counts.searches > 0) {
              parts.push(counts.thinking > 0 || counts.tools > 0 ? `${counts.searches} search` : 'Searched the web');
            }
            if (parts.length === 0) {
              const n = counts.steps || items.length;
              parts.push(`Completed ${n} ${n === 1 ? 'step' : 'steps'}`);
            }
            if (counts.thinking === 0 && timing.totalSec >= 1) {
              parts.push(formatSummarySeconds(timing.totalSec));
            }
            return <span className="truncate">{parts.join(' · ')}</span>;
          }}
        />
      </MessageContent>
    </Message>
  );
});

const Reply = memo(function Reply({ text }: { text: string }) {
  return (
    <div className="chat-markdown w-full min-w-0">
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          pre: MarkdownCodeBlock,
          a: ({ node: _node, href, ...props }) => (
            <a href={href} target="_blank" rel="noopener noreferrer" {...props} />
          ),
        }}
      >
        {text}
      </Markdown>
    </div>
  );
});

function sameEntry(prev: ChatEntry, next: ChatEntry) {
  return (
    prev.id === next.id &&
    prev.role === next.role &&
    prev.text === next.text &&
    prev.detail === next.detail &&
    prev.channel === next.channel &&
    Boolean(prev.permission) === Boolean(next.permission) &&
    Boolean(prev.questions) === Boolean(next.questions) &&
    (!prev.permission || JSON.stringify(prev.permission) === JSON.stringify(next.permission)) &&
    (!prev.questions || JSON.stringify(prev.questions) === JSON.stringify(next.questions))
  );
}

const Entry = memo(
  function Entry({ entry, provider, label, showHeader, animateIn, enabled, onPermission }: {
    entry: ChatEntry;
    provider: string;
    label: string;
    showHeader: boolean;
    animateIn: boolean;
    enabled: boolean;
    onPermission: (id: string, option: string | null | Record<string, string>) => void;
  }) {
    if (entry.role === 'notice') {
      return <MessageMarker data-entry-id={entry.id}>{entry.text}</MessageMarker>;
    }
    if (entry.role === 'activity') {
      return (
        <div className="chat-activity" data-entry-id={entry.id}>
          <div><Wrench size={12} /><span>{entry.text}</span></div>
          {entry.detail && (
            <Collapsible className="mt-1 rounded-xl bg-muted/50">
              <CollapsibleTrigger className="min-h-7 rounded-xl px-2.5 py-1 text-[11px]">
                Show details<CollapsibleIndicator />
              </CollapsibleTrigger>
              <CollapsibleContent contentClassName="p-2.5 pt-0">
                <ToolResultOutput language="text" className="max-h-44 overflow-auto">{entry.detail}</ToolResultOutput>
              </CollapsibleContent>
            </Collapsible>
          )}
          {entry.questions && (
            <QuestionForm entry={entry} enabled={enabled} onPermission={onPermission} />
          )}
          {entry.permission && (
            <ApprovalCard
              className="mt-2 text-foreground [&>div>div]:p-3 [&_h3]:text-sm"
              status={enabled ? 'pending' : 'submitting'}
              questions={[{
                id: entry.id,
                title: 'Choose an action',
                options: entry.permission.options.map((option) => ({ value: option.id, label: option.label })),
                autoAdvance: false,
              }]}
              submitLabel="Confirm"
              onSubmit={(answers) => {
                const selected = answers[entry.id]?.selected[0];
                if (selected) onPermission(entry.id, selected);
              }}
              onDismiss={enabled ? () => onPermission(entry.id, null) : undefined}
              labels={{ dismiss: 'Cancel' }}
            />
          )}
        </div>
      );
    }

    if (entry.role === 'user') {
      return (
        <Message from="user" animateIn={animateIn} data-entry-id={entry.id}>
          <MessageContent>
            <MessageBubble variant="solid" animateIn={animateIn}>
              <MessageBubbleContent className="max-w-[85%] text-[13px] leading-[1.55]">
                <span className="whitespace-pre-wrap break-words">{entry.text}</span>
              </MessageBubbleContent>
            </MessageBubble>
          </MessageContent>
        </Message>
      );
    }

    return (
      <Message from="assistant" animateIn={animateIn} data-entry-id={entry.id}>
        <MessageContent className="w-full min-w-0">
          <Reply text={entry.text} />
        </MessageContent>
      </Message>
    );
  },
  (prev, next) =>
    prev.provider === next.provider &&
    prev.label === next.label &&
    prev.showHeader === next.showHeader &&
    prev.animateIn === next.animateIn &&
    sameEntry(prev.entry, next.entry) &&
    (!(prev.entry.permission || prev.entry.questions) || prev.enabled === next.enabled) &&
    prev.onPermission === next.onPermission,
);

function QuestionForm({ entry, enabled, onPermission }: {
  entry: ChatEntry;
  enabled: boolean;
  onPermission: (id: string, option: Record<string, string> | null) => void;
}) {
  const questions = entry.questions ?? [];
  if (questions.length && questions.every((question) => !question.secret)) {
    return (
      <ApprovalCard
        className="mt-2 text-foreground [&>div>div]:p-3 [&_h3]:text-sm"
        status={enabled ? 'pending' : 'submitting'}
        questions={questions.map((question) => ({
          id: question.id,
          title: question.label,
          options: question.options?.map((option) => ({ value: option, label: option })),
          allowCustom: !question.options?.length || Boolean(question.allowOther),
          autoAdvance: false,
        }))}
        submitLabel="Send answers"
        onSubmit={(answers) => onPermission(entry.id, Object.fromEntries(questions.map((question) => {
          const answer = answers[question.id];
          return [question.id, (answer?.selected[0] ?? answer?.custom ?? '').slice(0, 4000)];
        })))}
        onDismiss={enabled ? () => onPermission(entry.id, null) : undefined}
        labels={{ dismiss: 'Cancel' }}
      />
    );
  }
  return (
    <form className="chat-question rounded-xl bg-muted/50 p-3" onSubmit={(event) => {
      event.preventDefault();
      onPermission(entry.id, Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>);
    }}>
      {entry.questions?.map((question) => (
        <fieldset key={question.id} disabled={!enabled}>
          <legend>{question.label}</legend>
          {question.options?.length && !question.allowOther ? (
            <Select name={question.id} required disabled={!enabled}>
              <SelectTrigger aria-label={question.label} className="agent-select"><SelectValue placeholder="Choose an answer" /></SelectTrigger>
              <SelectContent>{question.options.map((option) => <SelectItem key={option} value={option}>{option}</SelectItem>)}</SelectContent>
            </Select>
          ) : (
            <>
              <Input name={question.id} aria-label={question.label} type={question.secret ? 'password' : 'text'}
                autoComplete="off" maxLength={4000} list={question.options?.length && !question.secret ? `answers-${entry.id}-${question.id}` : undefined} required />
              {question.options?.length && !question.secret && (
                <datalist id={`answers-${entry.id}-${question.id}`}>
                  {question.options.map((option) => <option key={option} value={option} />)}
                </datalist>
              )}
            </>
          )}
        </fieldset>
      ))}
      <div className="chat-permissions">
        <Button size="sm" type="submit" disabled={!enabled}>Send answers</Button>
        <Button size="sm" variant="ghost" disabled={!enabled} onClick={() => onPermission(entry.id, null)}>Cancel</Button>
      </div>
    </form>
  );
}

export default function AgentChat({
  session,
  dark,
  focusEntry,
  onBusyChange,
  onResumed,
}: {
  session: AgentSession;
  dark: boolean;
  focusEntry?: { entryId: string; nonce: number } | null;
  onBusyChange?: (busy: boolean) => void;
  onResumed?: () => void;
}) {
  const [chat, setChat] = useState<ChatUpdate | null>(null);
  const [connected, setConnected] = useState(false);
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState(false);
  const [sendingPrompt, setSendingPrompt] = useState(false);
  const [optimisticPrompts, setOptimisticPrompts] = useState<OptimisticPrompt[]>([]);
  const [streamOverride, setStreamOverride] = useState<{ id: string; text: string } | null>(null);
  const [error, setError] = useState('');
  const [popup, setPopup] = useState<'commands' | 'activity' | 'model' | null>(null);
  const [argumentCommand, setArgumentCommand] = useState<ChatCommand | null>(null);
  const [ignoredRequest, setIgnoredRequest] = useState<string>();
  const transcript = useRef<HTMLElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  const hydrated = useRef(false);
  const handledFocusNonce = useRef<number | null>(null);
  const staticIds = useRef(new Set<string>());
  const activityDurations = useRef(new Map<string, { start: number; duration: number }>());
  const streamState = useRef<{ id: string; target: string; shown: string; raf: number }>({
    id: '',
    target: '',
    shown: '',
    raf: 0,
  });
  const onBusyChangeRef = useRef(onBusyChange);
  onBusyChangeRef.current = onBusyChange;
  const { current: authStatus, loading: authLoading, refresh: refreshAuth } = useAgentAuth(session.provider);
  const needsAuth = Boolean(authStatus?.supportsAuth && !authStatus.loggedIn);
  const autoResumedRef = useRef(false);
  const wasNeedsAuthRef = useRef<boolean | null>(null);

  const handleAuthCompleted = useCallback(() => {
    void refreshAuth();
    void resumeChatSession(session.id)
      .then(() => onResumed?.())
      .catch(() => {
        /* Session may already be running cleanly. */
      });
  }, [onResumed, refreshAuth, session.id]);

  const busy = Boolean(chat?.busy) || sendingPrompt;
  const ready = connected && chat !== null && session.status !== 'stopping';
  const canSend = !needsAuth && ready && !pending && (!sendingPrompt || Boolean(chat?.canSteer)) && (!chat?.busy || Boolean(chat?.canSteer)) && Boolean(draft.trim()) && draft.trim() !== '/';
  const commands = chat?.commands ?? [];
  const hasModels = chat?.canSelectModel || commands.some((item) => item.name === 'model');

  const commandEntries = useMemo(
    () => (chat?.entries ?? []).filter((entry) => entry.channel === 'command'),
    [chat?.entries],
  );
  const serverMessages = useMemo(
    () => (chat?.entries ?? []).filter((entry) => entry.channel !== 'command'),
    [chat?.entries],
  );

  useEffect(() => {
    if (authLoading || !authStatus) return;
    const prev = wasNeedsAuthRef.current;
    wasNeedsAuthRef.current = needsAuth;
    if (prev === true && !needsAuth && session.status === 'exited') {
      autoResumedRef.current = true;
      handleAuthCompleted();
      return;
    }
    if (
      authStatus.loggedIn &&
      session.status === 'exited' &&
      !autoResumedRef.current &&
      serverMessages.some((entry) => entry.role === 'notice' && isAuthErrorText(entry.text)) &&
      !serverMessages.some((entry) => entry.role === 'user' || entry.role === 'assistant')
    ) {
      autoResumedRef.current = true;
      handleAuthCompleted();
    }
  }, [authLoading, authStatus, handleAuthCompleted, needsAuth, serverMessages, session.status]);

  useEffect(() => {
    const hasFreshAuthNotice = serverMessages.some(
      (entry) =>
        entry.role === 'notice' &&
        !staticIds.current.has(entry.id) &&
        isAuthErrorText(entry.text),
    );
    if (hasFreshAuthNotice && authStatus?.supportsAuth && authStatus.loggedIn) {
      void refreshAuth();
    }
  }, [authStatus?.loggedIn, authStatus?.supportsAuth, refreshAuth, serverMessages]);

  // Reconcile optimistic user prompts once the server transcript includes them.
  const unresolvedOptimistic = useMemo(() => {
    if (!optimisticPrompts.length) return optimisticPrompts;
    const serverUsers = serverMessages.filter((entry) => entry.role === 'user');
    const matchedIndices = new Set<number>();
    return optimisticPrompts.filter((opt) => {
      for (let i = opt.baseUserCount; i < serverUsers.length; i += 1) {
        if (!matchedIndices.has(i) && serverUsers[i].text === opt.text) {
          matchedIndices.add(i);
          staticIds.current.add(serverUsers[i].id);
          return false;
        }
      }
      return true;
    });
  }, [optimisticPrompts, serverMessages]);

  useEffect(() => {
    if (unresolvedOptimistic.length !== optimisticPrompts.length) {
      setOptimisticPrompts(unresolvedOptimistic);
    }
  }, [unresolvedOptimistic, optimisticPrompts.length]);

  useEffect(() => {
    setOptimisticPrompts([]);
    setStreamOverride(null);
    hydrated.current = false;
    autoResumedRef.current = false;
    wasNeedsAuthRef.current = null;
    staticIds.current = new Set();
    activityDurations.current = new Map();
    cancelAnimationFrame(streamState.current.raf);
    streamState.current = { id: '', target: '', shown: '', raf: 0 };
  }, [session.id]);

  useEffect(() => {
    const url = new URL('/api/agent-chat', location.href);
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    url.searchParams.set('id', session.id);
    let socket: WebSocket | undefined;
    let retry: number;
    let lastBusy: boolean | undefined;
    function connect() {
      const connection = new WebSocket(url);
      socket = connection;
      connection.onmessage = ({ data }) => {
        const update: ChatUpdate = JSON.parse(data);
        if (update.type === 'chat') {
          if (!hydrated.current) {
            for (const entry of update.entries) {
              if (entry.channel !== 'command') staticIds.current.add(entry.id);
            }
          }
          setChat(update);
          setConnected(true);
          if (update.busy !== lastBusy) {
            lastBusy = update.busy;
            onBusyChangeRef.current?.(update.busy);
          }
        }
      };
      connection.onclose = () => {
        setConnected(false);
        retry = window.setTimeout(connect, 1500);
      };
    }
    const frame = requestAnimationFrame(connect);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(retry);
      if (socket) {
        socket.onmessage = socket.onclose = null;
        socket.close();
      }
    };
  }, [session.id]);

  // Smooth 60fps reveal for the trailing active assistant reply while streaming.
  useEffect(() => {
    const last = serverMessages.at(-1);
    const isInitialHydration = !hydrated.current && chat !== null;
    if (chat !== null) hydrated.current = true;

    const state = streamState.current;
    if (!chat?.busy || !last || last.role !== 'assistant') {
      cancelAnimationFrame(state.raf);
      state.raf = 0;
      if (last && last.role === 'assistant') {
        state.id = last.id;
        state.target = last.text;
        state.shown = last.text;
      }
      setStreamOverride(null);
      return;
    }

    if (isInitialHydration || (state.id !== last.id && last.text.length > 100 && !sendingPrompt)) {
      cancelAnimationFrame(state.raf);
      state.raf = 0;
      state.id = last.id;
      state.target = last.text;
      state.shown = last.text;
      setStreamOverride(null);
      return;
    }

    if (state.id !== last.id) {
      cancelAnimationFrame(state.raf);
      state.raf = 0;
      state.id = last.id;
      state.shown = last.text.slice(0, 2);
    }
    state.target = last.text;

    if (state.shown.length >= state.target.length) {
      setStreamOverride({ id: state.id, text: state.target });
      return;
    }

    if (!state.raf) {
      const tick = () => {
        const cur = streamState.current;
        const remaining = cur.target.length - cur.shown.length;
        if (remaining <= 0) {
          cur.raf = 0;
          setStreamOverride({ id: cur.id, text: cur.target });
          return;
        }
        const step = remaining > 140 ? Math.ceil(remaining / 3) : Math.max(2, Math.ceil(remaining / 4));
        cur.shown = cur.target.slice(0, cur.shown.length + step);
        setStreamOverride({ id: cur.id, text: cur.shown });
        cur.raf = cur.shown.length < cur.target.length ? requestAnimationFrame(tick) : 0;
      };
      state.raf = requestAnimationFrame(tick);
    }
  }, [chat, serverMessages, sendingPrompt]);

  useEffect(() => () => cancelAnimationFrame(streamState.current.raf), []);

  const messages = useMemo(() => {
    const last = serverMessages.at(-1);
    const shouldSmoothLast =
      Boolean(chat?.busy) &&
      hydrated.current &&
      Boolean(last && last.role === 'assistant');

    const base = serverMessages.map((entry, index) => {
      if (!shouldSmoothLast || index !== serverMessages.length - 1 || entry.role !== 'assistant') {
        return entry;
      }
      if (streamOverride && streamOverride.id === entry.id) {
        return entry.text !== streamOverride.text ? { ...entry, text: streamOverride.text } : entry;
      }
      if (entry.text.length <= 100) {
        return { ...entry, text: entry.text.slice(0, 2) };
      }
      return entry;
    });
    if (!unresolvedOptimistic.length) return base;
    return [
      ...base,
      ...unresolvedOptimistic.map((opt): ChatEntry => ({
        id: opt.id,
        role: 'user',
        text: opt.text,
      })),
    ];
  }, [chat?.busy, serverMessages, streamOverride, unresolvedOptimistic]);

  const waitingForInput = [...commandEntries].reverse().find((entry) => entry.permission || entry.questions);
  const showActivity = popup === 'activity' || (Boolean(waitingForInput) && popup === null && waitingForInput?.id !== ignoredRequest);
  const model = chat?.modelLabel ?? chat?.model ?? session.label;
  const mode = chat?.mode && (chat.mode === 'plan' ? 'Plan' : 'Work');
  const effort = chat?.effort && effortLabel(chat.effort);
  const modelSummary = [model, mode, effort].filter(Boolean).join(' ');

  const act = useCallback(async (action: 'prompt' | 'interrupt' | 'permission', body?: object) => {
    setPending(true);
    setError('');
    try {
      await updateChat(session.id, action, body);
      if (action === 'prompt' && session.status === 'exited') onResumed?.();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'The session request failed.');
    } finally {
      setPending(false);
    }
  }, [session.id, session.status, onResumed]);

  const handlePermission = useCallback(
    (id: string, option: string | null | Record<string, string>) => {
      void act('permission', { id, option });
    },
    [act],
  );

  function submit(input: string) {
    if (!canSend) return;
    if (input === '/model' && hasModels) {
      setDraft('');
      setPopup('model');
      return;
    }
    const baseUserCount = serverMessages.filter((entry) => entry.role === 'user').length;
    const optimisticId = `opt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    setError('');
    setDraft('');
    setOptimisticPrompts((prev) => [...prev, { id: optimisticId, text: input, baseUserCount }]);
    requestAnimationFrame(() => {
      transcript.current?.scrollTo({ top: transcript.current.scrollHeight, behavior: 'smooth' });
      composer.current?.focus({ preventScroll: true });
    });

    setSendingPrompt(true);
    void updateChat(session.id, 'prompt', { prompt: input })
      .then(() => {
        if (session.status === 'exited') onResumed?.();
      })
      .catch((problem) => {
        setOptimisticPrompts((prev) => prev.filter((item) => item.id !== optimisticId));
        setDraft((current) => (current ? current : input));
        setError(problem instanceof Error ? problem.message : 'The session request failed.');
      })
      .finally(() => {
        setSendingPrompt(false);
      });
  }

  function runCommand(command: ChatCommand, argument = '') {
    if (!ready || pending || busy) return;
    setArgumentCommand(null);
    if (command.name === 'model' && hasModels) {
      if (draft.trim().startsWith('/')) setDraft('');
      setPopup('model');
      return;
    }
    setPopup(null);
    if (draft.trim().startsWith('/')) setDraft('');
    void act('prompt', { prompt: `/${command.name}${argument ? ` ${argument}` : ''}` });
  }

  function chooseCommand(command: ChatCommand) {
    if (command.argumentHint) setArgumentCommand(command);
    else runCommand(command);
  }

  function closeActivity() {
    setPopup(null);
    if (waitingForInput) setIgnoredRequest(waitingForInput.id);
  }

  const timelineBlocks = useMemo(() => {
    const blocks: TimelineBlock[] = [];
    for (let index = 0; index < messages.length; index += 1) {
      const entry = messages[index];
      if (entry.role === 'notice' && isAuthErrorText(entry.text)) {
        continue;
      }
      if (entry.role === 'activity' && !entry.permission && !entry.questions) {
        const prevBlock = blocks.at(-1);
        if (prevBlock?.kind === 'activity-run') {
          prevBlock.entries.push(entry);
        } else {
          blocks.push({ kind: 'activity-run', id: entry.id, entries: [entry], active: false });
        }
        continue;
      }
      const prevBlock = blocks.at(-1);
      const showHeader =
        entry.role === 'assistant' &&
        !(prevBlock?.kind === 'entry' && prevBlock.entry.role === 'assistant');
      blocks.push({ kind: 'entry', entry, showHeader });
    }

    const lastBlock = blocks.at(-1);
    if (lastBlock?.kind === 'activity-run' && busy) {
      lastBlock.active = true;
    }

    const now = Date.now();
    for (const block of blocks) {
      if (block.kind !== 'activity-run') continue;
      const existing = activityDurations.current.get(block.id);
      if (block.active) {
        if (!existing) {
          activityDurations.current.set(block.id, { start: now, duration: 0 });
        }
      } else if (existing && existing.duration === 0 && !staticIds.current.has(block.id)) {
        existing.duration = Math.max(1, (now - existing.start) / 1000);
      }
    }

    return blocks;
  }, [authLoading, busy, messages, needsAuth]);

  useEffect(() => {
    if (!focusEntry?.entryId || handledFocusNonce.current === focusEntry.nonce) return;
    const container = transcript.current;
    if (!container) return;
    const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
      ? CSS.escape(focusEntry.entryId)
      : focusEntry.entryId.replace(/"/g, '\\"');
    const target = container.querySelector<HTMLElement>(
      `[data-entry-id="${escaped}"], [data-entry-ids~="${escaped}"]`,
    );
    if (!target) return;
    handledFocusNonce.current = focusEntry.nonce;
    let highlightTimer: number | undefined;
    const frame = requestAnimationFrame(() => {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      target.classList.add('is-search-hit');
      highlightTimer = window.setTimeout(() => target.classList.remove('is-search-hit'), 1800);
    });
    return () => {
      cancelAnimationFrame(frame);
      if (highlightTimer) window.clearTimeout(highlightTimer);
      target.classList.remove('is-search-hit');
    };
  }, [focusEntry?.entryId, focusEntry?.nonce, timelineBlocks]);

  const lastMessage = messages.at(-1);
  const lastBlock = timelineBlocks.at(-1);
  const showThinking =
    (busy || unresolvedOptimistic.length > 0) &&
    !(lastBlock?.kind === 'activity-run' && lastBlock.active) &&
    (!lastMessage || lastMessage.role !== 'assistant' || !lastMessage.text);

  const effectiveBusy = Boolean(busy || unresolvedOptimistic.length > 0 || showThinking);
  useEffect(() => {
    onBusyChangeRef.current?.(effectiveBusy);
  }, [effectiveBusy]);

  return (
    <div className="agent-chat">
      <MessageScroller
        followOutput
        smooth
        busy={busy}
        navigation="rail"
        jumpButton
        label="Agent conversation"
        storageKey={`swe-chat-scroll-${session.id}`}
        viewportRef={transcript}
        className="flex-1 min-h-0"
        viewportClassName="chat-transcript px-1.5 py-2"
        contentClassName="flex min-h-full flex-col"
      >
        {timelineBlocks.length || showThinking ? (
          <MessageGroup spacing="default">
            {timelineBlocks.map((block) => {
              if (block.kind === 'activity-run') {
                const timing = activityDurations.current.get(block.id);
                const isHistorical = staticIds.current.has(block.id);
                return (
                  <ActivityRunBlock
                    key={block.id}
                    entries={block.entries}
                    active={block.active}
                    fallbackStart={timing?.start}
                    fallbackDuration={timing?.duration ?? 0}
                    animateIn={!isHistorical}
                  />
                );
              }
              const animateIn = !staticIds.current.has(block.entry.id);
              return (
                <Entry
                  key={block.entry.id}
                  entry={block.entry}
                  provider={session.provider}
                  label={session.label}
                  showHeader={block.showHeader}
                  animateIn={animateIn}
                  enabled={ready && !pending}
                  onPermission={handlePermission}
                />
              );
            })}
            {showThinking && (
              <Message from="assistant" animateIn>
                <MessageContent>
                  <MessageTyping label={`${session.label} is responding`} className="px-0 py-1" />
                </MessageContent>
              </Message>
            )}
            {needsAuth && authStatus && (
              <Message from="assistant" animateIn>
                <MessageContent className="w-full min-w-0">
                  <AgentAuthCard
                    auth={authStatus}
                    compact
                    className="w-full"
                    onChanged={refreshAuth}
                    onSignedIn={handleAuthCompleted}
                  />
                </MessageContent>
              </Message>
            )}
          </MessageGroup>
        ) : authLoading && !authStatus ? (
          <div className="chat-empty">
            <ProviderLogo provider={session.provider} size={24} />
          </div>
        ) : needsAuth && authStatus ? (
          <div className="chat-empty">
            <AgentAuthEmpty
              auth={authStatus}
              onChanged={refreshAuth}
              onSignedIn={handleAuthCompleted}
            />
          </div>
        ) : (
          <div className="chat-empty">
            <ProviderLogo provider={session.provider} size={24} />
            <p>{session.status === 'exited' ? 'Session ended' : 'Start a conversation'}</p>
          </div>
        )}
      </MessageScroller>
      {session.status !== 'stopping' && (
        <div className="chat-composer-area" ref={controls}>
          {argumentCommand && (
            <ComposerPopover label={`/${argumentCommand.name}`} anchor={controls} open onOpenChange={(open) => {
              if (!open) setArgumentCommand(null);
            }}>
              <form className="chat-command-arguments" onSubmit={(event) => {
                event.preventDefault();
                runCommand(argumentCommand, String(new FormData(event.currentTarget).get('argument') ?? '').trim());
              }}>
                <Input label={argumentCommand.argumentHint} name="argument" maxLength={4000} autoFocus />
                <Button type="submit" size="sm">Run</Button>
              </form>
            </ComposerPopover>
          )}
          <PromptInput
            className="agent-prompt"
            fieldRef={composer}
            value={draft}
            onValueChange={setDraft}
            onSubmit={submit}
            aria-label="Message to agent"
            placeholder={
              needsAuth
                ? `Sign in to message ${session.label}…`
                : session.status === 'exited'
                  ? `Resume ${session.label}…`
                  : `Message ${session.label}…`
            }
            minRows={1}
            maxRows={6}
            maxLength={12000}
            readOnly={pending}
            loading={busy}
            allowSubmitWhileLoading={chat?.canSteer}
            submitDisabled={!canSend}
            onStop={ready && !pending ? () => { void act('interrupt'); } : undefined}
            labels={{ send: 'Send message', stop: 'Stop response' }}
            commands={ready && !busy ? commands.map((command) => ({
              value: command.name, label: `/${command.name}`, description: command.description,
            })) : []}
            startAction={
              <DropdownMenu
                open={popup === 'commands'}
                onOpenChange={(open) => setPopup((current) => open ? 'commands' : current === 'commands' ? null : current)}
              >
                <DropdownMenuTrigger disabled={!ready || busy || pending}>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label="Show commands"
                    title="Show commands"
                    disabled={!ready || busy || pending}
                  >
                    <Plus size={17} />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  side="top"
                  align="start"
                  sideOffset={8}
                  className="max-h-72 w-64 border-0 bg-popover shadow-[var(--shadow-float),0_0_0_1px_var(--border-subtle)]"
                >
                  {commands.length ? (
                    commands.map((command) => (
                      <DropdownMenuItem
                        key={command.name}
                        textValue={`${command.name} ${command.description}`}
                        className="items-start"
                        onSelect={() => chooseCommand(command)}
                      >
                        <span className="min-w-0 flex-1">
                          <span className="block truncate">/{command.name}</span>
                          {command.description && (
                            <span className="block truncate text-xs leading-4 text-muted-foreground">
                              {command.description}
                            </span>
                          )}
                        </span>
                      </DropdownMenuItem>
                    ))
                  ) : (
                    <DropdownMenuLabel>This CLI exposes no commands here.</DropdownMenuLabel>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            }
            renderField={(field) => (
              <BorderBeam className="agent-input-beam" size="line" strength={0.65} theme={dark ? 'dark' : 'light'} active>
                <div className="agent-input-surface">{field}</div>
              </BorderBeam>
            )}
            leadingAction={
              <>
                {hasModels && (
                  <ComposerPopover label="Model settings" open={popup === 'model'}
                    onOpenChange={(open) => setPopup(open ? 'model' : null)}
                    trigger={
                      <Button variant="ghost" size="sm" className="chat-model" aria-label="Choose model" title={modelSummary}
                        disabled={!ready || busy || pending}>
                        <span className="chat-model-name">{modelLabel(model)}</span>
                        {mode && <span className="chat-model-mode">{mode}</span>}
                        {effort && <span className="chat-model-effort">{effort}</span>}
                      </Button>
                    }>
                    {popup === 'model' && <AgentModelPicker id={session.id} onClose={() => {
                      setPopup(null);
                      composer.current?.focus();
                    }} />}
                  </ComposerPopover>
                )}
                {commandEntries.length > 0 && (
                  <ComposerPopover label="Command activity" open={showActivity} onOpenChange={(open) => {
                    if (open) setPopup('activity');
                    else closeActivity();
                  }} trigger={
                    <Button size="icon" variant="ghost" aria-label="Command activity" title="Command activity"><List size={15} /></Button>
                  }>
                    <header className="chat-popover-header">
                      <strong>Command activity</strong>
                      <Button size="icon" variant="ghost" className="size-7" aria-label="Close command activity" onClick={closeActivity}><X size={15} /></Button>
                    </header>
                    <div className="chat-command-results">
                      {commandEntries.map((entry) => (
                        <Entry
                          key={entry.id}
                          entry={entry}
                          provider={session.provider}
                          label={session.label}
                          showHeader={false}
                          animateIn={false}
                          enabled={ready && !pending}
                          onPermission={handlePermission}
                        />
                      ))}
                    </div>
                  </ComposerPopover>
                )}
                {busy && chat?.canSteer && draft.trim() && (
                  <Button type="submit" size="icon" disabled={!canSend} aria-label="Send message"><ArrowUp size={16} /></Button>
                )}
              </>
            }
          />
          <span className="chat-composer-status" role="status">{connected ? (busy ? 'Agent is working' : '') : 'Connecting…'}</span>
        </div>
      )}
      {error && <p className="session-error" role="alert">{error}</p>}
    </div>
  );
}
