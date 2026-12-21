import { Loader } from '@/components/motion/loader';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { FileTypeIcon } from '@/components/file-type-icon';
import { EditorContextMenu, type ContextMenuItem } from '@/components/editor-context-menu';
import {
  FileTree,
  FileTreeFile,
  FileTreeFolder,
} from '@/components/motion/file-tree';
import { WorkspaceButton } from '@/components/ui/workspace-button';
import { fetchRepositoryTree, type TreeResult } from './repository-api';
import type { FileTab } from './workspace';

export interface TreeContextAction {
  kind: 'open' | 'find-in-files' | 'inspect' | 'diff' | 'history' | 'rollback' | 'run' | 'copy-path' | 'compare' | 'ask-agent';
  path: string;
  isDir: boolean;
}

interface TreeProps {
  root: string;
  activeFile: string | null;
  onFile: (file: FileTab) => void;
  onContextAction?: (action: TreeContextAction) => void;
  indent?: number;
}

type TreeEntry = TreeResult['entries'][number];

function ancestorPaths(filePath: string | null): string[] {
  if (!filePath) return [];
  const parts = filePath.split('/').filter(Boolean);
  const out: string[] = [];
  for (let i = 1; i < parts.length; i += 1) {
    out.push(parts.slice(0, i).join('/'));
  }
  return out;
}

function renderNodes(
  entries: TreeEntry[],
  cache: Record<string, TreeEntry[]>,
  loadingDirs: ReadonlySet<string>,
  errors: Record<string, string>,
) {
  return entries.map((entry) => {
    if (entry.kind === 'directory') {
      const children = cache[entry.path];
      const isLoading = loadingDirs.has(entry.path);
      const err = errors[entry.path];
      return (
        <FileTreeFolder key={entry.path} value={entry.path} name={entry.name}>
          {children ? (
            children.length > 0 ? (
              renderNodes(children, cache, loadingDirs, errors)
            ) : (
              <FileTreeFile
                value={`${entry.path}::__empty`}
                name="Empty"
                disabled
                icon={<span className="size-3.5" aria-hidden="true" />}
              />
            )
          ) : err ? (
            <FileTreeFile
              value={`${entry.path}::__error`}
              name="Unavailable"
              disabled
              icon={<RefreshCw className="size-3 text-muted-foreground" />}
            />
          ) : isLoading ? (
            <FileTreeFile
              value={`${entry.path}::__loading`}
              name="Loading…"
              disabled
              icon={<Loader variant="spinner" size={12} className="text-muted-foreground" />}
            />
          ) : null}
        </FileTreeFolder>
      );
    }

    return (
      <FileTreeFile
        key={entry.path}
        value={entry.path}
        name={entry.name}
        icon={<FileTypeIcon name={entry.name} size={14} strokeWidth={1.65} />}
      />
    );
  });
}

