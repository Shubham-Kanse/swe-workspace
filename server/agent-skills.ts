import { readRepositoryText, resolveRepositoryPath } from './repository-paths.ts';
import { isWorkspaceRequest } from './local-http.ts';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cp, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import type { Plugin, PreviewServer, ViteDevServer } from 'vite';

const run = promisify(execFile);

export type SkillTarget = 'agents' | 'claude' | 'codex' | 'kiro';

interface SkillLocation {
  target: SkillTarget;
  label: string;
  dir: string;
  scope: 'global' | 'project';
}

export interface InstalledSkill {
  id: string;
  name: string;
  description: string;
  content: string;
  path: string;
  dirName: string;
  target: SkillTarget;
  targetLabel: string;
  scope: 'global' | 'project';
  enabled: boolean;
}

interface DiscoveredGithubSkill {
  name: string;
  description: string;
  relPath: string;
  content: string;
}

interface CachedClone {
  dir: string;
  repo: string;
  ref?: string;
  skills: Map<string, { absDir: string; info: DiscoveredGithubSkill }>;
  expiresAt: number;
}

const targetLabels: Record<SkillTarget, string> = {
  agents: 'Shared',
  claude: 'Claude Code',
  codex: 'Codex',
  kiro: 'Kiro',
};

const targetSubdirs: Record<SkillTarget, string> = {
  agents: join('.agents', 'skills'),
  claude: join('.claude', 'skills'),
  codex: join('.codex', 'skills'),
  kiro: join('.kiro', 'skills'),
};

function sendJson(response: ServerResponse, data: unknown, status = 200) {
  response.statusCode = status;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.end(JSON.stringify(data));
}

async function readJson(request: IncomingMessage) {
  let body = '';
  request.setEncoding('utf8');
  for await (const chunk of request) {
    body += chunk;
    if (body.length > 500_000) throw new Error('Request payload is too large.');
  }
  return JSON.parse(body || '{}');
}

function within(root: string, candidate: string) {
  const diff = relative(root, candidate);
  return !isAbsolute(diff) && diff !== '..' && !diff.startsWith(`..${sep}`);
}

function parseFrontmatter(markdown: string): { name?: string; description?: string } {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return {};
  const lines = match[1].split(/\r?\n/);
  const fields: Record<string, string> = {};
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const keyMatch = line.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
    if (!keyMatch) continue;
    const key = keyMatch[1].toLowerCase();
    let value = keyMatch[2].trim();
    if (value === '|' || value === '>' || value === '|-' || value === '>-') {
      const block: string[] = [];
      while (i + 1 < lines.length && (/^\s+/.test(lines[i + 1]) || !lines[i + 1].trim())) {
        i++;
        block.push(lines[i].trim());
      }
      value = block.join(' ').trim();
    } else if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    fields[key] = value;
  }
  return {
    name: fields.name || undefined,
    description: fields.description || undefined,
  };
}

function sanitizeSkillSlug(name: string) {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!slug || slug === '.' || slug === '..') throw new Error('Enter a valid skill name.');
  return slug;
}

