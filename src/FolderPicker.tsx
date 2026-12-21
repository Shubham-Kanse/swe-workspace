import { Loader } from '@/components/motion/loader';
import { WorkspaceButton } from '@/components/ui/workspace-button';
import { WorkspaceDialog } from '@/components/ui/workspace-dialog';
import { Input } from '@/components/motion/input';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { ArrowRight, ArrowUp, ChevronRight, FolderKanban as Folder, Home as House, Search, X } from '@/components/icons';
import { FolderOpen } from 'lucide-react';

export interface ProjectFolder {
  name: string;
  path: string;
  displayPath: string;
}

interface FolderListing extends ProjectFolder {
  parent: string | null;
  folders: { name: string; path: string }[];
}

function folderMatchRank(name: string, query: string) {
  const value = name.toLowerCase();
  if (value === query) return 0;
  if (value.startsWith(query)) return 1;
  if (value.includes(query)) return 2;

  // Match abbreviated names like "swws" against "swe-workspace".
  let cursor = 0;
  for (const character of query.replace(/\s+/g, '')) {
    const index = value.indexOf(character, cursor);
    if (index === -1) return Infinity;
    cursor = index + 1;
  }
  return 3;
}

interface FolderPickerProps {
  initialPath?: string;
  title?: string;
  actionLabel?: string;
  stacked?: boolean;
  onClose: () => void;
  onSelect: (folder: ProjectFolder) => void;
}