export default function SourceTree({
  root,
  activeFile,
  onFile,
  onContextAction,
  indent = 10,
}: TreeProps) {
  const [cache, setCache] = useState<Record<string, TreeEntry[]>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [loadingDirs, setLoadingDirs] = useState<Set<string>>(() => new Set());
  const [expandedIds, setExpandedIds] = useState<string[]>(() => ancestorPaths(activeFile));
  const [menu, setMenu] = useState<{ open: boolean; x: number; y: number; path: string; name: string; isDir: boolean }>({
    open: false, x: 0, y: 0, path: '', name: '', isDir: false,
  });

  const inflightRef = useRef(new Set<string>());
  const rootRef = useRef(root);
  const [scrolling, setScrolling] = useState(false);
  const scrollTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(scrollTimerRef.current), []);

  // Reset cached directory listings when switching repository/worktree root.
  useEffect(() => {
    rootRef.current = root;
    inflightRef.current.clear();
    setCache({});
    setErrors({});
    setLoadingDirs(new Set());
    setExpandedIds(ancestorPaths(activeFile));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root]);

  // Keep ancestors of the newly selected file expanded.
  useEffect(() => {
    const ancestors = ancestorPaths(activeFile);
    if (!ancestors.length) return;
    setExpandedIds((prev) => {
      const next = new Set(prev);
      let changed = false;
      for (const dir of ancestors) {
        if (!next.has(dir)) {
          next.add(dir);
          changed = true;
        }
      }
      return changed ? Array.from(next) : prev;
    });
  }, [activeFile]);

  const loadDirectory = useCallback((dirPath: string) => {
    if (inflightRef.current.has(dirPath)) return;
    const targetRoot = root;
    inflightRef.current.add(dirPath);
    setErrors((prev) => {
      if (!(dirPath in prev)) return prev;
      const next = { ...prev };
      delete next[dirPath];
      return next;
    });
    setLoadingDirs((prev) => {
      const next = new Set(prev);
      next.add(dirPath);
      return next;
    });

    void fetchRepositoryTree(targetRoot, dirPath)
      .then((res) => {
        if (rootRef.current !== targetRoot) return;
        setCache((prev) => ({ ...prev, [dirPath]: res.entries }));
      })
      .catch((err) => {
        if (rootRef.current !== targetRoot) return;
        setErrors((prev) => ({
          ...prev,
          [dirPath]: err instanceof Error ? err.message : 'Unavailable',
        }));
      })
      .finally(() => {
        inflightRef.current.delete(dirPath);
        if (rootRef.current !== targetRoot) return;
        setLoadingDirs((prev) => {
          if (!prev.has(dirPath)) return prev;
          const next = new Set(prev);
          next.delete(dirPath);
          return next;
        });
      });
  }, [root]);

  // Load root directory immediately.
  useEffect(() => {
    if (!('' in cache)) loadDirectory('');
  }, [cache, loadDirectory, root]);

  // Lazily fetch any expanded directory not yet cached.
  useEffect(() => {
    for (const dir of expandedIds) {
      if (!(dir in cache) && !(dir in errors)) {
        loadDirectory(dir);
      }
    }
  }, [cache, errors, expandedIds, loadDirectory]);

  const entryByPath = useMemo(() => {
    const map = new Map<string, TreeEntry>();
    for (const entries of Object.values(cache)) {
      for (const entry of entries) map.set(entry.path, entry);
    }
    return map;
  }, [cache]);

  const fire = (kind: TreeContextAction['kind']) => {
    if (kind === 'copy-path') {
      void navigator.clipboard?.writeText(menu.path);
      return;
    }
    if (kind === 'open' && !menu.isDir) {
      onFile({ name: menu.name, path: menu.path });
      return;
    }
    onContextAction?.({ kind, path: menu.path, isDir: menu.isDir });
  };

  const items: ContextMenuItem[] = [
    ...(!menu.isDir ? [{ id: 'open', label: 'Open File', onSelect: () => fire('open') }] : []),
    { id: 'find', label: 'Find in Files…', shortcut: '⌘⇧F', onSelect: () => fire('find-in-files') },
    { id: 'inspect', label: 'Inspect Code', onSelect: () => fire('inspect') },
    { id: 'sep1', label: '', separator: true },
    ...(!menu.isDir
      ? [
          {
            id: 'git',
            label: 'Git',
            children: [
              { id: 'g-diff', label: 'Show Diff', shortcut: '⌘D', onSelect: () => fire('diff') },
              { id: 'g-hist', label: 'Show History', onSelect: () => fire('history') },
              { id: 'g-rb', label: 'Rollback Changes', shortcut: '⌘⌥Z', danger: true, onSelect: () => fire('rollback') },
            ],
          },
          { id: 'run', label: 'Run / Test File', shortcut: '⌃R', onSelect: () => fire('run') },
          { id: 'ai', label: 'Ask Agent About File', onSelect: () => fire('ask-agent') },
        ]
      : []),
    { id: 'sep2', label: '', separator: true },
    { id: 'cp', label: 'Copy Relative Path', shortcut: '⌘⌥⇧C', onSelect: () => fire('copy-path') },
  ];

  const rootEntries = cache[''];

  return (
    <div
      className={`source-tree${scrolling ? ' is-scrolling' : ''}`}
      aria-label="Source tree"
      onScroll={() => {
        if (!scrolling) setScrolling(true);
        window.clearTimeout(scrollTimerRef.current);
        scrollTimerRef.current = window.setTimeout(() => setScrolling(false), 800);
      }}
    >
      {!rootEntries ? (
        <div className="tree-status" style={{ paddingLeft: 12 }}>
          {errors[''] ? (
            <>
              <span>Unavailable</span>
              <WorkspaceButton
                className="btn-icon"
                title="Retry folder"
                aria-label="Retry folder"
                onClick={() => loadDirectory('')}
              >
                <RefreshCw size={13} />
              </WorkspaceButton>
            </>
          ) : (
            <Loader variant="spinner" size={13} />
          )}
        </div>
      ) : rootEntries.length === 0 ? (
        <div className="tree-status" style={{ paddingLeft: 12 }}>Empty</div>
      ) : (
        <FileTree
          value={activeFile}
          expandedIds={expandedIds}
          onExpandedChange={setExpandedIds}
          basePadding={8}
          indent={indent}
          ariaLabel="Project files"
          classNames={{
            tree: 'w-max min-w-full',
            item: 'h-7 gap-1.5 pr-3 text-[12px] whitespace-nowrap',
            label: 'flex-none overflow-visible text-clip whitespace-nowrap text-[12px]',
            pillContainer: 'h-7',
          }}
          onValueChange={(selectedPath) => {
            const entry = entryByPath.get(selectedPath);
            if (entry?.kind === 'file') {
              onFile({ name: entry.name, path: entry.path });
            }
          }}
          onItemContextMenu={(value, type, name, event) => {
            if (value.includes('::__')) return;
            event.preventDefault();
            event.stopPropagation();
            setMenu({
              open: true,
              x: event.clientX,
              y: event.clientY,
              path: value,
              name,
              isDir: type === 'folder',
            });
          }}
        >
          {renderNodes(rootEntries, cache, loadingDirs, errors)}
        </FileTree>
      )}
      <EditorContextMenu
        open={menu.open}
        x={menu.x}
        y={menu.y}
        items={items}
        onClose={() => setMenu((p) => ({ ...p, open: false }))}
      />
    </div>
  );
}