function formatSkillMarkdown(name: string, content: string) {
  const trimmed = content.trim();
  if (/^---\r?\n[\s\S]*?\r?\n---/.test(trimmed)) return `${trimmed}\n`;
  const slug = sanitizeSkillSlug(name);
  const firstLine = trimmed.split(/\r?\n/).find((line) => line.trim() && !line.trim().startsWith('#'))?.trim();
  const description = (firstLine ?? `Skill instructions for ${name.trim()}`).replace(/"/g, '\\"').slice(0, 220);
  const body = trimmed || `# ${name.trim()}\n`;
  return `---\nname: ${slug}\ndescription: "${description}"\n---\n\n${body}\n`;
}

function skillLocations(projectCwd?: string): SkillLocation[] {
  const home = homedir();
  const locations: SkillLocation[] = [
    { target: 'agents', label: targetLabels.agents, dir: join(home, targetSubdirs.agents), scope: 'global' },
    { target: 'claude', label: targetLabels.claude, dir: join(home, targetSubdirs.claude), scope: 'global' },
    { target: 'codex', label: targetLabels.codex, dir: join(home, targetSubdirs.codex), scope: 'global' },
    { target: 'kiro', label: targetLabels.kiro, dir: join(home, targetSubdirs.kiro), scope: 'global' },
  ];
  if (projectCwd && isAbsolute(projectCwd)) {
    for (const target of ['agents', 'claude', 'codex', 'kiro'] as const) {
      locations.push({
        target,
        label: targetLabels[target],
        dir: join(projectCwd, targetSubdirs[target]),
        scope: 'project',
      });
    }
  }
  return locations;
}

async function listInstalledSkills(projectCwd?: string): Promise<InstalledSkill[]> {
  const seen = new Set<string>();
  const results: InstalledSkill[] = [];
  for (const loc of skillLocations(projectCwd)) {
    let entries;
    try {
      entries = await readdir(loc.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const skillDir = join(loc.dir, entry.name);
      for (const candidate of [
        { file: join(skillDir, 'SKILL.md'), enabled: true },
        { file: join(skillDir, 'SKILL.md.disabled'), enabled: false },
      ]) {
        try {
          const real = await realpath(candidate.file);
          if (loc.scope === 'project' && projectCwd && !within(projectCwd, real)) continue;
          if (seen.has(real)) break;
          const stats = await stat(real);
          if (!stats.isFile() || stats.size > 500_000) continue;
          const content = await readFile(real, 'utf8');
          const meta = parseFrontmatter(content);
          seen.add(real);
          results.push({
            id: `${loc.scope}:${loc.target}:${entry.name}`,
            name: meta.name || entry.name,
            description: meta.description || '',
            content,
            path: real,
            dirName: entry.name,
            target: loc.target,
            targetLabel: loc.label,
            scope: loc.scope,
            enabled: candidate.enabled,
          });
          break;
        } catch {
          /* Try disabled filename or skip. */
        }
      }
    }
  }
  return results.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

function parseGithubSource(input: string): { owner: string; repo: string; ref?: string; subpath?: string } {
  const raw = input.trim().replace(/\/+$/, '');
  if (!raw) throw new Error('Enter a GitHub repository (owner/repo or URL).');

  let pathPart = raw;
  if (/^https?:\/\//i.test(raw)) {
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      throw new Error('Enter a valid GitHub URL.');
    }
    if (!/^(?:www\.)?github\.com$/i.test(parsed.hostname)) {
      throw new Error('Only GitHub repositories are supported.');
    }
    pathPart = parsed.pathname.replace(/^\/+|\/+$/g, '');
  }

  pathPart = pathPart.replace(/\.git$/i, '');
  const parts = pathPart.split('/').filter(Boolean);
  if (parts.length < 2) throw new Error('Use owner/repo or a full GitHub repository URL.');

  const [owner, repo, kind, ref, ...rest] = parts;
  const validSegment = /^[a-zA-Z0-9._-]+$/;
  if (!validSegment.test(owner) || !validSegment.test(repo) || owner === '.' || repo === '.') {
    throw new Error('Invalid GitHub repository owner or name.');
  }
  if (!kind) return { owner, repo };

  if (kind === 'tree' || kind === 'blob') {
    if (!ref || ref.startsWith('-') || /\s/.test(ref) || ref.includes('..')) {
      throw new Error('Invalid GitHub branch or tag reference.');
    }
    const cleanRest = rest.filter((segment) => segment && segment !== '.');
    if (cleanRest.some((segment) => segment === '..')) {
      throw new Error('Invalid repository subpath.');
    }
    if (kind === 'blob' && cleanRest.at(-1)?.toLowerCase() === 'skill.md') {
      cleanRest.pop();
    }
    return { owner, repo, ref, subpath: cleanRest.length ? cleanRest.join('/') : undefined };
  }

  throw new Error('Use a GitHub repository URL (optionally with /tree/<branch>/<path>).');
}

async function discoverSkillDirs(rootDir: string, startDir: string, fallbackName: string) {
  const discovered = new Map<string, { absDir: string; info: DiscoveredGithubSkill }>();

  async function tryDir(dir: string) {
    const resolved = await realpath(dir).catch(() => null);
    if (!resolved || (!within(rootDir, resolved) && resolved !== rootDir)) return;
    if (discovered.has(resolved)) return;
    const skillFile = join(resolved, 'SKILL.md');
    try {
      const info = await lstat(skillFile);
      if (!info.isFile() || info.size > 500_000) return;
      const content = await readRepositoryText(rootDir, relative(rootDir, skillFile), 500_000);
      if (!content) return;
      const meta = parseFrontmatter(content);
      const rel = relative(rootDir, resolved);
      const relPath = rel || '.';
      const defaultName = rel ? basename(resolved) : fallbackName;
      discovered.set(resolved, {
        absDir: resolved,
        info: {
          name: meta.name || defaultName,
          description: meta.description || '',
          relPath,
          content,
        },
      });
    } catch { /* Not a skill directory. */ }
  }

  async function scanChildren(parent: string) {
    try {
      const entries = await readdir(parent, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
        await tryDir(join(parent, entry.name));
      }
    } catch { /* Optional directory. */ }
  }

  async function walk(dir: string, depth: number) {
    if (depth > 4) return;
    await tryDir(dir);
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === '.git' || entry.name === 'node_modules') continue;
      await walk(join(dir, entry.name), depth + 1);
    }
  }

  await tryDir(startDir);
  if (startDir === rootDir) {
    for (const folder of [
      'skills',
      join('.agents', 'skills'),
      join('.claude', 'skills'),
      join('.codex', 'skills'),
      join('.kiro', 'skills'),
      join('.github', 'skills'),
    ]) {
      await scanChildren(join(rootDir, folder));
    }
  } else {
    await scanChildren(startDir);
  }
  if (!discovered.size) await walk(startDir, 0);

  return discovered;
}

