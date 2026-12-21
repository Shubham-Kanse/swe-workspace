import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify, stripVTControlCharacters } from 'node:util';
import { classifyToolActivity, extractSearchResults, formatDetailValue, settleActiveActivities } from './chat-activity.ts';
import type { ChatActivityStatus, ChatCommand, ChatEntry, ChatModel, ChatModelCatalog, ChatModelSelection, ChatUpdate } from '../src/chat-protocol.ts';

const maxEntries = 250;
const maxText = 24_000;
const maxTranscript = 240_000;
const runCommand = promisify(execFile);

interface Agent {
  id: string;
  label: string;
  path: string;
}

function cliArgs(agent: string, prompt: string, session?: string, model?: string, permissionMode?: string, effort?: string, command?: string) {
  const modelArgs = model ? ['--model', model] : [];
  switch (agent) {
    case 'claude':
      return ['--print', '--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json',
        '--include-partial-messages', '--permission-prompt-tool', 'stdio', ...(session ? ['--resume', session] : []),
        ...modelArgs, ...(permissionMode ? ['--permission-mode', permissionMode] : []), ...(effort ? ['--effort', effort] : [])];
    case 'cursor':
      return ['--print', '--output-format', 'stream-json', ...modelArgs, ...(session ? ['--resume', session] : []), '--', prompt];
    case 'opencode':
      return ['run', '--format', 'json', ...modelArgs, ...(session ? ['--session', session] : []),
        ...(command ? ['--command', command] : []), '--', prompt];
    case 'kiro':
      return ['acp'];
    default:
      throw new Error('This agent does not support chat sessions.');
  }
}

interface Turn {
  process: ChildProcessWithoutNullStreams;
  stopped: boolean;
  finished: boolean;
  preparing?: boolean;
  stderr: string;
  error?: string;
  escalation?: ReturnType<typeof setTimeout>;
}

export interface SavedAgentChat {
  entries?: ChatEntry[];
  nativeSession?: string;
  model?: string;
  effort?: string;
  permissionMode?: string;
  commands?: ChatCommand[];
}

