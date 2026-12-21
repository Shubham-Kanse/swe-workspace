import {
  Braces,
  File,
  FileArchive,
  FileCode2,
  FileJson2,
  FileSpreadsheet,
  FileText,
  Film,
  Image,
  Music,
  Palette,
  Terminal,
} from 'lucide-react';
import { cn } from '@/lib/utils';

const TS_EXTENSIONS = new Set(['ts', 'tsx', 'mts', 'cts']);
const JS_EXTENSIONS = new Set(['js', 'jsx', 'mjs', 'cjs']);
const JVM_EXTENSIONS = new Set(['java', 'kt', 'kts', 'scala', 'groovy']);
const PY_EXTENSIONS = new Set(['py', 'pyi']);
const GO_EXTENSIONS = new Set(['go']);
const RUST_EXTENSIONS = new Set(['rs']);
const SYSTEMS_EXTENSIONS = new Set(['c', 'h', 'cc', 'cpp', 'hpp', 'cs', 'swift', 'dart']);
const STYLE_EXTENSIONS = new Set(['css', 'scss', 'sass', 'less']);
const MARKUP_EXTENSIONS = new Set(['html', 'htm', 'vue', 'svelte', 'astro']);
const JSON_EXTENSIONS = new Set(['json', 'jsonc', 'json5']);
const CONFIG_EXTENSIONS = new Set(['yaml', 'yml', 'toml', 'ini', 'xml', 'properties', 'lock', 'gradle']);
const QUERY_EXTENSIONS = new Set(['sql', 'graphql', 'gql', 'prisma']);
const MARKDOWN_EXTENSIONS = new Set(['md', 'mdx', 'markdown']);
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'avif', 'bmp', 'tiff', 'svg']);
const AUDIO_EXTENSIONS = new Set(['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac']);
const VIDEO_EXTENSIONS = new Set(['mp4', 'webm', 'mov', 'm4v', 'mkv']);
const ARCHIVE_EXTENSIONS = new Set(['zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar', 'jar']);
const SHEET_EXTENSIONS = new Set(['csv', 'tsv', 'xls', 'xlsx']);
const SHELL_EXTENSIONS = new Set(['sh', 'bash', 'zsh', 'fish', 'ps1', 'bat', 'cmd']);
const DOC_EXTENSIONS = new Set(['pdf', 'txt', 'rtf', 'doc', 'docx', 'log']);

function extensionOf(name: string): string {
  const base = name.split('/').pop() ?? name;
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}

export function formatFileSize(bytes?: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes)) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace(/\.0$/, '')} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB`;
}

export function describeFileType(name: string): string {
  const ext = extensionOf(name);
  if (ext === 'pdf') return 'PDF';
  if (IMAGE_EXTENSIONS.has(ext)) return ext.toUpperCase();
  if (AUDIO_EXTENSIONS.has(ext)) return `${ext.toUpperCase()} audio`;
  if (VIDEO_EXTENSIONS.has(ext)) return `${ext.toUpperCase()} video`;
  if (ARCHIVE_EXTENSIONS.has(ext)) return `${ext.toUpperCase()} archive`;
  if (MARKDOWN_EXTENSIONS.has(ext)) return 'Markdown';
  return ext ? ext.toUpperCase() : 'File';
}

export function FileTypeIcon({
  name,
  size = 14,
  strokeWidth = 1.7,
  className,
}: {
  name: string;
  size?: number;
  strokeWidth?: number;
  className?: string;
}) {
  const base = name.split('/').pop() ?? name;
  const ext = extensionOf(name);
  const make = (color?: string) => ({
    size,
    strokeWidth,
    className: cn('shrink-0', color, className),
    'aria-hidden': true as const,
  });

  if (TS_EXTENSIONS.has(ext)) return <Braces {...make('text-sky-500')} />;
  if (JS_EXTENSIONS.has(ext)) return <FileCode2 {...make('text-amber-400')} />;
  if (JVM_EXTENSIONS.has(ext)) return <FileCode2 {...make('text-orange-500')} />;
  if (PY_EXTENSIONS.has(ext)) return <FileCode2 {...make('text-emerald-500')} />;
  if (GO_EXTENSIONS.has(ext)) return <FileCode2 {...make('text-cyan-500')} />;
  if (RUST_EXTENSIONS.has(ext)) return <FileCode2 {...make('text-orange-600 dark:text-orange-400')} />;
  if (SYSTEMS_EXTENSIONS.has(ext)) return <FileCode2 {...make('text-indigo-400')} />;
  if (STYLE_EXTENSIONS.has(ext)) return <Palette {...make('text-pink-500')} />;
  if (MARKUP_EXTENSIONS.has(ext)) return <FileCode2 {...make('text-rose-500')} />;
  if (JSON_EXTENSIONS.has(ext)) return <FileJson2 {...make('text-amber-500')} />;
  if (CONFIG_EXTENSIONS.has(ext)) return <Braces {...make('text-amber-500/90')} />;
  if (QUERY_EXTENSIONS.has(ext)) return <Braces {...make('text-violet-500')} />;
  if (MARKDOWN_EXTENSIONS.has(ext)) return <FileText {...make('text-muted-foreground')} />;
  if (IMAGE_EXTENSIONS.has(ext)) return <Image {...make('text-purple-400')} />;
  if (AUDIO_EXTENSIONS.has(ext)) return <Music {...make('text-teal-500')} />;
  if (VIDEO_EXTENSIONS.has(ext)) return <Film {...make('text-sky-500')} />;
  if (SHEET_EXTENSIONS.has(ext)) return <FileSpreadsheet {...make('text-emerald-500')} />;
  if (ARCHIVE_EXTENSIONS.has(ext)) return <FileArchive {...make('text-amber-600 dark:text-amber-400')} />;
  if (SHELL_EXTENSIONS.has(ext)) return <Terminal {...make('text-emerald-500')} />;
  if (ext === 'pdf' || DOC_EXTENSIONS.has(ext) || ext === 'env' || base.startsWith('.env')) {
    return <FileText {...make('text-muted-foreground')} />;
  }
  return <File {...make('text-muted-foreground')} />;
}
