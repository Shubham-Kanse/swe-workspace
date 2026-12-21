import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { connectAgentRpc } from './agent-rpc.ts';
import type { RpcMessage } from './agent-rpc.ts';
import { cleanShellCommand, diffLineStats, extractSearchResults, formatDetailValue, settleActiveActivities } from './chat-activity.ts';
import type { ChatActivityStatus, ChatCommand, ChatEntry, ChatModel, ChatModelCatalog, ChatModelSelection, ChatUpdate } from '../src/chat-protocol.ts';

const git = promisify(execFile);
const commands: ChatCommand[] = [
  { name: 'help', description: 'List available commands' },
  { name: 'model', description: 'Choose a model and reasoning effort' },
  { name: 'plan', description: 'Switch to Plan mode, with an optional prompt' },
  { name: 'status', description: 'Show the thread, model, and context usage' },
  { name: 'permissions', description: 'Inspect and choose available permission profiles' },
  { name: 'new', description: 'Start a fresh conversation' },
  { name: 'clear', description: 'Clear the conversation and start a fresh thread' },
  { name: 'resume', description: 'Resume a saved conversation in this folder' },
  { name: 'fork', description: 'Branch the current conversation' },
  { name: 'archive', description: 'Archive this conversation and start a fresh thread' },
  { name: 'rename', description: 'Rename the current conversation', argumentHint: 'New conversation name' },
  { name: 'compact', description: 'Compact conversation context' },
  { name: 'review', description: 'Review uncommitted changes or pass review instructions' },
  { name: 'diff', description: 'View staged and unstaged changes' },
  { name: 'goal', description: 'View or update the thread goal' },
  { name: 'skills', description: 'List available skills' },
  { name: 'mcp', description: 'List configured MCP servers' },
  { name: 'apps', description: 'List apps available to this thread' },
  { name: 'plugins', description: 'List installed and discoverable plugins' },
  { name: 'hooks', description: 'Inspect the hooks available in this folder' },
  { name: 'usage', description: 'View account usage limits' },
  { name: 'ps', description: 'List running background terminals' },
  { name: 'stop', description: 'Stop background terminals for the current thread' },
  { name: 'fast', description: 'Choose an available speed tier for the current model' },
  { name: 'init', description: 'Draft project instructions for AGENTS.md' },
];

const approvalLabels: Record<string, string> = {
  accept: 'Allow once',
  acceptForSession: 'Allow for this session',
  decline: 'Deny',
};

interface Interaction {
  entry: ChatEntry;
  resolve: (value: unknown) => void | Promise<void>;
  serverRequest?: string | number;
}