export function agentSkills(): Plugin {
  const cloneCache = new Map<string, CachedClone>();

  async function pruneCache() {
    const now = Date.now();
    for (const [id, entry] of cloneCache) {
      if (entry.expiresAt <= now) {
        cloneCache.delete(id);
        await rm(entry.dir, { recursive: true, force: true }).catch(() => {});
      }
    }
  }

  async function resolveEditableRoots(projectCwd?: string) {
    const roots = await Promise.all(skillLocations(projectCwd).map(async (loc) => {
      if (loc.scope === 'project' && projectCwd) {
        return resolveRepositoryPath(projectCwd, relative(projectCwd, loc.dir), true).then((value) => value.abs).catch(() => null);
      }
      return realpath(loc.dir).catch(() => resolve(loc.dir));
    }));
    return roots.filter((root): root is string => root !== null);
  }

  async function skillTargetDirectory(target: SkillTarget, projectCwd?: string) {
    const root = projectCwd
      ? (await resolveRepositoryPath(projectCwd, targetSubdirs[target], true)).abs
      : join(homedir(), targetSubdirs[target]);
    await mkdir(root, { recursive: true });
    return realpath(root);
  }

  async function assertEditableSkillPath(targetPath: string, projectCwd?: string) {
    const fileName = basename(targetPath);
    if (!targetPath || !isAbsolute(targetPath) || (fileName !== 'SKILL.md' && fileName !== 'SKILL.md.disabled')) {
      throw new Error('Invalid skill file path.');
    }
    const resolved = await realpath(targetPath);
    const roots = await resolveEditableRoots(projectCwd);
    if (!roots.some((root) => within(root, resolved) && dirname(resolved) !== root) || basename(resolved) !== fileName) {
      throw new Error('This skill path is outside managed skill directories.');
    }
    return resolved;
  }

  function configure(server: ViteDevServer | PreviewServer) {
    server.middlewares.use(async (request, response, next) => {
      const url = new URL(request.url ?? '/', 'http://localhost');
      if (url.pathname !== '/api/agent-skills' && !url.pathname.startsWith('/api/agent-skills/')) return next();
      if (!isWorkspaceRequest(request, 'agent-skills')) {
        return sendJson(response, { error: 'Agent skills are available from the local workspace.' }, 403);
      }

      try {
        await pruneCache();
        const cwdParam = url.searchParams.get('cwd') || undefined;
        const validCwd = cwdParam && isAbsolute(cwdParam) ? await realpath(cwdParam).catch(() => undefined) : undefined;

        if (url.pathname === '/api/agent-skills' && request.method === 'GET') {
          const skills = await listInstalledSkills(validCwd);
          return sendJson(response, { skills });
        }

        if (url.pathname === '/api/agent-skills' && request.method === 'POST') {
          const body = await readJson(request);
          const name = typeof body.name === 'string' ? body.name.trim() : '';
          const content = typeof body.content === 'string' ? body.content : '';
          const target: SkillTarget = ['agents', 'claude', 'codex', 'kiro'].includes(body.target) ? body.target : 'agents';
          if (!name) throw new Error('Enter a skill name.');
          const slug = sanitizeSkillSlug(name);
          const baseDir = await skillTargetDirectory(target, body.scope === 'project' ? validCwd : undefined);
          const skillDir = (await resolveRepositoryPath(baseDir, slug, true)).abs;
          await mkdir(skillDir, { recursive: true });
          const skillFile = join(skillDir, 'SKILL.md');
          await writeFile(skillFile, formatSkillMarkdown(name, content), { encoding: 'utf8', flag: 'wx' });
          const skills = await listInstalledSkills(validCwd);
          return sendJson(response, { ok: true, path: skillFile, skills }, 201);
        }

        if (url.pathname === '/api/agent-skills/save' && request.method === 'POST') {
          const body = await readJson(request);
          const skillFile = await assertEditableSkillPath(String(body.path ?? ''), validCwd);
          const content = typeof body.content === 'string' ? body.content : '';
          if (content.length > 500_000) throw new Error('Skill content is too large.');
          await writeFile(skillFile, content, 'utf8');
          const skills = await listInstalledSkills(validCwd);
          return sendJson(response, { ok: true, skills });
        }

        if (url.pathname === '/api/agent-skills/toggle' && request.method === 'POST') {
          const body = await readJson(request);
          const skillFile = await assertEditableSkillPath(String(body.path ?? ''), validCwd);
          const enabled = Boolean(body.enabled);
          const nextFile = join(dirname(skillFile), enabled ? 'SKILL.md' : 'SKILL.md.disabled');
          if (nextFile !== skillFile) await rename(skillFile, nextFile);
          const skills = await listInstalledSkills(validCwd);
          return sendJson(response, { ok: true, path: nextFile, skills });
        }

        if (url.pathname === '/api/agent-skills' && request.method === 'DELETE') {
          const body = await readJson(request);
          const skillFile = await assertEditableSkillPath(String(body.path ?? ''), validCwd);
          await rm(dirname(skillFile), { recursive: true, force: true });
          const skills = await listInstalledSkills(validCwd);
          return sendJson(response, { ok: true, skills });
        }

        if (url.pathname === '/api/agent-skills/github/inspect' && request.method === 'POST') {
          const body = await readJson(request);
          const { owner, repo, ref, subpath } = parseGithubSource(String(body.source ?? ''));
          const cloneUrl = `https://github.com/${owner}/${repo}.git`;
          const tmpDir = await mkdtemp(join(tmpdir(), 'swe-skill-import-'));
          try {
            await run('git', ['clone', '--depth', '1', ...(ref ? ['--branch', ref] : []), '--', cloneUrl, tmpDir], {
              timeout: 30_000,
              maxBuffer: 2_000_000,
              env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
            });
            const rootReal = await realpath(tmpDir);
            let startDir = rootReal;
            if (subpath) {
              const candidate = await realpath(resolve(rootReal, subpath)).catch(() => null);
              if (!candidate || (!within(rootReal, candidate) && candidate !== rootReal)) {
                throw new Error(`Path “${subpath}” was not found in ${owner}/${repo}.`);
              }
              const candidateStat = await stat(candidate);
              startDir = candidateStat.isFile() ? dirname(candidate) : candidate;
            }
            const discovered = await discoverSkillDirs(rootReal, startDir, repo);
            if (!discovered.size) {
              throw new Error(`No SKILL.md files found in ${owner}/${repo}${subpath ? `/${subpath}` : ''}.`);
            }
            const importId = randomUUID();
            const byRelPath = new Map<string, { absDir: string; info: DiscoveredGithubSkill }>();
            for (const item of discovered.values()) byRelPath.set(item.info.relPath, item);
            cloneCache.set(importId, {
              dir: tmpDir,
              repo: `${owner}/${repo}`,
              ref,
              skills: byRelPath,
              expiresAt: Date.now() + 10 * 60_000,
            });
            return sendJson(response, {
              importId,
              repo: `${owner}/${repo}`,
              ref,
              skills: [...byRelPath.values()].map((item) => item.info),
            });
          } catch (error) {
            await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
            throw error;
          }
        }

        if (url.pathname === '/api/agent-skills/github/import' && request.method === 'POST') {
          const body = await readJson(request);
          const importId = typeof body.importId === 'string' ? body.importId : '';
          const cached = cloneCache.get(importId);
          if (!cached) throw new Error('The GitHub preview expired. Fetch the repository again.');
          const selectedPaths: string[] = Array.isArray(body.paths) ? body.paths.filter((p: unknown) => typeof p === 'string') : [];
          if (!selectedPaths.length) throw new Error('Select at least one skill to import.');
          const rawTargets: unknown[] = Array.isArray(body.targets) ? body.targets : ['agents'];
          const targets = rawTargets.filter((t): t is SkillTarget => ['agents', 'claude', 'codex', 'kiro'].includes(String(t)));
          if (!targets.length) throw new Error('Select at least one target folder.');
          const scope = body.scope === 'project' && validCwd ? 'project' : 'global';

          const installed: string[] = [];
          for (const relPath of selectedPaths) {
            const match = cached.skills.get(relPath);
            if (!match) continue;
            const slug = sanitizeSkillSlug(match.info.name);
            for (const target of targets) {
              const rootDir = await skillTargetDirectory(target, scope === 'project' ? validCwd : undefined);
              const destDir = join(rootDir, slug);
              await mkdir(destDir);
              try {
                await cp(match.absDir, destDir, {
                  recursive: true,
                  force: false,
                  errorOnExist: true,
                  filter: async (src) => basename(src) !== '.git' && !(await lstat(src)).isSymbolicLink(),
                });
              } catch (error) {
                await rm(destDir, { recursive: true, force: true });
                throw error;
              }
            }
            installed.push(slug);
          }

          cloneCache.delete(importId);
          await rm(cached.dir, { recursive: true, force: true }).catch(() => {});
          const skills = await listInstalledSkills(validCwd);
          return sendJson(response, { ok: true, installed, skills });
        }

        return sendJson(response, { error: 'Unknown skill operation.' }, 404);
      } catch (error) {
        return sendJson(response, { error: error instanceof Error ? error.message : 'Skill operation failed.' }, 400);
      }
    });

    server.httpServer?.once('close', () => {
      for (const entry of cloneCache.values()) {
        void rm(entry.dir, { recursive: true, force: true }).catch(() => {});
      }
      cloneCache.clear();
    });
  }

  return { name: 'swe-agent-skills', configureServer: configure, configurePreviewServer: configure };
}
