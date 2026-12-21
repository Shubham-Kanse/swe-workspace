import { isWorkspaceRequest } from './local-http.ts';
import { readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, resolve, sep } from 'node:path';
import type { Plugin, PreviewServer, ViteDevServer } from 'vite';

async function listFolders(requestedPath: string) {
  const home = homedir();
  const expandedPath = requestedPath === '~'
    ? home
    : requestedPath.startsWith(`~${sep}`)
      ? resolve(home, requestedPath.slice(2))
      : resolve(home, requestedPath);
  const directory = await realpath(expandedPath);
  const entries = await readdir(directory, { withFileTypes: true });
  const folders = (await Promise.all(entries
    .filter((entry) => !entry.name.startsWith('.'))
    .map(async (entry) => {
      const path = resolve(directory, entry.name);
      if (entry.isDirectory()) return { name: entry.name, path };
      if (!entry.isSymbolicLink()) return null;
      try {
        return (await stat(path)).isDirectory() ? { name: entry.name, path } : null;
      } catch {
        return null;
      }
    })))
    .filter((entry) => entry !== null)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const parent = dirname(directory);

  return {
    name: basename(directory) || directory,
    path: directory,
    displayPath: directory,
    parent: parent === directory ? null : parent,
    folders,
  };
}

/** Folder browsing for the locally running workspace (development and preview). */
export function localFolders(): Plugin {
  function configure(server: ViteDevServer | PreviewServer) {
    server.middlewares.use(async (request, response, next) => {
      const url = new URL(request.url ?? '/', 'http://localhost');
      if (url.pathname !== '/api/local-folders') return next();

      response.setHeader('Content-Type', 'application/json; charset=utf-8');
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('X-Content-Type-Options', 'nosniff');

      // Accept only the running workspace's same-origin folder-picker requests.
      if (request.method !== 'GET' || !isWorkspaceRequest(request, 'folder-picker')) {
        response.statusCode = 403;
        response.end(JSON.stringify({ error: 'Folder browsing is available from the local workspace.' }));
        return;
      }

      try {
        const listing = await listFolders(url.searchParams.get('path') ?? '');
        response.end(JSON.stringify(listing));
      } catch {
        response.statusCode = 400;
        response.end(JSON.stringify({ error: 'This folder could not be opened.' }));
      }
    });
  }

  return {
    name: 'swe-local-folders',
    configureServer: configure,
    configurePreviewServer: configure,
  };
}