interface Turn {
  id?: string;
  interrupt: boolean;
  command?: boolean;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export interface SavedCodexChat {
  entries?: ChatEntry[];
  threadId?: string;
  model?: string;
  effort?: string;
  mode?: 'default' | 'plan';
}

export function createCodexChat(path: string, cwd: string, env: NodeJS.ProcessEnv, publish: (update: ChatUpdate) => void, saved?: SavedCodexChat) {
  let executable = path;
  let entries: ChatEntry[] = Array.isArray(saved?.entries)
    ? saved.entries.slice(-250).map(({ permission, questions, ...rest }) => rest)
    : [];
  let rpc: ReturnType<typeof connectAgentRpc> | undefined;
  let initialized: Promise<RpcMessage> | undefined;
  let thread: RpcMessage | undefined;
  let threadId: string | undefined = saved?.threadId;
  let loaded = false;
  let closed = Boolean(saved);
  let working = false;
  let turn: Turn | undefined;
  let usage: RpcMessage | undefined;
  let mode: 'default' | 'plan' = saved?.mode === 'plan' ? 'plan' : 'default';
  let model: string | undefined = saved?.model;
  let effort: string | undefined = saved?.effort;
  let modelCatalog: ChatModel[] = [];
  let runningCommand = false;
  let permissionProfile: string | undefined;
  let serviceTier: string | null | undefined;
  let flush: ReturnType<typeof setTimeout> | undefined;
  let lastPublishedAt = 0;
  const interactions = new Map<string, Interaction>();
  const reasoningBuffers = new Map<string, { summary: string[]; content: string[]; startedAt: number }>();

  function snapshot(): ChatUpdate {
    const result: ChatEntry[] = [];
    let size = 0;
    for (let index = entries.length - 1; index >= 0; index--) {
      const entry = entries[index];
      size += entry.text.length + (entry.detail?.length ?? 0);
      if (size > 240_000 && !interactions.has(entry.id)) continue;
      result.unshift(entry);
    }
    return {
      type: 'chat', entries: result, commands, busy: Boolean(working || turn), canSteer: Boolean(turn?.id && !turn.command && !turn.interrupt),
      model, effort, mode, canSelectModel: true, modelLabel: modelCatalog.find((item) => item.id === model)?.label,
    };
  }

  function update() {
    clearTimeout(flush);
    flush = undefined;
    lastPublishedAt = Date.now();
    if (!closed) publish(snapshot());
  }

  function queueUpdate() {
    const elapsed = Date.now() - lastPublishedAt;
    if (elapsed >= 16) {
      update();
      return;
    }
    flush ??= setTimeout(update, 16 - elapsed);
  }

  function entry(role: ChatEntry['role'], value: string, id: string = randomUUID(), channel?: ChatEntry['channel']): ChatEntry {
    const previous = entries.find((item) => item.id === id);
    if (previous) {
      previous.text = value.slice(0, 24_000);
      return previous;
    }
    const item = { id, role, text: value.slice(0, 24_000), channel };
    entries.push(item);
    if (entries.length > 250) {
      const index = entries.findIndex((candidate) => !interactions.has(candidate.id));
      if (index >= 0) entries.splice(index, 1);
    }
    return item;
  }

  function notice(message: string, command = runningCommand || Boolean(turn?.command)) {
    entry('notice', message, undefined, command ? 'command' : undefined);
  }

  function errorMessage(error: unknown) {
    notice(error instanceof Error ? error.message : 'The Codex request failed.');
  }

  function retireInteraction(id: string) {
    const action = interactions.get(id);
    if (!action) return;
    delete action.entry.permission;
    delete action.entry.questions;
    interactions.delete(id);
  }

  function codexStatus(raw: unknown, completed?: boolean): ChatActivityStatus {
    if (raw === 'inProgress') return 'active';
    if (raw === 'failed' || raw === 'declined') return 'failed';
    if (raw === 'completed') return 'complete';
    return completed ? 'complete' : 'active';
  }

  function upsertReasoning(
    itemId: string,
    summaryParts: string[],
    contentParts: string[],
    status: ChatActivityStatus,
    startedAtMs?: number | null,
    completedAtMs?: number | null,
    channel?: ChatEntry['channel'],
  ) {
    const summaryText = summaryParts.map((part) => part.trim()).filter(Boolean).join('\n\n');
    const contentText = contentParts.map((part) => part.trim()).filter(Boolean).join('\n\n');
    const primary = summaryText || contentText;
    const prev = entries.find((candidate) => candidate.id === itemId);
    if (!primary && !prev && status !== 'active') return;
    const startedAt = typeof startedAtMs === 'number' ? startedAtMs : prev?.activity?.startedAt ?? Date.now();
    const endedAt = typeof completedAtMs === 'number'
      ? completedAtMs
      : status === 'complete'
        ? prev?.activity?.endedAt ?? Date.now()
        : undefined;
    const durationMs = endedAt !== undefined ? Math.max(0, endedAt - startedAt) : undefined;
    const row = entry('activity', primary, itemId, channel);
    if (summaryText && contentText && contentText !== summaryText) row.detail = contentText.slice(0, 12_000);
    row.activity = {
      kind: 'thinking',
      action: 'thinking',
      status,
      startedAt,
      endedAt,
      durationMs,
    };
  }

  function commandActivityMeta(item: RpcMessage, status: ChatActivityStatus, startedAt: number, endedAt?: number) {
    const actions: RpcMessage[] = Array.isArray(item.commandActions) ? item.commandActions : [];
    const rawCommand = text(item.command);
    const cleanCommand = cleanShellCommand(rawCommand);
    const durationMs = typeof item.durationMs === 'number'
      ? item.durationMs
      : endedAt !== undefined
        ? Math.max(0, endedAt - startedAt)
        : undefined;
    const exitCode = typeof item.exitCode === 'number' ? item.exitCode : undefined;
    let action = 'run';
    let target = cleanCommand || rawCommand;
    if (actions.length > 0 && actions.every((act) => act?.type === 'read')) {
      action = 'read';
      const paths = [...new Set(actions.map((act) => text(act?.path) || text(act?.name)).filter(Boolean))];
      target = paths.length > 1 ? `${paths[0]} (+${paths.length - 1})` : paths[0] || target;
    } else if (actions.length > 0 && actions.every((act) => act?.type === 'listFiles')) {
      action = 'list';
      const paths = [...new Set(actions.map((act) => text(act?.path)).filter(Boolean))];
      target = paths.length > 1 ? `${paths[0]} (+${paths.length - 1})` : paths[0] || target;
    } else if (actions.length > 0 && actions.every((act) => act?.type === 'search')) {
      action = 'search';
      target = text(actions[0]?.query) || text(actions[0]?.path) || target;
    }
    return {
      kind: 'tool' as const,
      action,
      target,
      status,
      exitCode,
      startedAt,
      endedAt,
      durationMs,
    };
  }

  function renderItem(item: RpcMessage, includeUser = false, completed = false) {
    if (!item.id) return;
    const channel = !includeUser && turn?.command ? 'command' : undefined;
    const prev = entries.find((candidate) => candidate.id === item.id);
    const now = Date.now();
    const startedAt = typeof item.startedAtMs === 'number' ? item.startedAtMs : prev?.activity?.startedAt ?? now;
    const completedAt = typeof item.completedAtMs === 'number' ? item.completedAtMs : undefined;

    if (item.type === 'userMessage') {
      if (includeUser) entry('user', (item.content ?? []).filter((part: RpcMessage) => part.type === 'text').map((part: RpcMessage) => part.text).join('\n'), item.id);
      return;
    }
    if (item.type === 'agentMessage' || item.type === 'plan') {
      if (!includeUser) settleActiveActivities(entries, now);
      if (item.text) entry('assistant', item.text, item.id, channel);
      return;
    }
    if (item.type === 'reasoning') {
      const buf = reasoningBuffers.get(item.id);
      const summary = Array.isArray(item.summary) && item.summary.length ? item.summary.map(String) : buf?.summary ?? [];
      const content = Array.isArray(item.content) && item.content.length ? item.content.map(String) : buf?.content ?? [];
      const status: ChatActivityStatus = completed || completedAt !== undefined ? 'complete' : 'active';
      upsertReasoning(item.id, summary, content, status, startedAt, completedAt, channel);
      if (status === 'complete') reasoningBuffers.delete(item.id);
      return;
    }
    if (item.type === 'commandExecution') {
      const status = codexStatus(item.status, completed);
      const endedAt = completedAt ?? (status !== 'active' ? prev?.activity?.endedAt ?? now : undefined);
      const meta = commandActivityMeta(item, status, startedAt, endedAt);
      const row = entry('activity', [item.command, item.status].filter(Boolean).join('\n'), item.id, channel);
      row.activity = meta;
      const commandHeader = item.command ? `$ ${text(item.command)}` : '';
      const output = text(item.aggregatedOutput);
      const existingBody = row.detail && commandHeader && row.detail.startsWith(commandHeader)
        ? row.detail.slice(commandHeader.length).replace(/^\n+/, '')
        : row.detail ?? '';
      const body = output || existingBody;
      const combined = [commandHeader, body].filter(Boolean).join('\n\n');
      if (combined) row.detail = combined.slice(-12_000);
      return;
    }
    if (item.type === 'fileChange') {
      const changes: RpcMessage[] = Array.isArray(item.changes) ? item.changes : [];
      const paths = changes.map((change) => text(change.path)).filter(Boolean);
      const status = codexStatus(item.status, completed);
      const endedAt = completedAt ?? (status !== 'active' ? prev?.activity?.endedAt ?? now : undefined);
      let totalAdd = 0;
      let totalDel = 0;
      let hasCounts = false;
      for (const change of changes) {
        const stats = diffLineStats(text(change.diff));
        if (stats) {
          hasCounts = true;
          totalAdd += stats.additions;
          totalDel += stats.deletions;
        }
      }
      const allAdds = changes.length > 0 && changes.every((change) => {
        const kind = typeof change.kind === 'string' ? change.kind : change.kind?.type;
        return kind === 'add';
      });
      const target = paths.length > 1 ? `${paths[0]} (+${paths.length - 1})` : paths[0] ?? 'File changes';
      const row = entry('activity', ['File changes', ...paths].join('\n'), item.id, channel);
      row.activity = {
        kind: 'tool',
        action: allAdds ? 'write' : 'edit',
        target,
        additions: hasCounts ? totalAdd : undefined,
        deletions: hasCounts ? totalDel : undefined,
        status,
        startedAt,
        endedAt,
        durationMs: endedAt !== undefined ? Math.max(0, endedAt - startedAt) : undefined,
      };
      const diffs = changes
        .map((change) => {
          const diff = text(change.diff).trim();
          if (!diff) return '';
          return paths.length > 1 && change.path ? `--- ${change.path}\n${diff}` : diff;
        })
        .filter(Boolean)
        .join('\n\n');
      if (diffs) row.detail = diffs.slice(0, 12_000);
      return;
    }
    if (item.type === 'mcpToolCall' || item.type === 'dynamicToolCall') {
      const status = codexStatus(item.status, completed);
      const endedAt = completedAt ?? (status !== 'active' ? prev?.activity?.endedAt ?? now : undefined);
      const label = item.type === 'mcpToolCall' ? `${item.server} · ${item.tool}` : text(item.tool);
      const row = entry('activity', `${label} · ${item.status}`, item.id, channel);
      row.activity = {
        kind: 'trace',
        action: item.readOnlyHint ? 'read' : 'run',
        target: label,
        status,
        startedAt,
        endedAt,
        durationMs: typeof item.durationMs === 'number'
          ? item.durationMs
          : endedAt !== undefined
            ? Math.max(0, endedAt - startedAt)
            : undefined,
      };
      row.detail = formatDetailValue({
        arguments: item.arguments,
        ...(item.result !== undefined && item.result !== null ? { result: item.result } : {}),
        ...(item.contentItems !== undefined && item.contentItems !== null ? { output: item.contentItems } : {}),
        ...(item.error !== undefined && item.error !== null ? { error: item.error } : {}),
      });
      return;
    }
    if (item.type === 'webSearch') {
      const query = text(item.action?.query) || text(item.query) || text(item.action?.url) || 'Web search';
      const status: ChatActivityStatus = completed || completedAt !== undefined ? 'complete' : 'active';
      const endedAt = completedAt ?? (status === 'complete' ? prev?.activity?.endedAt ?? now : undefined);
      const { results, moreCount } = extractSearchResults(item.results);
      const row = entry('activity', `Search · ${query}`, item.id, channel);
      row.activity = {
        kind: 'search',
        query,
        target: query,
        results,
        moreCount,
        status,
        startedAt,
        endedAt,
        durationMs: endedAt !== undefined ? Math.max(0, endedAt - startedAt) : undefined,
      };
      return;
    }
    if (item.type === 'imageView') {
      const row = entry('activity', `Read ${text(item.path)}`, item.id, channel);
      row.activity = {
        kind: 'tool',
        action: 'read',
        target: text(item.path),
        status: completed ? 'complete' : 'active',
        startedAt,
        endedAt: completedAt ?? (completed ? now : undefined),
      };
      return;
    }
    if (item.type === 'collabAgentToolCall' || item.type === 'subAgentActivity') {
      const label = item.type === 'collabAgentToolCall' ? `${item.tool}` : `${item.kind}`;
      const status = item.type === 'collabAgentToolCall' ? codexStatus(item.status, completed) : completed ? 'complete' : 'active';
      const endedAt = completedAt ?? (status !== 'active' ? now : undefined);
      const row = entry('activity', label, item.id, channel);
      row.activity = { kind: 'step', target: label, status, startedAt, endedAt };
      row.detail = formatDetailValue(item.prompt ?? item);
      return;
    }
    if (item.type === 'exitedReviewMode') {
      if (!includeUser) settleActiveActivities(entries, now);
      entry('assistant', text(item.review), item.id, channel);
      return;
    }
    if (item.type === 'contextCompaction') {
      const row = entry('activity', 'Compacted conversation context', item.id, channel);
      row.activity = { kind: 'step', target: 'Compacted conversation context', status: 'complete', startedAt, endedAt: completedAt ?? startedAt };
    }
  }

  function ask(message: RpcMessage) {
    const id = message.id as string | number;
    const params = message.params ?? {};
    if (!rpc) return;
    if (message.method === 'item/tool/requestUserInput') {
      const row = entry('activity', 'Codex asked a question', undefined, turn?.command ? 'command' : undefined);
      row.questions = (params.questions ?? []).map((question: RpcMessage) => ({
        id: question.id, label: question.question, secret: question.isSecret,
        options: question.options?.map((option: RpcMessage) => option.label), allowOther: question.isOther,
      }));
      interactions.set(row.id, { entry: row, serverRequest: id, resolve(value) {
        if (value !== null && (typeof value !== 'object' || Array.isArray(value))) throw new Error('Enter your answers.');
        const answers = Object.fromEntries((row.questions ?? []).flatMap((question) => {
          const valueForQuestion = value && (value as Record<string, unknown>)[question.id];
          return typeof valueForQuestion === 'string' && valueForQuestion.trim()
            ? [[question.id, { answers: [valueForQuestion.slice(0, 4000)] }]] : [];
        }));
        rpc?.respond(id, { answers });
      } });
    } else if (['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/permissions/requestApproval'].includes(message.method)) {
      const detail = entries.find((item) => item.id === params.itemId);
      const requestingPermissions = message.method === 'item/permissions/requestApproval';
      const summary = message.method === 'item/commandExecution/requestApproval' ? 'Command approval'
        : requestingPermissions ? 'Additional permissions requested' : 'File change approval';
      const row = entry('activity', [summary, params.command || detail?.text, params.cwd, params.reason,
        params.networkApprovalContext?.host, params.grantRoot, requestingPermissions && JSON.stringify(params.permissions)].filter(Boolean).join('\n'),
        undefined, turn?.command ? 'command' : undefined);
      const choices = requestingPermissions ? ['accept', 'acceptForSession', 'decline'] : (params.availableDecisions ?? ['accept', 'acceptForSession', 'decline']);
      row.permission = { options: choices.filter((choice: unknown) => typeof choice === 'string' && Object.hasOwn(approvalLabels, choice))
        .map((choice: string) => ({ id: choice, label: approvalLabels[choice] })) };
      interactions.set(row.id, { entry: row, serverRequest: id, resolve(value) {
        if (requestingPermissions) {
          rpc?.respond(id, { permissions: value === 'accept' || value === 'acceptForSession' ? params.permissions : {}, scope: value === 'acceptForSession' ? 'session' : 'turn' });
        } else rpc?.respond(id, { decision: value ?? 'cancel' });
      } });
    } else if (message.method === 'mcpServer/elicitation/request') {
      rpc.respond(id, { action: 'cancel' });
      notice('An MCP server requested an interaction this workspace does not display.');
    } else {
      rpc.reject(id, -32601, 'Request is not supported by this client.');
      notice(`Codex requested an unsupported client action (${message.method}).`);
    }
    update();
  }

  function receive(message: RpcMessage) {
    if (closed || !message.method) return;
    const params = message.params ?? {};
    if (message.id !== undefined) {
      ask(message);
      return;
    }
    if (params.threadId && params.threadId !== threadId) return;
    switch (message.method) {
      case 'turn/started':
        if (turn) {
          turn.id = params.turn.id;
          if (turn.interrupt) void interrupt();
        }
        break;
      case 'turn/completed':
        if (turn?.id && params.turn.id !== turn.id) return;
        const command = Boolean(turn?.command);
        turn = undefined;
        settleActiveActivities(entries);
        reasoningBuffers.clear();
        for (const action of interactions.values()) {
          if (action.serverRequest !== undefined) retireInteraction(action.entry.id);
        }
        if (params.turn.error?.message) notice(params.turn.error.message, command);
        if (params.turn.status === 'interrupted') notice('Response stopped.', command);
        break;
      case 'item/agentMessage/delta':
      case 'item/plan/delta': {
        settleActiveActivities(entries);
        const previous = entries.find((item) => item.id === params.itemId);
        entry('assistant', (previous?.text ?? '') + params.delta, params.itemId, turn?.command ? 'command' : undefined);
        break;
      }
      case 'item/reasoning/summaryPartAdded': {
        const itemId = text(params.itemId);
        if (!itemId) return;
        const buf = reasoningBuffers.get(itemId) ?? { summary: [], content: [], startedAt: Date.now() };
        const idx = typeof params.summaryIndex === 'number' ? params.summaryIndex : buf.summary.length;
        buf.summary[idx] ??= '';
        reasoningBuffers.set(itemId, buf);
        upsertReasoning(itemId, buf.summary, buf.content, 'active', buf.startedAt, undefined, turn?.command ? 'command' : undefined);
        break;
      }
      case 'item/reasoning/summaryTextDelta': {
        const itemId = text(params.itemId);
        if (!itemId) return;
        const buf = reasoningBuffers.get(itemId) ?? { summary: [], content: [], startedAt: Date.now() };
        const idx = typeof params.summaryIndex === 'number' ? params.summaryIndex : 0;
        buf.summary[idx] = (buf.summary[idx] ?? '') + text(params.delta);
        reasoningBuffers.set(itemId, buf);
        upsertReasoning(itemId, buf.summary, buf.content, 'active', buf.startedAt, undefined, turn?.command ? 'command' : undefined);
        break;
      }
      case 'item/reasoning/textDelta': {
        const itemId = text(params.itemId);
        if (!itemId) return;
        const buf = reasoningBuffers.get(itemId) ?? { summary: [], content: [], startedAt: Date.now() };
        const idx = typeof params.contentIndex === 'number' ? params.contentIndex : 0;
        buf.content[idx] = (buf.content[idx] ?? '') + text(params.delta);
        reasoningBuffers.set(itemId, buf);
        upsertReasoning(itemId, buf.summary, buf.content, 'active', buf.startedAt, undefined, turn?.command ? 'command' : undefined);
        break;
      }
      case 'item/started':
        renderItem(params.item, false, false);
        break;
      case 'item/completed':
        renderItem(params.item, false, true);
        break;
      case 'item/commandExecution/outputDelta':
      case 'item/fileChange/outputDelta': {
        const item = entries.find((row) => row.id === params.itemId);
        if (item) item.detail = ((item.detail ? item.detail + (item.detail.endsWith('\n') || item.detail.includes('\n\n') ? '' : '\n\n') : '') + text(params.delta)).slice(-12_000);
        break;
      }
      case 'thread/compacted': {
        const row = entry('activity', 'Compacted conversation context', undefined, turn?.command ? 'command' : undefined);
        const now = Date.now();
        row.activity = { kind: 'step', target: 'Compacted conversation context', status: 'complete', startedAt: now, endedAt: now };
        break;
      }
      case 'thread/tokenUsage/updated':
        usage = params.tokenUsage;
        return;
      case 'serverRequest/resolved':
        for (const action of interactions.values()) {
          if (action.serverRequest === params.requestId) retireInteraction(action.entry.id);
        }
        break;
      case 'error':
        if (!params.willRetry && params.error?.message && !turn) notice(params.error.message);
        break;
      default:
        return;
    }
    queueUpdate();
  }

  async function connect() {
    if (closed) throw new Error('The session has ended.');
    if (!rpc) {
      const connection = connectAgentRpc(executable, ['app-server', '--listen', 'stdio://'], cwd, env, receive, (error) => {
        if (rpc !== connection) return;
        rpc = undefined;
        initialized = undefined;
        loaded = false;
        if (turn) {
          turn = undefined;
          errorMessage(error);
        }
        for (const id of interactions.keys()) retireInteraction(id);
        update();
      });
      rpc = connection;
      initialized = connection.request('initialize', {
        clientInfo: { name: 'swe-workspace', title: 'SWE Workspace', version: '0.1.0' },
        capabilities: { experimentalApi: true },
      }).then((result) => {
        connection.notify('initialized');
        return result;
      }).catch((error) => {
        connection.close();
        throw error;
      });
    }
    const connection = rpc;
    await initialized;
    return connection;
  }

  function adopt(result: RpcMessage, restoreHistory: boolean) {
    const previousId = threadId;
    thread = result;
    threadId = result.thread.id;
    model = result.model;
    effort = result.reasoningEffort;
    serviceTier = result.serviceTier;
    loaded = true;
    usage = undefined;
    mode = result.collaborationMode?.mode ?? mode;
    if (restoreHistory) {
      reasoningBuffers.clear();
      const actionEntries = entries.filter((item) => item.channel === 'command');
      entries = [];
      for (const item of (result.thread.turns ?? []).flatMap((savedTurn: RpcMessage) => savedTurn.items ?? [])) renderItem(item, true, true);
      entries = [...entries, ...actionEntries].slice(-250);
    }
    if (previousId && previousId !== threadId) rpc?.request('thread/unsubscribe', { threadId: previousId }).catch(() => {});
  }

  async function useThread(connection: Awaited<ReturnType<typeof connect>>) {
    if (!loaded) {
      const selectedModel = model;
      const selectedEffort = effort;
      const selectedMode = mode;
      const selectedTier = serviceTier;
      const settings = { cwd, ...(selectedModel ? { model: selectedModel } : {}),
        ...(selectedEffort ? { config: { model_reasoning_effort: selectedEffort } } : {}) };
      const result = await (threadId
        ? connection.request('thread/resume', { ...settings, threadId, excludeTurns: true })
        : connection.request('thread/start', settings));
      adopt(result, false);
      effort = selectedEffort ?? effort;
      serviceTier = selectedTier === undefined ? serviceTier : selectedTier;
      mode = selectedMode;
    }
    return threadId!;
  }

  function choose(label: string, options: { id: string; label: string }[], select: (id: string) => void | Promise<void>) {
    const row = entry('activity', label, undefined, 'command');
    row.permission = { options };
    interactions.set(row.id, { entry: row, resolve: (value) => typeof value === 'string' ? select(value) : undefined });
  }

  async function decide(id: string, value: unknown) {
    const action = interactions.get(id);
    if (!action) throw new Error('This request has expired.');
    if (action.entry.permission && value !== null && !action.entry.permission.options.some((option) => option.id === value)) {
      throw new Error('Choose an available option.');
    }
    const wasCommand = runningCommand;
    runningCommand ||= action.entry.channel === 'command';
    try { await action.resolve(value); }
    finally { runningCommand = wasCommand; }
    retireInteraction(id);
    update();
  }

  function useModel(item: RpcMessage) {
    model = item.model;
    effort = item.defaultReasoningEffort;
    serviceTier = undefined;
    const efforts = item.supportedReasoningEfforts ?? [];
    if (efforts.length > 1) {
      choose(`Reasoning effort for ${item.displayName}`, efforts.map(({ reasoningEffort }: RpcMessage) => ({ id: reasoningEffort, label: reasoningEffort })), (id) => {
        effort = id;
        notice(`Using ${item.displayName} · ${id}.`);
      });
    } else notice(`Using ${item.displayName}.`);
  }

  async function runTurn(connection: Awaited<ReturnType<typeof connect>>, id: string, method: 'turn/start' | 'review/start' | 'thread/compact/start', params: object) {
    const current: Turn = { interrupt: false, command: runningCommand };
    turn = current;
    try {
      const result = await connection.request(method, { threadId: id, ...params });
      if (turn === current && result.turn?.id) current.id ??= result.turn.id;
      if (turn === current && current.interrupt && current.id) await interrupt();
    } catch (error) {
      if (turn === current) turn = undefined;
      throw error;
    }
  }

  async function prompt(connection: Awaited<ReturnType<typeof connect>>, input: string) {
    const id = await useThread(connection);
    const skillNames = [...input.matchAll(/(?:^|\s)\$([a-z][a-z0-9-]*)(?![a-z0-9-])/gi)].map((match) => match[1]);
    const mentioned = new Set(skillNames);
    const skillInput = mentioned.size ? await connection.request('skills/list', { cwds: [cwd] })
      .then(({ data }) => (data ?? []).flatMap((group: RpcMessage) => group.skills ?? [])
        .filter((skill: RpcMessage) => skill.enabled && mentioned.has(skill.name) && skill.path)
        .map((skill: RpcMessage) => ({ type: 'skill', name: skill.name, path: skill.path })))
      .catch(() => []) : [];
    await runTurn(connection, id, 'turn/start', {
      input: [{ type: 'text', text: input }, ...skillInput], model, effort, summary: 'detailed',
      permissions: permissionProfile, serviceTier,
      ...(model ? { collaborationMode: { mode, settings: { model, reasoning_effort: effort, developer_instructions: null } } } : {}),
    });
  }

  async function resume(connection: Awaited<ReturnType<typeof connect>>, id: string) {
    if (working || turn) throw new Error('Wait for the current response to finish.');
    working = true;
    update();
    try {
      const { thread: saved } = await connection.request('thread/read', { threadId: id });
      if (saved.cwd !== cwd) throw new Error('This conversation belongs to a different folder.');
      adopt(await connection.request('thread/resume', { threadId: id }), true);
      notice(`Resumed ${saved.name || saved.id}.`);
    } finally {
      working = false;
      update();
    }
  }

  async function command(connection: Awaited<ReturnType<typeof connect>>, name: string, arg: string) {
    switch (name) {
      case 'model': {
        const { data } = await connection.request('model/list', { limit: 50 });
        const available = (data ?? []).filter((item: RpcMessage) => !item.hidden);
        const selected = available.find((item: RpcMessage) => item.model === arg || item.id === arg);
        if (arg && !selected) throw new Error(`Model ${arg} is unavailable. Use /model to see available models.`);
        if (selected) useModel(selected);
        else if (available.length) choose('Choose a model', available.map((item: RpcMessage) => ({
          id: item.id, label: item.displayName,
        })), (id) => useModel(available.find((item: RpcMessage) => item.id === id)!));
        else notice('Codex returned no available models.');
        break;
      }
      case 'resume': {
        if (arg) return resume(connection, arg);
        const { data } = await connection.request('thread/list', { cwd, limit: 20 });
        const saved = (data ?? []).filter((item: RpcMessage) => item.cwd === cwd);
        if (saved.length) choose('Resume a conversation', saved.map((item: RpcMessage) => ({
          id: item.id, label: text(item.name || item.preview || item.id).slice(0, 90),
        })), (id) => resume(connection, id));
        else notice('No saved Codex conversations in this folder.');
        break;
      }
      case 'new':
      case 'clear':
        adopt(await connection.request('thread/start', { cwd, model }), true);
        if (arg) await connection.request('thread/name/set', { threadId, name: arg });
        notice('Started a new conversation.');
        break;
      case 'fork': {
        const id = await useThread(connection);
        adopt(await connection.request('thread/fork', { threadId: id }), true);
        notice('Forked the conversation. The original remains in saved sessions.');
        break;
      }
      case 'archive': {
        const id = await useThread(connection);
        const fresh = await connection.request('thread/start', { cwd, model });
        await connection.request('thread/archive', { threadId: id });
        adopt(fresh, true);
        notice('Conversation archived. Started a new conversation.');
        break;
      }
      case 'rename': {
        if (!arg) throw new Error('Use /rename followed by the new name.');
        const id = await useThread(connection);
        await connection.request('thread/name/set', { threadId: id, name: arg });
        notice(`Renamed the conversation to ${arg}.`);
        break;
      }
      case 'plan':
        mode = arg === 'off' ? 'default' : 'plan';
        notice(mode === 'plan' ? 'Plan mode enabled. Use /plan off to return to default mode.' : 'Default mode enabled.');
        if (arg && arg !== 'off') await prompt(connection, arg);
        break;
      case 'compact':
        await runTurn(connection, await useThread(connection), 'thread/compact/start', {});
        break;
      case 'review':
        await runTurn(connection, await useThread(connection), 'review/start', {
          target: arg ? { type: 'custom', instructions: arg } : { type: 'uncommittedChanges' },
        });
        break;
      case 'status':
      case 'permissions': {
        const id = await useThread(connection);
        const policy = typeof thread?.approvalPolicy === 'string' ? thread.approvalPolicy : JSON.stringify(thread?.approvalPolicy);
        const sandbox = thread?.sandbox?.type ?? thread?.sandbox;
        const profile = permissionProfile ?? thread?.activePermissionProfile?.id;
        const selected = profile ? `Permission profile: ${profile}` : `Sandbox: ${sandbox}`;
        if (name === 'status') notice([`Thread: ${id}`, `Folder: ${cwd}`, `Model: ${model}${effort ? ` · ${effort}` : ''}`, `Mode: ${mode}`,
          selected, `Approval policy: ${policy}`, ...(usage?.total?.totalTokens ? [`Tokens: ${usage.total.totalTokens.toLocaleString()}`] : [])].join('\n'));
        else {
          notice([selected, `Approval policy: ${policy}`, `Folder: ${cwd}`].join('\n'));
          const { data } = await connection.request('permissionProfile/list', { cwd, limit: 50 });
          const profiles = (data ?? []).filter((profile: RpcMessage) => profile.allowed);
          if (profiles.length) choose('Permission profile for subsequent turns', profiles.map((profile: RpcMessage) => ({
            id: profile.id, label: [profile.id, profile.description].filter(Boolean).join(' · '),
          })), (profile) => {
            permissionProfile = profile;
            notice(`Selected ${profile} for subsequent turns.`);
          });
        }
        break;
      }
      case 'diff': {
        const options = { cwd, env, maxBuffer: 2_000_000, timeout: 5000 };
        const [unstaged, staged] = await Promise.all([
          git('git', ['--no-pager', 'diff', '--no-ext-diff', '--no-textconv'], options),
          git('git', ['--no-pager', 'diff', '--no-ext-diff', '--no-textconv', '--cached'], options),
        ]);
        if (!staged.stdout && !unstaged.stdout) notice('No tracked changes.');
        else for (const [label, output] of [['Staged changes', staged.stdout], ['Unstaged changes', unstaged.stdout]]) {
          if (output) entry('activity', label, undefined, 'command').detail = output.slice(0, 12_000);
        }
        break;
      }
      case 'goal': {
        const id = await useThread(connection);
        if (arg === 'clear') {
          await connection.request('thread/goal/clear', { threadId: id });
          notice('Goal cleared.');
        } else {
          const { goal } = await (!arg ? connection.request('thread/goal/get', { threadId: id })
            : connection.request('thread/goal/set', {
              threadId: id, ...(arg === 'pause' || arg === 'resume' ? { status: arg === 'pause' ? 'paused' : 'active' } : { objective: arg }),
            }));
          notice(goal ? `${goal.objective} · ${goal.status}` : 'No goal set. Use /goal followed by an objective.');
        }
        break;
      }
      case 'skills': {
        const { data } = await connection.request('skills/list', { cwds: [cwd] });
        const skills = (data ?? []).flatMap((group: RpcMessage) => group.skills ?? []);
        notice(skills.map((item: RpcMessage) => `${item.name} · ${item.shortDescription || item.description}`).join('\n') || 'No skills available for this folder.');
        break;
      }
      case 'ps': {
        const id = await useThread(connection);
        const { data } = await connection.request('thread/backgroundTerminals/list', { threadId: id, limit: 30 });
        notice((data ?? []).map((item: RpcMessage) => `${item.processId} · ${item.command}`).join('\n') || 'No background terminals in this thread.');
        break;
      }
      case 'stop': {
        const id = await useThread(connection);
        await connection.request('thread/backgroundTerminals/clean', { threadId: id });
        notice('Stopped background terminals for this thread.');
        break;
      }
      case 'fast': {
        await useThread(connection);
        const { data } = await connection.request('model/list', { limit: 50 });
        const current = (data ?? []).find((item: RpcMessage) => item.model === model);
        const tiers = current?.serviceTiers ?? [];
        if (!tiers.length) notice('No speed tiers are available for this model.');
        else choose('Speed tier', [{ id: 'default', label: 'Default' }, ...tiers.map((tier: RpcMessage) => ({
          id: tier.id, label: tier.name ?? tier.displayName ?? tier.id,
        })).filter((tier: RpcMessage) => tier.id !== 'default')], (id) => {
          serviceTier = id === 'default' ? null : id;
          notice(`Speed tier: ${id}.`);
        });
        break;
      }
      case 'init':
        await prompt(connection, 'Inspect this repository and draft or update a concise AGENTS.md with instructions for working in it. Preserve existing project-specific guidance.');
        break;
      case 'mcp': {
        const { data } = await connection.request('mcpServerStatus/list', { limit: 50 });
        notice((data ?? []).map((item: RpcMessage) => `${item.name} · ${item.authStatus}`).join('\n') || 'No MCP servers configured.');
        break;
      }
      case 'apps': {
        const { data } = await connection.request('app/list', { threadId: await useThread(connection), limit: 50 });
        notice((data ?? []).filter((item: RpcMessage) => item.isAccessible).map((item: RpcMessage) => (
          `${item.name || item.id}${item.isEnabled ? ' · enabled' : ''}`
        )).join('\n') || 'No apps available.');
        break;
      }
      case 'plugins': {
        const { marketplaces } = await connection.request('plugin/list', { cwds: [cwd] });
        const plugins = (marketplaces ?? []).flatMap((marketplace: RpcMessage) => marketplace.plugins ?? []);
        notice(plugins.map((item: RpcMessage) => `${item.name || item.id}${item.installed ? ' · installed' : ''}${item.enabled ? ' · enabled' : ''}`)
          .join('\n') || 'No plugins available.');
        break;
      }
      case 'hooks': {
        const { data } = await connection.request('hooks/list', { cwds: [cwd] });
        const hooks = (data ?? []).flatMap((group: RpcMessage) => group.hooks ?? []);
        notice(hooks.map((item: RpcMessage) => [item.eventName ?? item.event, item.sourcePath ?? item.path, item.status]
          .map(text).filter(Boolean).join(' · ')).filter(Boolean).join('\n') || 'No hooks configured.');
        break;
      }
      case 'usage': {
        const { rateLimits, rateLimitsByLimitId } = await connection.request('account/rateLimits/read');
        const limits = Object.values(rateLimitsByLimitId ?? { default: rateLimits });
        notice(limits.flatMap((limit: any) => [limit?.primary, limit?.secondary].filter(Boolean).map((window) => {
          const reset = window.resetsAt ? ` · resets ${new Date(window.resetsAt * 1000).toISOString()}` : '';
          return `${limit.limitName ?? 'Usage'} · ${window.usedPercent}% used${reset}`;
        })).join('\n') || 'No usage limits returned by Codex.');
        break;
      }
    }
  }

  async function getModels(): Promise<ChatModelCatalog> {
    const connection = await connect();
    const [{ data }, effective] = await Promise.all([
      connection.request('model/list', { limit: 100 }),
      model ? undefined : connection.request('config/read', { cwd }).catch(() => undefined),
    ]);
    const available: RpcMessage[] = (data ?? []).filter((item: RpcMessage) => !item.hidden && item.model);
    modelCatalog = available.map((item) => ({
      id: item.model, label: item.displayName, detail: item.description,
      efforts: (item.supportedReasoningEfforts ?? []).map(({ reasoningEffort }: RpcMessage) => reasoningEffort),
      defaultEffort: item.defaultReasoningEffort,
    }));
    const selected = modelCatalog.find((item) => item.id === model)
      ?? modelCatalog.find((item) => item.id === effective?.config?.model)
      ?? modelCatalog.find((item) => item.id === available.find((item) => item.isDefault)?.model)
      ?? modelCatalog[0];
    if (!closed && !model && selected) {
      model = selected.id;
      effort = effective?.config?.model_reasoning_effort ?? selected.defaultEffort;
      update();
    }
    return { models: modelCatalog, modes: true, selection: selected && {
      model: selected.id, effort: model === selected.id ? effort ?? selected.defaultEffort : selected.defaultEffort, mode,
    } };
  }

  async function setModel(selection: ChatModelSelection) {
    if (closed || working || turn) throw new Error('Wait for the current response to finish.');
    if (!modelCatalog.length) await getModels();
    if (closed || working || turn) throw new Error('Wait for the current response to finish.');
    const choice = modelCatalog.find((item) => item.id === selection.model);
    if (!choice || (selection.effort && !choice.efforts.includes(selection.effort))
      || (selection.mode && selection.mode !== 'default' && selection.mode !== 'plan')) {
      throw new Error('Choose a model and effort supported by Codex.');
    }
    if (model !== choice.id) serviceTier = undefined;
    model = choice.id;
    effort = selection.effort ?? choice.defaultEffort;
    mode = selection.mode ?? mode;
    update();
  }

  async function send(input: string) {
    const match = input.match(/^\/([a-z][a-z0-9-]*)(?:[ \t]+([\s\S]*))?$/i);
    const name = match?.[1].toLowerCase();
    const arg = match?.[2]?.trim() ?? '';
    if (closed || working || (turn && (name || turn.command || !turn.id || turn.interrupt))) throw new Error('Wait for the current response to finish.');
    working = true;
    for (const action of interactions.values()) {
      if (action.serverRequest === undefined) retireInteraction(action.entry.id);
    }
    const message = input.startsWith('//') ? input.slice(1) : input;
    runningCommand = Boolean(name);
    if (name) entry('activity', `/${name}`, undefined, 'command');
    else entry('user', message);
    update();
    try {
      if (name === 'help') notice(commands.map((item) => `/${item.name} · ${item.description}`).join('\n'));
      else if (name && !commands.some((item) => item.name === name)) notice(`/${name} is unavailable in this GUI. Use /help to see available commands.`);
      else {
        const connection = await connect();
        if (turn?.id) await connection.request('turn/steer', {
          threadId, expectedTurnId: turn.id, input: [{ type: 'text', text: message }],
        });
        else if (name === 'resume' && arg) {
          working = false;
          await resume(connection, arg);
        } else if (name) await command(connection, name, arg);
        else await prompt(connection, message);
      }
    } catch (error) {
      errorMessage(error);
    } finally {
      working = false;
      runningCommand = false;
      update();
    }
  }

  async function interrupt() {
    if (!turn) return;
    turn.interrupt = true;
    update();
    if (turn.id && rpc) {
      const current = turn;
      try { await rpc.request('turn/interrupt', { threadId, turnId: turn.id }); }
      catch (error) {
        if (turn === current) current.interrupt = false;
        errorMessage(error);
        update();
      }
    }
  }

  function dispose() {
    closed = true;
    turn = undefined;
    working = false;
    loaded = false;
    const oldRpc = rpc;
    rpc = undefined;
    initialized = undefined;
    for (const id of interactions.keys()) retireInteraction(id);
    clearTimeout(flush);
    oldRpc?.close();
    publish(snapshot());
  }

  function prepare() {
    void getModels().catch(() => { /* Choosing a model retries discovery and surfaces the error. */ });
  }

  function resumeSession(nextPath?: string) {
    if (nextPath) executable = nextPath;
    if (!closed) return;
    closed = false;
    loaded = false;
    prepare();
    publish(snapshot());
  }

  function exportState(): SavedCodexChat {
    return {
      entries: entries.map(({ permission, questions, ...rest }) => rest),
      threadId,
      model,
      effort,
      mode,
    };
  }

  return { snapshot, send, decide, interrupt, dispose, prepare, resume: resumeSession, getModels, setModel, exportState };
}
