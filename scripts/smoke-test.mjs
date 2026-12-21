import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket } from 'ws';

const temp = await mkdtemp(join(tmpdir(), 'swe-workspace-smoke-'));
const root = join(temp, 'repository');
const isolatedHome = join(temp, 'home');
const fixtureEnv = {
  PATH: process.env.PATH ?? '/usr/bin:/bin',
  HOME: isolatedHome,
  SHELL: '/bin/sh',
  TMPDIR: temp,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_TERMINAL_PROMPT: '0',
};
let child;
let socket;
let serverOutput = '';

function git(...args) {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', env: fixtureEnv }).trim();
}

async function freePort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

try {
  await mkdir(root);
  await mkdir(isolatedHome);
  await writeFile(join(root, 'README.md'), '# Smoke test\n');
  await writeFile(join(root, 'source.ts'), 'export const original = 1;\n');
  await writeFile(join(root, 'delete.ts'), 'export const deleted = true;\n');
  await writeFile(join(root, 'unrelated.txt'), 'original\n');
  await writeFile(join(root, 'package.json'), JSON.stringify({ scripts: { 'test;echo unwanted': 'echo test' } }));
  await writeFile(join(temp, 'outside.ts'), 'export function ExternalSecretMarker() {}\n');
  await symlink(join(temp, 'outside.ts'), join(root, 'escape.ts'));
  git('init', '-q');
  git('config', 'user.name', 'Workspace Smoke Test');
  git('config', 'user.email', 'smoke-test@example.invalid');
  git('add', '.');
  git('commit', '-qm', 'Fixture');
  await rm(join(root, 'delete.ts'));
  await writeFile(join(root, 'source.ts'), 'export const original = 2;\n');
  await writeFile(join(root, 'unrelated.txt'), 'staged\n');
  git('add', 'unrelated.txt');

  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
    env: fixtureEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', (data) => { serverOutput = (serverOutput + data.toString()).slice(-12_000); });
  }
  let page;
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (child.exitCode !== null) throw new Error('Preview server exited before starting.');
    page = await fetch(origin, { signal: AbortSignal.timeout(1_000) }).catch(() => undefined);
    if (page?.ok) break;
    await delay(250);
  }
  assert.ok(page?.ok, 'Production preview must start. Run npm run build first.');
  const html = await page.text();
  assert.match(html, /SWE Workspace/);
  const asset = html.match(/<script[^>]+src="([^"]+\.js)"/i)?.[1];
  assert.ok(asset, 'Built application script exists');
  assert.equal((await fetch(new URL(asset, origin))).status, 200);

  async function api(path, { service = 'repository', method = 'GET', body, headers = {}, expected = 200 } = {}) {
    const response = await fetch(`${origin}${path}`, {
      method,
      headers: { 'Sec-Fetch-Site': 'same-origin', 'X-SWE-Workspace': service, 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    const result = await response.json();
    assert.equal(response.status, expected, `${method} ${path}: ${JSON.stringify(result)}`);
    return result;
  }
  const repository = (action, path = '') => `/api/repository?${new URLSearchParams({ root, action, path })}`;
  const post = (action, payload = {}, expected = 200) => api('/api/repository', { method: 'POST', body: { action, root, ...payload }, expected });

  const folders = await api(`/api/local-folders?${new URLSearchParams({ path: temp })}`, { service: 'folder-picker' });
  assert.ok(folders.folders.some((folder) => folder.name === 'repository'));
  assert.match((await api(repository('readme'))).content, /Smoke test/);
  assert.match((await api(repository('file', 'source.ts'))).content, /original = 2/);
  await api(repository('file', 'escape.ts'), { expected: 400 });
  await api(repository('file', '../outside.ts'), { expected: 400 });
  await api(repository('file', 'source.ts'), { headers: { Origin: 'https://example.invalid' }, expected: 403 });
  await api('/api/agent-auth', { service: 'agent-auth', headers: { 'Sec-Fetch-Site': 'cross-site' }, expected: 403 });
  await api('/api/agent-auth', { service: 'invalid', expected: 403 });

  const hits = await post('search', { roots: [{ path: root, name: 'fixture' }], mode: 'symbols', query: 'ExternalSecretMarker' });
  assert.equal(hits.symbols.length, 0, 'Symbol search must not follow symlinks outside the repository');
  const regexHits = await post('search', { roots: [{ path: root, name: 'fixture' }], mode: 'text', query: 'original[[:space:]]*=[[:space:]]*2', regex: true });
  assert.ok(regexHits.text.some((hit) => hit.path === 'source.ts'));
  const deleted = await post('file-diff', { path: 'delete.ts' });
  assert.match(deleted.original, /deleted = true/);
  assert.equal(deleted.modified, '');
  await post('file-diff', { path: 'source.ts', ref: '--stat' }, 400);
  const tasks = await post('project-tasks');
  assert.ok(tasks.tasks.some((task) => task.command === "npm run -- 'test;echo unwanted'"));
  await post('git-commit', { message: 'Single file commit', files: ['source.ts'] });
  assert.equal(git('diff', '--cached', '--name-only'), 'unrelated.txt');

  const sessions = await api('/api/agent-sessions', { service: 'agent-session' });
  assert.ok(sessions.providers.some((provider) => provider.id === 'terminal'));
  const terminal = await api('/api/agent-sessions', { service: 'agent-session', method: 'POST', body: { provider: 'terminal', cwd: root }, expected: 201 });
  socket = new WebSocket(`${origin.replace('http:', 'ws:')}/api/agent-terminal?id=${terminal.id}`, { origin });
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Terminal did not respond')), 10_000);
    let output = '';
    socket.on('error', (error) => { clearTimeout(timeout); reject(error); });
    socket.on('open', () => socket.send(JSON.stringify({ type: 'input', data: "printf 'swe-smoke-%s\\n' 'terminal-ok'\n" })));
    socket.on('message', (message) => {
      const event = JSON.parse(String(message));
      if (event.type === 'output') output += event.data;
      if (output.includes('swe-smoke-terminal-ok')) {
        clearTimeout(timeout);
        resolve();
      }
    });
  });
  socket.close();
  await api(`/api/agent-sessions/${terminal.id}`, { service: 'agent-session', method: 'DELETE' });
  const persisted = join(isolatedHome, '.swe-workspace', 'agent-sessions.json');
  assert.equal((await stat(persisted)).mode & 0o777, 0o600);
  assert.ok(Array.isArray(JSON.parse(await readFile(persisted, 'utf8')).sessions));
  console.log('Smoke test passed: production app, local APIs, origin and path checks, Git, and native terminal.');
} catch (error) {
  console.error(error);
  if (serverOutput) console.error(serverOutput);
  process.exitCode = 1;
} finally {
  socket?.terminate();
  if (child && child.exitCode === null) {
    const exited = once(child, 'exit');
    child.kill('SIGTERM');
    await Promise.race([exited, delay(3_000)]);
    if (child.exitCode === null) child.kill('SIGKILL');
  }
  await rm(temp, { recursive: true, force: true });
}