export function createAgentChat(agent: Agent, cwd: string, env: NodeJS.ProcessEnv, publish: (update: ChatUpdate) => void, saved?: SavedAgentChat) {
  let executable = agent.path;
  const entries: ChatEntry[] = Array.isArray(saved?.entries)
    ? saved.entries.slice(-maxEntries).map(({ permission, questions, ...rest }) => rest)
    : [];
  let commands: ChatCommand[] = Array.isArray(saved?.commands) ? saved.commands : [];
  const kiroExtensionCommands = new Set<string>();
  const unavailableCommands = new Set<string>();
  const interactions = new Map<string, { entry: ChatEntry; complete: (value: unknown) => void; active?: Turn }>();
  let models: ChatModel[] = [];
  let model: string | undefined = saved?.model;
  let effort: string | undefined = saved?.effort;
  let kiroModelConfig = false;
  let kiroModelOverride: string | undefined;
  let permissionMode: string | undefined = saved?.permissionMode;
  let nativeSession: string | undefined = saved?.nativeSession;
  let turn: Turn | undefined;

  function snapshot(): ChatUpdate {
    let remaining = maxTranscript;
    for (let index = entries.length - 1; index >= 0; index--) {
      remaining -= entries[index].text.length;
      if (remaining < 0 && !entries.slice(0, index + 1).some((entry) => interactions.has(entry.id))) {
        entries.splice(0, index + 1);
        break;
      }
    }
    return {
      type: 'chat', entries, busy: Boolean(turn), commands, model, effort,
      canSelectModel: models.length > 0 || ['cursor', 'opencode'].includes(agent.id),
      modelLabel: models.find((item) => item.id === model)?.label,
    };
  }

  const AUTH_NOTICE_RE = /not logged in|please log(?:in| in)|\/login\b|kiro-cli login|codex login|claude auth login|unauthorized|authentication_error|invalid api key|invalid_api_key/i;

  function add(role: ChatEntry['role'], text: string, channel?: ChatEntry['channel']): ChatEntry {
    const entry = { id: randomUUID(), role, text: text.slice(0, maxText), channel };
    entries.push(entry);
    if (entries.length > maxEntries) entries.splice(0, entries.length - maxEntries);
    return entry;
  }

  function retire(id: string) {
    const request = interactions.get(id);
    if (!request) return;
    delete request.entry.permission;
    delete request.entry.questions;
    interactions.delete(id);
  }

  function decide(id: string, option: unknown) {
    const request = interactions.get(id);
    if (!request || (request.active && request.active !== turn)) throw new Error('This request has expired.');
    const { entry } = request;
    if (entry.permission && option !== null && !entry.permission.options.some((item) => item.id === option)) {
      throw new Error('Select one of the options provided by the agent.');
    }
    request.complete(option);
    const label = entry.permission?.options.find((item) => item.id === option)?.label;
    if (label || option === null) entry.text = `${entry.text} · ${label ?? 'Cancelled'}`;
    retire(id);
    publish(snapshot());
  }

  function send(input: string, preparing = false) {
    if (turn?.preparing && !preparing) {
      const stale = turn;
      stale.stopped = true;
      stale.process.kill('SIGTERM');
      stale.escalation = setTimeout(() => stale.process.kill('SIGKILL'), 3000);
      stale.escalation.unref();
      turn = undefined;
    }
    if (turn) throw new Error('Wait for the current response to finish.');
    const match = preparing ? null : /^\/([\w:-]+)(?:[ \t]+([\s\S]*))?$/.exec(input);
    const slashCommand = match?.[1];
    const background = Boolean(slashCommand);
    const channel = background ? 'command' : undefined;
    const addOutput = (role: ChatEntry['role'], text: string) => add(role, text, channel);
    if (slashCommand === 'model' && models.length) {
      const option = models.find(({ id }) => id === match?.[2]?.trim());
      if (option) setModel({ model: option.id });
      else if (match?.[2]) throw new Error('Choose a model from the model picker.');
      else {
        const row = addOutput('activity', 'Choose a model');
        row.permission = { options: models.map(({ id, label }) => ({ id, label })) };
        interactions.set(row.id, { entry: row, complete: (value) => { if (typeof value === 'string') setModel({ model: value }); } });
        publish(snapshot());
      }
      return;
    }
    if (slashCommand && !commands.some((item) => item.name === slashCommand)) {
      addOutput('notice', `/${slashCommand} is unavailable in this GUI. Open the command menu to see what the CLI exposed.`);
      publish(snapshot());
      return;
    }
    const prompt = slashCommand && agent.id === 'opencode' ? match?.[2] ?? '' : input.startsWith('//') ? input.slice(1) : input;
    const previousSession = nativeSession;
    const process = spawn(executable, cliArgs(agent.id, prompt, previousSession, model, permissionMode, effort, slashCommand), { cwd, env });
    const active: Turn = { process, stopped: false, finished: false, preparing, stderr: '' };
    for (const id of interactions.keys()) retire(id);
    turn = active;
    if (!preparing) {
      if (background) addOutput('activity', `/${slashCommand}`);
      else add('user', prompt);
    }
    publish(snapshot());
    let response: ChatEntry | undefined;
    let buffer = '';
    let publishing: ReturnType<typeof setTimeout> | undefined;
    let lastPublishedAt = Date.now();
    let prompting = false;
    let localResult = preparing;
    let partialClaude = false;
    let kiroThought: ChatEntry | undefined;
    let cursorThought: ChatEntry | undefined;
    let claudeThinking: ChatEntry | undefined;
    const claudeBlocks = new Map<number, { type: string; entry?: ChatEntry; partialJson?: string; toolId?: string; toolName?: string }>();
    const activityEntries = new Map<string, ChatEntry>();

    function publishNow() {
      clearTimeout(publishing);
      publishing = undefined;
      lastPublishedAt = Date.now();
      publish(snapshot());
    }

    function queuePublish() {
      const elapsed = Date.now() - lastPublishedAt;
      if (elapsed >= 16) {
        publishNow();
        return;
      }
      publishing ??= setTimeout(publishNow, 16 - elapsed);
    }

    function toActivityStatus(raw?: unknown): ChatActivityStatus {
      const val = typeof raw === 'string' ? raw.toLowerCase() : '';
      if (val === 'failed' || val === 'error' || val === 'declined') return 'failed';
      if (val === 'completed' || val === 'complete' || val === 'done' || val === 'success') return 'complete';
      return 'active';
    }

    function answer(text: unknown, append = false) {
      if (typeof text !== 'string' || !text) return;
      kiroThought = undefined;
      cursorThought = undefined;
      settleActiveActivities(entries);
      response ??= addOutput('assistant', '');
      response.text = (append ? response.text + text : text).slice(0, maxText);
      queuePublish();
    }

    function appendThinking(chunk: string, existingEntry?: ChatEntry, replace = false): ChatEntry {
      const now = Date.now();
      const target = existingEntry ?? addOutput('activity', '');
      const startedAt = target.activity?.startedAt ?? now;
      target.text = (replace ? chunk : target.text + chunk).slice(0, maxText);
      target.activity = {
        kind: 'thinking',
        action: 'thinking',
        status: 'active',
        startedAt,
      };
      queuePublish();
      return target;
    }

    function finishEntry(entry?: ChatEntry, status: ChatActivityStatus = 'complete') {
      if (!entry?.activity) return;
      const now = Date.now();
      const startedAt = entry.activity.startedAt ?? now;
      entry.activity.status = status;
      entry.activity.endedAt ??= now;
      entry.activity.durationMs ??= Math.max(0, entry.activity.endedAt - startedAt);
    }

    function recordTool(
      rawTool: unknown,
      id?: unknown,
      input?: Record<string, unknown>,
      rawStatus?: unknown,
      kindHint?: string,
      output?: unknown,
      titleFallback?: unknown,
    ) {
      kiroThought = undefined;
      cursorThought = undefined;
      const existing = typeof id === 'string' ? activityEntries.get(id) : undefined;
      const name = typeof rawTool === 'string' && rawTool.trim()
        ? rawTool.trim()
        : existing?.activity?.action ?? existing?.text.split('\n')[0];
      if (!name) return;
      const now = Date.now();
      const status = toActivityStatus(rawStatus);
      const startedAt = existing?.activity?.startedAt ?? now;
      const entry = existing ?? addOutput('activity', '');
      const hasInput = input && Object.keys(input).length > 0;
      if (!existing || hasInput) {
        const classified = classifyToolActivity(name, input, kindHint, status, startedAt);
        entry.text = (typeof titleFallback === 'string' && titleFallback.trim() && !hasInput ? titleFallback.trim() : classified.text).slice(0, 1000);
        entry.activity = classified.activity;
        if (classified.detail && !entry.detail) entry.detail = classified.detail;
      } else if (entry.activity) {
        entry.activity.status = status;
      }
      if (entry.activity && status !== 'active') {
        entry.activity.endedAt ??= now;
        entry.activity.durationMs ??= Math.max(0, entry.activity.endedAt - startedAt);
      }
      if (output !== undefined) {
        const formatted = formatDetailValue(output);
        if (formatted) {
          const header = entry.activity?.action === 'run' && entry.activity.target && !entry.detail?.includes(formatted)
            ? `$ ${entry.activity.target}`
            : undefined;
          entry.detail = header && !entry.detail?.startsWith(header)
            ? `${header}\n\n${formatted}`.slice(-12_000)
            : entry.detail && entry.activity?.action === 'run' && !entry.detail.endsWith(formatted)
              ? `${entry.detail}\n\n${formatted}`.slice(-12_000)
              : formatted;
        }
        if (entry.activity?.kind === 'search') {
          const parsedSearch = extractSearchResults(output);
          if (parsedSearch.results) {
            entry.activity.results = parsedSearch.results;
            entry.activity.moreCount = parsedSearch.moreCount;
          }
        }
      }
      if (typeof id === 'string') activityEntries.set(id, entry);
      queuePublish();
    }

    function finish() {
      if (active.finished) return;
      active.finished = true;
      clearTimeout(active.escalation);
      clearTimeout(publishing);
      settleActiveActivities(entries);
      for (const [id, request] of interactions) if (request.active === active) retire(id);
      if (active.preparing && active.stopped) {
        if (turn === active) turn = undefined;
        publish(snapshot());
        return;
      }
      if (active.stopped) addOutput('notice', 'Response stopped.');
      else if (active.error) {
        const reason = stripVTControlCharacters(active.error).slice(0, 2000);
        if (response?.text.trim() === reason.trim()) {
          const index = entries.indexOf(response);
          if (index >= 0) entries.splice(index, 1);
          response = undefined;
        }
        if (!response) nativeSession = previousSession;
        const isSilentPrepAuthError = active.preparing && AUTH_NOTICE_RE.test(reason);
        if (!isSilentPrepAuthError) addOutput('notice', reason);
      }
      else if (!response?.text && !localResult) addOutput('notice', 'The agent finished without a text response.');
      if (turn === active) turn = undefined;
      publish(snapshot());
    }

    function rpc(message: object) {
      process.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
    }

    function sendKiroPrompt(useExtension = true) {
      prompting = true;
      const command = /^\/([a-z][a-z0-9-]*)(?:[ \t]+([\s\S]*))?$/i.exec(prompt);
      if (useExtension && command && (kiroExtensionCommands.has(command[1]) || commands.length === 0)) {
        localResult = true;
        rpc({ id: 4, method: '_kiro.dev/commands/execute', params: {
          sessionId: nativeSession, command: { command: command[1], args: command[2] ? { value: command[2].trim() } : {} },
        } });
        return;
      }
      rpc({ id: 3, method: 'session/prompt', params: { sessionId: nativeSession, prompt: [{ type: 'text', text: prompt }] } });
    }

    function addCommands(values: unknown, extended = false) {
      if (!Array.isArray(values)) return;
      const merged = new Map(commands.map((command) => [command.name, command]));
      for (const value of values) {
        if (typeof value?.name !== 'string') continue;
        const name = value.name.replace(/^\//, '');
        if (value.meta?.local || name.startsWith('__') || /^\(removed\)|server-launched sessions only/i.test(value.description ?? '')) {
          unavailableCommands.add(name);
          merged.delete(name);
          continue;
        }
        if (unavailableCommands.has(name)) continue;
        if (extended) kiroExtensionCommands.add(name);
        merged.set(name, { name, description: value.description ?? '', argumentHint: value.argumentHint || value.input?.hint });
      }
      commands = [...merged.values()];
      queuePublish();
    }

    function sendClaude(message: object) {
      process.stdin.write(JSON.stringify(message) + '\n');
    }

    function offer(title: string, options: { id: string; label: string }[], select: (id: string) => void) {
      const entry = addOutput('activity', title);
      entry.permission = { options };
      interactions.set(entry.id, { entry, complete: (option) => { if (typeof option === 'string') select(option); } });
      localResult = true;
    }

    function claudePrompt(initialization: Record<string, any>) {
      models = (initialization.models ?? []).map((item: Record<string, any>) => ({
        id: item.value, label: item.displayName, detail: item.description, efforts: item.supportedEffortLevels ?? [],
      }));
      addCommands([...(initialization.commands ?? []),
        { name: 'help', description: 'List available Claude Code commands' },
        { name: 'permissions', description: 'Choose a session permission mode' },
      ]);
      if (preparing) return process.stdin.end();
      if (prompt.trim() === '/help') {
        addOutput('notice', commands.map(({ name }) => `/${name}`).join('\n'));
        localResult = true;
        return process.stdin.end();
      }
      const match = /^\/(model|permissions)(?:\s+(.+))?$/i.exec(prompt);
      if (match?.[1] === 'model') {
        const options = (initialization.models ?? []).map((item: Record<string, string>) => ({ id: item.value, label: item.displayName }));
        const selected = options.find((option: { id: string }) => option.id === match[2]);
        if (selected) {
          model = selected.id;
          localResult = true;
          addOutput('notice', `Using ${selected.label}.`);
        } else offer('Choose a Claude model', options, (id) => { model = id; });
        return process.stdin.end();
      }
      if (match?.[1] === 'permissions') {
        const modes = [
          { id: 'manual', label: 'Ask before running tools' },
          { id: 'acceptEdits', label: 'Accept file edits' },
          { id: 'plan', label: 'Plan mode' },
          { id: 'dontAsk', label: 'Use already allowed tools' },
        ];
        offer(`Current mode: ${initialization.current_permission_mode ?? 'default'}`, modes, (id) => { permissionMode = id; });
        return process.stdin.end();
      }
      sendClaude({ type: 'user', session_id: nativeSession ?? '', parent_tool_use_id: null,
        message: { role: 'user', content: [{ type: 'text', text: prompt }] } });
    }

    function claudeApproval(event: Record<string, any>) {
      const { request, request_id: requestId } = event;
      const row = addOutput('activity', [request.tool_name, request.decision_reason, request.blocked_path].filter(Boolean).join('\n'));
      const respond = (response: object) => sendClaude({ type: 'control_response',
        response: { subtype: 'success', request_id: requestId, response },
      });
      if (request.tool_name === 'AskUserQuestion' && Array.isArray(request.input?.questions)) {
        const questions = request.input.questions;
        row.questions = questions.map((question: Record<string, any>, index: number) => ({
          id: String(index), label: question.question, allowOther: true,
          options: question.options?.map((option: Record<string, string>) => option.label),
        }));
        interactions.set(row.id, { entry: row, active, complete(value) {
          if (!value || typeof value !== 'object' || Array.isArray(value)) {
            respond({ behavior: 'deny', message: 'The user cancelled the question.' });
            return;
          }
          const answers = Object.fromEntries(questions.flatMap((question: Record<string, any>, index: number) => {
            const answer = (value as Record<string, unknown>)[index];
            return typeof answer === 'string' && answer.trim() ? [[question.question, answer.slice(0, 4000)]] : [];
          }));
          respond({ behavior: 'allow', updatedInput: { ...request.input, answers } });
        } });
      } else {
        row.detail = JSON.stringify(request.input ?? {}, null, 2).slice(0, 12_000);
        row.permission = { options: [{ id: 'allow', label: 'Allow once' }, { id: 'deny', label: 'Deny' }] };
        interactions.set(row.id, { entry: row, active, complete: (value) => respond(value === 'allow'
          ? { behavior: 'allow', updatedInput: request.input }
          : { behavior: 'deny', message: 'The user declined this action.' }) });
      }
      queuePublish();
    }

    // Agent CLIs expose different event formats. Keep raw process output out of the conversation.
    function readKiroModels(result: Record<string, any>) {
      const config = result.configOptions?.find((item: Record<string, any>) => item.id === 'model' && item.type === 'select');
      const options = config?.options ?? result.models?.availableModels;
      if (!Array.isArray(options)) return;
      kiroModelConfig = Boolean(config);
      models = options.flatMap((item: Record<string, any>) => item.options ?? [item]).map((item: Record<string, any>) => ({
        id: item.value ?? item.modelId, label: item.name, detail: item.description, efforts: [],
      })).filter(({ id }) => id);
      if (models.length && !commands.some(({ name }) => name === 'model')) {
        commands = [...commands, { name: 'model', description: 'Choose a Kiro model' }];
      }
      model ??= config?.currentValue ?? result.models?.currentModelId;
      queuePublish();
    }

    function receive(event: Record<string, any>) {
      if (active.stopped) return;
      if (agent.id === 'kiro') {
        if (event.method === '_kiro.dev/commands/available') {
          addCommands(event.params?.commands, true);
        } else if (event.method === 'session/update' || event.method === 'session/notification') {
          const update = event.params?.update;
          if (update?.sessionUpdate === 'available_commands_update') addCommands(update.availableCommands);
          if (update?.sessionUpdate === 'config_option_update') readKiroModels(update);
          if (!prompting) return;
          if (update?.sessionUpdate === 'agent_thought_chunk' && update.content?.type === 'text') {
            kiroThought = appendThinking(update.content.text, kiroThought);
          }
          if (update?.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') {
            finishEntry(kiroThought, 'complete');
            answer(update.content.text, true);
          }
          if (['tool_call', 'tool_call_update'].includes(update?.sessionUpdate)) {
            finishEntry(kiroThought, 'complete');
            const firstPath = Array.isArray(update.locations) ? update.locations[0]?.path : undefined;
            const input = {
              ...(typeof update.rawInput === 'object' && update.rawInput ? update.rawInput : {}),
              ...(firstPath && !update.rawInput?.file_path && !update.rawInput?.path ? { file_path: firstPath } : {}),
            };
            recordTool(
              update.kind || update.title,
              update.toolCallId,
              Object.keys(input).length ? input : undefined,
              update.status,
              typeof update.kind === 'string' ? update.kind : undefined,
              update.rawOutput ?? update.content,
              update.title,
            );
          }
        } else if (event.method === 'session/request_permission' && event.id != null) {
          const options = (event.params?.options ?? []).map(({ optionId, name }: { optionId: string; name: string }) => ({ id: optionId, label: name }));
          const entry = addOutput('activity', event.params?.toolCall?.title ?? 'Permission requested');
          const input = event.params?.toolCall?.rawInput;
          if (input) entry.detail = JSON.stringify(input, null, 2).slice(0, 12_000);
          entry.permission = { options };
          interactions.set(entry.id, { entry, active, complete: (option) => rpc({ id: event.id,
            result: { outcome: option === null ? { outcome: 'cancelled' } : { outcome: 'selected', optionId: option } },
          }) });
          queuePublish();
        } else if (event.method && event.id != null) {
          rpc({ id: event.id, error: { code: -32601, message: 'Client method not supported' } });
        } else if (event.id === 4 && event.error?.code === -32601) {
          localResult = false;
          sendKiroPrompt(false);
        } else if (event.error) {
          active.error = event.error.data?.message ?? event.error.message ?? 'Kiro could not complete the request.';
          process.stdin.end();
        } else if (event.id === 1) {
          rpc({ id: 2, method: nativeSession ? 'session/load' : 'session/new',
            params: { cwd, mcpServers: [], ...(nativeSession ? { sessionId: nativeSession } : {}) } });
        } else if (event.id === 2) {
          readKiroModels(event.result ?? {});
          nativeSession = event.result?.sessionId ?? nativeSession;
          if (nativeSession && preparing) process.stdin.end();
          else if (nativeSession && kiroModelOverride) {
            const params = kiroModelConfig ? { configId: 'model', value: kiroModelOverride } : { modelId: kiroModelOverride };
            rpc({ id: 5, method: kiroModelConfig ? 'session/set_config_option' : 'session/set_model',
              params: { sessionId: nativeSession, ...params } });
          } else if (nativeSession) sendKiroPrompt();
          else {
            active.error = 'Kiro did not return a session ID.';
            process.stdin.end();
          }
        } else if (event.id === 4) {
          const result = event.result ?? {};
          const message = result.message ?? result.text ?? result.content;
          if (typeof message === 'string') answer(message);
          else if (result.data) addOutput('activity', 'Kiro command result').detail = JSON.stringify(result.data, null, 2).slice(0, 12_000);
          else if (!response?.text) addOutput('notice', 'Kiro completed the command.');
          process.stdin.end();
        } else if (event.id === 5) {
          sendKiroPrompt();
        } else if (event.id === 3) {
          process.stdin.end();
        }
        return;
      }

      if (agent.id === 'opencode') {
        nativeSession = event.sessionID ?? nativeSession;
        if (event.type === 'reasoning') {
          const text = event.part?.text ?? event.text;
          if (typeof text === 'string' && text) {
            const thought = appendThinking(text, activityEntries.get(event.part?.id ?? ''), true);
            if (typeof event.part?.id === 'string') activityEntries.set(event.part.id, thought);
          }
        }
        if (event.type === 'text') answer(event.part?.text, true);
        if (event.type === 'tool_use') {
          const state = event.part?.state;
          recordTool(
            event.part?.tool,
            event.part?.id,
            typeof state?.input === 'object' && state.input ? state.input : undefined,
            state?.status,
            undefined,
            state?.output,
          );
          const item = typeof event.part?.id === 'string' ? activityEntries.get(event.part.id) : undefined;
          if (item?.activity && typeof state?.time?.start === 'number') {
            item.activity.startedAt = state.time.start;
            if (typeof state.time?.end === 'number') {
              item.activity.endedAt = state.time.end;
              item.activity.durationMs = Math.max(0, state.time.end - state.time.start);
            }
          }
        }
        if (event.type === 'error') active.error = event.error?.data?.message ?? 'OpenCode could not complete the request.';
        return;
      }

      if (agent.id === 'claude') {
        if (event.type === 'control_response' && event.response?.request_id === 'initialize') {
          if (event.response.subtype === 'success') claudePrompt(event.response.response ?? {});
          else {
            active.error = event.response.error ?? 'Claude Code could not initialize.';
            process.stdin.end();
          }
          return;
        }
        if (event.type === 'control_request') {
          if (event.request?.subtype === 'can_use_tool') claudeApproval(event);
          else sendClaude({ type: 'control_response', response: {
            subtype: 'error', request_id: event.request_id, error: 'Request is not supported by this client.',
          } });
          return;
        }
        if (event.type === 'system' && event.subtype === 'init') model ??= event.model;
        if (event.type === 'result') {
          if (!event.is_error && event.session_id) nativeSession = event.session_id;
          process.stdin.end();
        }
      }

      if (event.type === 'system' && event.subtype === 'init') {
        if (agent.id !== 'claude') nativeSession = event.session_id;
        if (Array.isArray(event.slash_commands)) addCommands(event.slash_commands.map((name: string) => ({
          name, description: commands.find((command) => command.name === name)?.description ?? '',
        })));
      }
      if (event.type === 'stream_event' && event.event) {
        const streamEvt = event.event;
        const idx = typeof streamEvt.index === 'number' ? streamEvt.index : 0;
        if (streamEvt.type === 'content_block_start') {
          const block = streamEvt.content_block;
          if (block?.type === 'thinking') {
            partialClaude = true;
            claudeThinking = appendThinking(typeof block.thinking === 'string' ? block.thinking : '');
            claudeBlocks.set(idx, { type: 'thinking', entry: claudeThinking });
          } else if (block?.type === 'tool_use' && block.name) {
            recordTool(block.name, block.id, typeof block.input === 'object' ? block.input : undefined, 'active');
            claudeBlocks.set(idx, {
              type: 'tool_use',
              entry: typeof block.id === 'string' ? activityEntries.get(block.id) : undefined,
              partialJson: '',
              toolId: block.id,
              toolName: block.name,
            });
          }
        } else if (streamEvt.type === 'content_block_delta') {
          const delta = streamEvt.delta;
          if (delta?.type === 'thinking_delta' && typeof delta.thinking === 'string') {
            partialClaude = true;
            const tracked = claudeBlocks.get(idx);
            const target = appendThinking(delta.thinking, tracked?.entry ?? claudeThinking);
            claudeThinking = target;
            if (tracked) tracked.entry = target;
            else claudeBlocks.set(idx, { type: 'thinking', entry: target });
          } else if (delta?.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
            const tracked = claudeBlocks.get(idx);
            if (tracked) tracked.partialJson = (tracked.partialJson ?? '') + delta.partial_json;
          } else if (delta?.type === 'text_delta') {
            partialClaude = true;
            finishEntry(claudeThinking, 'complete');
            claudeThinking = undefined;
            answer(delta.text, true);
          }
        } else if (streamEvt.type === 'content_block_stop') {
          const tracked = claudeBlocks.get(idx);
          if (tracked?.type === 'thinking') {
            finishEntry(tracked.entry, 'complete');
          } else if (tracked?.type === 'tool_use' && tracked.partialJson) {
            try {
              const parsed = JSON.parse(tracked.partialJson);
              if (parsed && typeof parsed === 'object') {
                recordTool(tracked.toolName, tracked.toolId, parsed as Record<string, unknown>, 'active');
              }
            } catch { /* partial or non-object JSON will arrive on assistant message */ }
          }
          claudeBlocks.delete(idx);
        }
      }
      if (event.type === 'thinking') {
        const chunk = typeof event.text === 'string' ? event.text : typeof event.thinking === 'string' ? event.thinking : '';
        if (chunk) {
          cursorThought = appendThinking(chunk, cursorThought);
          if (event.subtype === 'completed') {
            finishEntry(cursorThought, 'complete');
            cursorThought = undefined;
          }
        }
      }
      if (event.type === 'assistant') {
        for (const block of event.message?.content ?? []) {
          if (block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking.trim()) {
            const target = claudeThinking ?? addOutput('activity', '');
            target.text = block.thinking.slice(0, maxText);
            const now = Date.now();
            const startedAt = target.activity?.startedAt ?? now;
            target.activity = {
              kind: 'thinking',
              action: 'thinking',
              status: 'complete',
              startedAt,
              endedAt: target.activity?.endedAt ?? now,
              durationMs: Math.max(0, (target.activity?.endedAt ?? now) - startedAt),
            };
            claudeThinking = undefined;
            queuePublish();
          }
          if (block.type === 'text' && !partialClaude) answer(block.text, true);
          if (block.type === 'tool_use') {
            recordTool(block.name, block.id, typeof block.input === 'object' ? block.input : undefined, 'active');
          }
        }
      }
      if (event.type === 'user') {
        for (const block of event.message?.content ?? []) {
          if (block.type === 'tool_result' && block.tool_use_id) {
            recordTool(undefined, block.tool_use_id, undefined, block.is_error ? 'failed' : 'complete', undefined, block.content);
          }
        }
      }
      if (event.type === 'tool_call') {
        const tool = Object.keys(event.tool_call ?? {})[0];
        if (tool) {
          const payload = event.tool_call[tool];
          const input = payload?.args ?? payload?.input ?? (typeof payload === 'object' && payload ? payload : undefined);
          const output = payload?.result ?? payload?.output;
          recordTool(tool.replace(/ToolCall$/, ''), event.call_id, input, event.subtype ?? payload?.status, undefined, output);
        }
      }
      if (event.type === 'result') {
        settleActiveActivities(entries);
        if (event.is_error || event.subtype?.startsWith('error')) {
          active.error = event.errors?.join('\n') || event.result || `${agent.label} could not complete the request.`;
        } else {
          if (!response?.text) answer(event.result);
          if (event.permission_denials?.length) addOutput('notice', 'The agent could not run one or more tools under its current permissions.');
        }
      }
    }

    function readLine(line: string) {
      let event: Record<string, any>;
      try { event = JSON.parse(line); } catch { return; }
      if (event && typeof event === 'object') receive(event);
    }

    process.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = (lines.pop() ?? '').slice(-2_000_000);
      lines.forEach(readLine);
    });
    process.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      active.stderr = (active.stderr + chunk).slice(-2000);
    });
    process.stdin.on('error', () => { /* The process may exit before reading the prompt. */ });
    process.on('error', (error) => { active.error = error.message; });
    process.on('close', (code) => {
      if (buffer) readLine(buffer);
      if (code !== 0) active.error ||= active.stderr.trim() || `${agent.label} exited with code ${code ?? 'unknown'}.`;
      finish();
    });
    if (agent.id === 'kiro') rpc({ id: 1, method: 'initialize', params: {
      protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'swe-workspace', version: '0.1.0' },
    } });
    else if (agent.id === 'claude') sendClaude({ type: 'control_request', request_id: 'initialize', request: { subtype: 'initialize' } });
    else process.stdin.end();
  }

  function interrupt() {
    if (!turn || turn.stopped) return;
    const active = turn;
    active.stopped = true;
    active.process.kill('SIGTERM');
    active.escalation = setTimeout(() => active.process.kill('SIGKILL'), 3000);
    active.escalation.unref();
  }

  function dispose() {
    if (turn) {
      const active = turn;
      if (!active.stopped) {
        active.stopped = true;
        active.process.kill('SIGTERM');
        active.escalation = setTimeout(() => active.process.kill('SIGKILL'), 3000);
        active.escalation.unref();
      }
      turn = undefined;
    }
    for (const id of interactions.keys()) retire(id);
    publish(snapshot());
  }

  function prepare() {
    if (agent.id === 'claude' || agent.id === 'kiro') send('', true);
  }

  function resume(nextPath?: string) {
    if (nextPath) executable = nextPath;
    for (let index = entries.length - 1; index >= 0; index--) {
      if (entries[index].role === 'notice' && AUTH_NOTICE_RE.test(entries[index].text)) {
        entries.splice(index, 1);
      }
    }
    if (!models.length || !commands.length) prepare();
    publish(snapshot());
  }

  function exportState(): SavedAgentChat {
    return {
      entries: entries.map(({ permission, questions, ...rest }) => rest),
      nativeSession,
      model,
      effort,
      permissionMode,
      commands,
    };
  }

  async function getModels(): Promise<ChatModelCatalog> {
    if (!models.length && ['cursor', 'opencode'].includes(agent.id)) {
      const { stdout } = await runCommand(executable, ['models'], { cwd, env, timeout: 15_000, maxBuffer: 400_000 });
      models = stripVTControlCharacters(stdout).split('\n').flatMap((line) => {
        const pattern = agent.id === 'opencode' ? /^([\w.-]+\/[\w./:-]+)\s*$/ : /^\s*([\w./:-]+)\s+-\s+(\S.*)$/;
        const match = line.match(pattern);
        return match ? [{ id: match[1], label: match[2] ?? match[1], efforts: [] }] : [];
      });
    }
    const selected = models.find((candidate) => candidate.id === model) ?? models[0];
    return { models, selection: selected && { model: selected.id, effort: effort ?? selected.defaultEffort } };
  }

  function setModel(selection: ChatModelSelection) {
    if (turn) throw new Error('Wait for the current response to finish.');
    const chosen = models.find((item) => item.id === selection.model);
    if (!chosen || (selection.effort && !chosen.efforts.includes(selection.effort)) || selection.mode) {
      throw new Error('Choose a model and effort supported by this CLI.');
    }
    model = chosen.id;
    effort = selection.effort ?? chosen.defaultEffort;
    if (agent.id === 'kiro') kiroModelOverride = chosen.id;
    publish(snapshot());
  }

  return { snapshot, send, decide, interrupt, dispose, prepare, resume, getModels, setModel, exportState };
}