export default function FolderPicker({
  initialPath = '',
  title = 'Open project',
  actionLabel = 'Open folder',
  stacked = false,
  onClose,
  onSelect,
}: FolderPickerProps) {
  const searchInput = useRef<HTMLInputElement>(null);
  const pathEdited = useRef(false);
  const activeRow = useRef<HTMLButtonElement>(null);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [path, setPath] = useState(initialPath);
  const [pathInput, setPathInput] = useState(initialPath);
  const [listing, setListing] = useState<FolderListing | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const matches = useMemo(() => {
    const folders = listing?.folders ?? [];
    const needle = query.trim().toLowerCase();
    if (!needle) return folders;
    return folders
      .map((folder) => ({ folder, rank: folderMatchRank(folder.name, needle) }))
      .filter(({ rank }) => Number.isFinite(rank))
      .sort((a, b) => a.rank - b.rank)
      .map(({ folder }) => folder);
  }, [listing, query]);
  const canOpen = Boolean(listing && !error && pathInput === listing.displayPath);

  useEffect(() => {
    activeRow.current?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, matches]);

  useEffect(() => {
    const controller = new AbortController();
    async function loadFolders() {
      try {
        const url = `/api/local-folders?${new URLSearchParams({ path })}`;
        const response = await fetch(url, {
          headers: { 'X-SWE-Workspace': 'folder-picker' },
          signal: controller.signal,
          cache: 'no-store',
        });
        if (!response.ok) throw new Error('Folder unavailable');
        const result: FolderListing = await response.json();
        if (!controller.signal.aborted) {
          setListing(result);
          if (!pathEdited.current) setPathInput(result.displayPath);
        }
      } catch {
        if (!controller.signal.aborted) setError('Could not open this folder. Check the path or choose another folder.');
      }
    }
    void loadFolders();
    return () => controller.abort();
  }, [path, retry]);

  function navigate(nextPath: string) {
    setListing(null);
    setError('');
    pathEdited.current = false;
    setPathInput(nextPath);
    setQuery('');
    setActiveIndex(0);
    searchInput.current?.focus();
    if (path === nextPath) setRetry((value) => value + 1);
    else setPath(nextPath);
  }

  function retryListing() {
    setError('');
    setListing(null);
    setRetry((value) => value + 1);
  }

  function openSelected() {
    if (!canOpen || !listing) return;
    onSelect({ name: listing.name, path: listing.path, displayPath: listing.displayPath });
  }

  function handleSearchKey(event: KeyboardEvent<HTMLInputElement>) {
    if (!matches.length || event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      setActiveIndex((index) => Math.max(0, Math.min(matches.length - 1, index + direction)));
    } else if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      const match = matches[activeIndex];
      if (match) navigate(match.path);
    }
  }

  return (
    <WorkspaceDialog
      initialFocus={searchInput}
      stacked={stacked}
      onClose={onClose}
      aria-labelledby="folder-picker-title"
      onKeyDown={(event) => {
        if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
          event.preventDefault();
          openSelected();
        }
      }}
    >
      <div className="folder-dialog-content">
        <header className="folder-dialog-header">
          <div className="folder-dialog-title">
            <FolderOpen size={19} strokeWidth={1.75} aria-hidden />
            <h2 id="folder-picker-title">{title}</h2>
          </div>
          <WorkspaceButton type="button" className="btn-icon" title="Close" aria-label="Close folder picker" onClick={onClose}><X size={17} strokeWidth={1.75} /></WorkspaceButton>
        </header>

        <div className="folder-browser">
          <form className="folder-browser-bar" onSubmit={(event) => { event.preventDefault(); navigate(pathInput); }}>
            <WorkspaceButton
              type="button" className="btn-icon" title="Parent folder" aria-label="Parent folder"
              disabled={!listing || listing.parent === null}
              onClick={() => { if (listing?.parent !== null && listing?.parent !== undefined) navigate(listing.parent); }}
            ><ArrowUp size={16} strokeWidth={1.75} /></WorkspaceButton>
            <WorkspaceButton type="button" className="btn-icon" title="Home folder" aria-label="Home folder" onClick={() => navigate('')}><House size={16} strokeWidth={1.75} /></WorkspaceButton>
            <div className="folder-path-field">
              <Input
                className="folder-beui-input" classNames={{ field: 'folder-beui-field', input: 'folder-path' }}
                aria-label="Folder path" placeholder="Enter a folder path" value={pathInput}
                onChange={(value) => { pathEdited.current = true; setPathInput(value); }} title={pathInput}
                spellCheck={false} autoComplete="off"
              />
              <WorkspaceButton type="submit" className="btn-icon folder-path-go" title="Go to folder" aria-label="Go to folder"><ArrowRight size={15} strokeWidth={1.75} /></WorkspaceButton>
            </div>
          </form>
          <div className="folder-search-field">
            <Search size={16} strokeWidth={1.75} aria-hidden />
            <Input
              ref={searchInput} className="folder-beui-input" classNames={{ field: 'folder-beui-field', input: 'folder-search' }}
              role="combobox" aria-label="Search folders"
              placeholder="Search folders…" autoComplete="off" spellCheck={false}
              aria-autocomplete="list" aria-expanded={Boolean(listing)} aria-controls="folder-results"
              aria-activedescendant={matches.length ? `folder-result-${activeIndex}` : undefined}
              value={query} onChange={(value) => { setQuery(value); setActiveIndex(0); }}
              onKeyDown={handleSearchKey}
            />
            {query ? (
              <WorkspaceButton type="button" className="btn-icon folder-search-clear" title="Clear search" aria-label="Clear search"
                onClick={() => { setQuery(''); setActiveIndex(0); searchInput.current?.focus(); }}>
                <X size={14} strokeWidth={1.75} />
              </WorkspaceButton>
            ) : <span className="folder-search-shortcuts" aria-hidden><kbd>↑</kbd><kbd>↓</kbd><kbd>↵</kbd></span>}
          </div>
          <div className="folder-list" id="folder-results" role="listbox" aria-label="Folders" aria-busy={!listing && !error}>
            {error ? (
              <div className="folder-list-status" role="alert">
                <p>{error}</p>
                <div className="folder-error-actions">
                  <WorkspaceButton className="secondary-button" onClick={retryListing}>Retry</WorkspaceButton>
                  {path && <WorkspaceButton className="secondary-button" onClick={() => navigate('')}>Home</WorkspaceButton>}
                </div>
              </div>
            ) : !listing ? (
              <div className="folder-list-status" role="status"><Loader variant="spinner" size={19} /><p>Loading folders</p></div>
            ) : listing.folders.length === 0 ? (
              <div className="folder-list-status"><Folder size={22} strokeWidth={1.5} /><p>No subfolders</p></div>
            ) : matches.length === 0 ? (
              <div className="folder-list-status" role="status"><Search size={22} strokeWidth={1.5} /><p>No matching folders</p></div>
            ) : (
              <div className="folder-results-stack">
                <span
                  key={`${listing.path}:${query}`}
                  className="folder-active-indicator"
                  style={{ transform: `translateY(${activeIndex * 36}px)` }}
                  aria-hidden
                />
                {matches.map((folder, index) => (
                  <WorkspaceButton type="button" key={folder.path} id={`folder-result-${index}`} role="option"
                    aria-selected={index === activeIndex} tabIndex={-1}
                    ref={index === activeIndex ? activeRow : null} className="folder-row"
                    onPointerEnter={(event) => { if (event.pointerType === 'mouse') setActiveIndex(index); }}
                    onClick={() => navigate(folder.path)}>
                    <Folder size={16} strokeWidth={1.7} />
                    <span>{folder.name}</span>
                    <ChevronRight className="folder-row-chevron" size={15} strokeWidth={1.7} />
                  </WorkspaceButton>
                ))}
              </div>
            )}
          </div>
        </div>

        <footer className="folder-dialog-footer">
          <div className="folder-selection"><span>Current folder</span><strong title={listing?.displayPath}>{listing?.name ?? '—'}</strong></div>
          <div className="folder-dialog-actions">
            <WorkspaceButton type="button" className="secondary-button" onClick={onClose}>Cancel</WorkspaceButton>
            <WorkspaceButton type="button" className="primary-button" disabled={!canOpen} onClick={openSelected}
              title={`${actionLabel} (Command or Control + Enter)`} aria-keyshortcuts="Meta+Enter Control+Enter">
              {actionLabel} <kbd className="folder-action-key" aria-hidden>{navigator.platform.includes('Mac') ? '⌘↵' : 'Ctrl↵'}</kbd>
            </WorkspaceButton>
          </div>
        </footer>
      </div>
    </WorkspaceDialog>
  );
}
