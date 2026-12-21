import type { ChatActivityMeta, ChatActivitySearchResult, ChatActivityStatus, ChatEntry } from '../src/chat-protocol.ts';

/** Strip redundant shell wrappers like `/bin/zsh -lc '...'` for cleaner activity titles. */
export function cleanShellCommand(raw: string): string {
  let cmd = raw.trim();
  const wrapper = /^(?:\/(?:usr\/)?bin\/)?(?:zsh|bash|sh)\s+(?:-l?c|-c)\s+([\s\S]+)$/i.exec(cmd);
  if (!wrapper) return cmd;
  cmd = wrapper[1].trim();
  if (cmd.startsWith("'") && cmd.endsWith("'") && cmd.length >= 2) {
    cmd = cmd.slice(1, -1).replace(/'\\''/g, "'");
  } else if (cmd.startsWith('"') && cmd.endsWith('"') && cmd.length >= 2) {
    cmd = cmd
      .slice(1, -1)
      .replace(/'"'"'/g, "'")
      .replace(/\\(["\\$`])/g, '$1');
  }
  return cmd.trim() || raw.trim();
}

/** Count added and removed lines inside a unified diff string. */
export function diffLineStats(diff: string): { additions: number; deletions: number } | undefined {
  if (!diff) return undefined;
  let additions = 0;
  let deletions = 0;
  let sawHunk = false;
  for (const line of diff.split('\n')) {
    if (line.startsWith('@@')) {
      sawHunk = true;
      continue;
    }
    if (line.startsWith('+++') || line.startsWith('---')) continue;
    if (line.startsWith('+')) additions += 1;
    else if (line.startsWith('-')) deletions += 1;
  }
  if (!sawHunk && additions === 0 && deletions === 0) return undefined;
  return { additions, deletions };
}

/** Count changed lines between raw before/after text snippets (e.g. Edit/Write payloads). */
export function textChangeStats(before?: string, after?: string): { additions?: number; deletions?: number } {
  const deletions = typeof before === 'string' && before.length > 0 ? before.split('\n').length : undefined;
  const additions = typeof after === 'string' && after.length > 0 ? after.split('\n').length : undefined;
  return { additions, deletions };
}

export function formatDomain(rawUrl?: string): string | undefined {
  if (!rawUrl) return undefined;
  try {
    return new URL(rawUrl).hostname.replace(/^www\./, '');
  } catch {
    return undefined;
  }
}

/** Extract normalized search results from heterogeneous CLI web search outputs. */
export function extractSearchResults(rawResults: unknown, limit = 5): { results?: ChatActivitySearchResult[]; moreCount?: number } {
  if (!Array.isArray(rawResults) || rawResults.length === 0) return {};
  const parsed: ChatActivitySearchResult[] = [];
  for (let i = 0; i < rawResults.length; i += 1) {
    const item = rawResults[i];
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const url = typeof rec.url === 'string' ? rec.url : typeof rec.link === 'string' ? rec.link : undefined;
    const title = typeof rec.title === 'string' && rec.title.trim()
      ? rec.title.trim()
      : typeof rec.name === 'string' && rec.name.trim()
        ? rec.name.trim()
        : formatDomain(url) ?? url;
    if (!title) continue;
    const domain = typeof rec.domain === 'string' && rec.domain.trim()
      ? rec.domain.trim()
      : formatDomain(url);
    parsed.push({ id: `${i}-${title.slice(0, 24)}`, title, domain, url });
  }
  if (!parsed.length) return {};
  const results = parsed.slice(0, limit);
  const moreCount = parsed.length > limit ? parsed.length - limit : undefined;
  return { results, moreCount };
}

/** Format an opaque JSON payload concisely for expandable activity inspection. */
export function formatDetailValue(value: unknown, maxLength = 12_000): string | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed ? trimmed.slice(0, maxLength) : undefined;
  }
  if (Array.isArray(value)) {
    const textParts = value
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object' && 'text' in item && typeof (item as { text?: unknown }).text === 'string') {
          return (item as { text: string }).text;
        }
        return JSON.stringify(item, null, 2);
      })
      .filter(Boolean);
    const joined = textParts.join('\n').trim();
    return joined ? joined.slice(0, maxLength) : undefined;
  }
  try {
    const serialized = JSON.stringify(value, null, 2);
    return serialized && serialized !== '{}' ? serialized.slice(0, maxLength) : undefined;
  } catch {
    return undefined;
  }
}

