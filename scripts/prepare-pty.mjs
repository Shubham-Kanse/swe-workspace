import { chmod, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

// npm packages can arrive without the executable bit on the macOS spawn helper.
if (process.platform === 'darwin') {
  const require = createRequire(import.meta.url);
  const root = dirname(require.resolve('node-pty/package.json'));
  for (const helper of [join(root, 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper'), join(root, 'build', 'Release', 'spawn-helper')]) {
    try {
      const info = await stat(helper);
      if (info.isFile() && !(info.mode & 0o100)) await chmod(helper, info.mode | 0o100);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
}
