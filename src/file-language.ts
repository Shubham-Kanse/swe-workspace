import { LanguageDescription } from '@codemirror/language';
import { languages } from '@codemirror/language-data';

const fallbackAliases: Record<string, string> = {
  '.bashrc': 'Shell',
  '.bash_profile': 'Shell',
  '.env': 'Shell',
  '.eslintrc': 'JSON',
  '.gitignore': 'Shell',
  '.npmrc': 'Shell',
  '.prettierrc': 'JSON',
  '.zprofile': 'Shell',
  '.zshrc': 'Shell',
};

const fallbackExtensions: Record<string, string> = {
  cjs: 'JavaScript',
  cts: 'TypeScript',
  env: 'Shell',
  json5: 'JSON',
  jsonc: 'JSON',
  mdx: 'Markdown',
  mjs: 'JavaScript',
  mts: 'TypeScript',
  svg: 'XML',
  zsh: 'Shell',
};

export function detectFileLanguage(filename: string) {
  const base = filename.split('/').at(-1) ?? filename;
  const lower = base.toLowerCase();
  const matched = LanguageDescription.matchFilename(languages, base);
  if (matched) return matched;

  const byName = fallbackAliases[lower] ?? (lower.startsWith('.env.') ? 'Shell' : undefined);
  const ext = lower.includes('.') ? lower.split('.').at(-1) ?? '' : '';
  const targetName = byName ?? fallbackExtensions[ext];
  if (!targetName) return null;
  return languages.find((item) => item.name === targetName) ?? null;
}