/** Summarize an edited/written target path and line stats from a generic tool input object. */
function targetFromInput(input?: Record<string, unknown>): string | undefined {
  if (!input) return undefined;
  for (const key of ['file_path', 'path', 'target_file', 'filename', 'command', 'cmd', 'query', 'pattern', 'url', 'description']) {
    const val = input[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return undefined;
}

/** Classify a CLI tool call (Claude/Cursor/OpenCode/Kiro) into structured ChatActivityMeta. */
export function classifyToolActivity(
  rawTool: string,
  input?: Record<string, unknown>,
  rawKind?: string,
  status: ChatActivityStatus = 'active',
  startedAt?: number,
): { text: string; activity: ChatActivityMeta; detail?: string } {
  const lower = rawTool.toLowerCase();
  const kindHint = rawKind?.toLowerCase();
  const target = targetFromInput(input);
  const now = startedAt ?? Date.now();

  if (lower.startsWith('mcp__')) {
    const parts = rawTool.slice(5).split('__');
    const server = parts[0] ?? 'mcp';
    const toolName = parts.slice(1).join(' · ') || rawTool;
    const label = `${server} · ${toolName}`;
    return {
      text: label,
      activity: { kind: 'trace', action: 'run', target: label, status, startedAt: now },
      detail: formatDetailValue(input),
    };
  }

  if (
    kindHint === 'read' ||
    ['read', 'view', 'readfile', 'read_file', 'cat', 'notebookread'].includes(lower) ||
    lower.includes('readtool')
  ) {
    return {
      text: target ? `Read ${target}` : rawTool,
      activity: { kind: 'tool', action: 'read', target: target ?? rawTool, status, startedAt: now },
      detail: formatDetailValue(input),
    };
  }

  if (
    kindHint === 'edit' ||
    ['edit', 'multiedit', 'replace', 'patch', 'apply_patch', 'str_replace'].includes(lower) ||
    lower.includes('edittool')
  ) {
    const edits = Array.isArray(input?.edits) ? (input.edits as Array<Record<string, unknown>>) : undefined;
    let additions: number | undefined;
    let deletions: number | undefined;
    if (edits?.length) {
      let add = 0;
      let del = 0;
      for (const item of edits) {
        const stats = textChangeStats(item.old_string as string | undefined, item.new_string as string | undefined);
        add += stats.additions ?? 0;
        del += stats.deletions ?? 0;
      }
      additions = add;
      deletions = del;
    } else if (typeof input?.old_string === 'string' || typeof input?.new_string === 'string') {
      const stats = textChangeStats(input.old_string as string | undefined, input.new_string as string | undefined);
      additions = stats.additions;
      deletions = stats.deletions;
    } else if (typeof input?.diff === 'string') {
      const stats = diffLineStats(input.diff);
      additions = stats?.additions;
      deletions = stats?.deletions;
    }
    const detail = typeof input?.diff === 'string'
      ? input.diff.slice(0, 12_000)
      : formatDetailValue(input);
    return {
      text: target ? `Edit ${target}` : rawTool,
      activity: { kind: 'tool', action: 'edit', target: target ?? rawTool, additions, deletions, status, startedAt: now },
      detail,
    };
  }

  if (
    ['write', 'writefile', 'write_file', 'create_file', 'create'].includes(lower) ||
    lower.includes('writetool')
  ) {
    const stats = textChangeStats(undefined, typeof input?.content === 'string' ? input.content : undefined);
    return {
      text: target ? `Write ${target}` : rawTool,
      activity: { kind: 'tool', action: 'write', target: target ?? rawTool, additions: stats.additions, status, startedAt: now },
      detail: typeof input?.content === 'string' ? input.content.slice(0, 12_000) : formatDetailValue(input),
    };
  }

  if (
    kindHint === 'execute' ||
    ['bash', 'shell', 'exec', 'run', 'terminal', 'run_command'].includes(lower) ||
    lower.includes('shelltool') ||
    lower.includes('bashtool')
  ) {
    const rawCmd = typeof input?.command === 'string' ? input.command : target ?? rawTool;
    const cmd = cleanShellCommand(rawCmd);
    return {
      text: cmd,
      activity: { kind: 'tool', action: 'run', target: cmd, status, startedAt: now },
      detail: rawCmd ? `$ ${rawCmd}` : undefined,
    };
  }

  if (['websearch', 'web_search', 'search_web'].includes(lower) || lower.includes('websearch')) {
    const query = typeof input?.query === 'string' ? input.query : target ?? rawTool;
    return {
      text: `Search ${query}`,
      activity: { kind: 'search', query, target: query, status, startedAt: now },
      detail: formatDetailValue(input),
    };
  }

  if (
    kindHint === 'search' ||
    ['grep', 'glob', 'find', 'ripgrep', 'search', 'list', 'ls', 'webfetch', 'web_fetch', 'fetch'].includes(lower) ||
    lower.includes('greptool') ||
    lower.includes('globtool')
  ) {
    const query = typeof input?.pattern === 'string'
      ? input.pattern
      : typeof input?.query === 'string'
        ? input.query
        : target ?? rawTool;
    const isWeb = lower.includes('fetch');
    return {
      text: `${rawTool} ${query}`,
      activity: { kind: 'tool', action: isWeb ? 'fetch' : 'search', target: query, status, startedAt: now },
      detail: formatDetailValue(input),
    };
  }

  if (['task', 'agent', 'todowrite', 'todo_write'].includes(lower) || kindHint === 'think') {
    return {
      text: target ?? rawTool,
      activity: { kind: 'step', target: target ?? rawTool, meta: target ? rawTool : undefined, status, startedAt: now },
      detail: formatDetailValue(input),
    };
  }

  return {
    text: target ? `${rawTool} · ${target}` : rawTool,
    activity: { kind: 'trace', action: 'run', target: target ?? rawTool, meta: target ? rawTool : undefined, status, startedAt: now },
    detail: formatDetailValue(input),
  };
}

/** Finalize any in-progress activity items when a turn or reply finishes. */
export function settleActiveActivities(entries: ChatEntry[], now = Date.now()) {
  for (const item of entries) {
    if (item.role !== 'activity' || !item.activity || item.activity.status !== 'active') continue;
    const startedAt = item.activity.startedAt ?? now;
    item.activity.status = 'complete';
    item.activity.endedAt ??= now;
    item.activity.durationMs ??= Math.max(0, item.activity.endedAt - startedAt);
  }
}
