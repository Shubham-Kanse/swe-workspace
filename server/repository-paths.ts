import { lstat, readFile, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';

export function isWithin(root: string, candidate: string): boolean {
  const difference = relative(root, candidate);
  return !isAbsolute(difference) && difference !== '..' && !difference.startsWith(`..${sep}`);
}

/** Resolve a repository path, including a file that has been deleted from the working tree. */
export async function resolveRepositoryPath(root: string, path: string, allowMissing = false) {
  const realRoot = await realpath(root);
  const candidate = resolve(realRoot, path);
  if (!isWithin(realRoot, candidate)) throw new Error('Path is outside this repository.');
  let ancestor = candidate;
  for (;;) {
    try {
      const resolved = await realpath(ancestor);
      if (!isWithin(realRoot, resolved)) throw new Error('Path is outside this repository.');
      const abs = resolve(resolved, relative(ancestor, candidate));
      return { realRoot, abs, rel: relative(realRoot, abs) };
    } catch (error) {
      if (!allowMissing || (error as NodeJS.ErrnoException).code !== 'ENOENT' || ancestor === realRoot) throw error;
      const entry = await lstat(ancestor).catch(() => null);
      if (entry?.isSymbolicLink()) throw new Error('Unresolved symbolic link in repository path.');
      ancestor = dirname(ancestor);
    }
  }
}

/** Bounded reads for search and analysis, which must never follow links outside the selected root. */
export async function readRepositoryBytes(root: string, path: string, maxBytes = 260_000): Promise<Buffer | null> {
  try {
    const { abs } = await resolveRepositoryPath(root, path);
    const info = await stat(abs);
    if (!info.isFile() || info.size > maxBytes) return null;
    const bytes = await readFile(abs);
    return bytes.length <= maxBytes && !bytes.includes(0) ? bytes : null;
  } catch {
    return null;
  }
}

export async function readRepositoryText(root: string, path: string, maxBytes = 260_000): Promise<string> {
  return (await readRepositoryBytes(root, path, maxBytes))?.toString('utf8') ?? '';
}
