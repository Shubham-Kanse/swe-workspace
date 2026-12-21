import { useState } from 'react';
import { GitBranch, RefreshCw, Waypoints } from 'lucide-react';
import { ChevronDown, ChevronRight, FolderKanban as Folder, Plus, X } from '@/components/icons';
import { Input } from '@/components/motion/input';
import { Loader } from '@/components/motion/loader';
import { WorkspaceButton } from '@/components/ui/workspace-button';
import type { ProjectFolder } from './FolderPicker';
import type { Worktree } from './RepositoryContent';
import SourceTree, { type TreeContextAction } from './SourceTree';
import { createWorktree, useRepository } from './repository-api';
import type { FileTab } from './workspace';

interface WorktreesResult {
  available: boolean;
  message?: string;
  worktrees?: Worktree[];
}

function WorktreeList({
  repo,
  activePath,
  activeFile,
  onSelect,
  onFile,
  onTreeAction,
}: {
  repo: ProjectFolder;
  activePath: string | null;
  activeFile: string | null;
  onSelect: (worktree: Worktree, isLocal?: boolean) => void;
  onFile: (folder: ProjectFolder, file: FileTab) => void;
  onTreeAction?: (folder: ProjectFolder, action: TreeContextAction) => void;
}) {
  const { data, error, refresh } = useRepository<WorktreesResult>(repo.path, 'worktrees');
  const [expandedTrees, setExpandedTrees] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);
  const [branch, setBranch] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [createError, setCreateError] = useState('');

  async function submit() {
    const trimmed = branch.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    setCreateError('');
    try {
      const worktree = await createWorktree(repo.path, trimmed);
      setBranch('');
      setCreating(false);
      setExpandedTrees((previous) => (previous.includes(worktree.path) ? previous : [...previous, worktree.path]));
      refresh();
      onSelect(worktree);
    } catch (problem) {
      setCreateError(problem instanceof Error ? problem.message : 'Could not create worktree.');
    } finally {
      setSubmitting(false);
    }
  }

  function cancelCreate() {
    if (submitting) return;
    setCreating(false);
    setBranch('');
    setCreateError('');
  }

  function toggleWorktree(worktree: Worktree, isLocal = false) {
    const isExpanded = expandedTrees.includes(worktree.path);
    if (activePath !== worktree.path) {
      if (!isExpanded) setExpandedTrees((previous) => [...previous, worktree.path]);
      onSelect(worktree, isLocal);
      return;
    }
    setExpandedTrees((previous) =>
      isExpanded ? previous.filter((path) => path !== worktree.path) : [...previous, worktree.path],
    );
  }

  if (!data) {
    return (
      <div className="tree-status" style={{ paddingLeft: 52 }}>
        {error ? (
          <>
            <span>Unavailable</span>
            <WorkspaceButton
              className="btn-icon"
              title="Retry worktrees"
              aria-label="Retry worktrees"
              onClick={refresh}
            >
              <RefreshCw size={13} />
            </WorkspaceButton>
          </>
        ) : (
          <Loader variant="comet" size={12} label="Loading worktrees" />
        )}
      </div>
    );
  }

  const isGit = data.available;
  const items: (Worktree & { isLocal?: boolean })[] = isGit
    ? (data.worktrees ?? [])
    : [{ name: repo.name, path: repo.path, branch: 'local', isLocal: true }];

  return (
    <div className="worktree-dropdown" role="group" aria-label="Repository worktrees">
      {items.map((worktree) => {
        const treeOpen = expandedTrees.includes(worktree.path);
        const isCurrent = activePath === worktree.path;
        const folder: ProjectFolder = worktree.isLocal
          ? repo
          : { name: worktree.name, path: worktree.path, displayPath: worktree.path };
        return (
          <div key={worktree.path}>
            <WorkspaceButton
              title={worktree.path}
              aria-expanded={treeOpen}
              className={`tree-row worktree-tree-row${isCurrent && (!treeOpen || activeFile === null) ? ' active' : ''}`}
              onClick={() => toggleWorktree(worktree, worktree.isLocal)}
            >
              {treeOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              {worktree.isLocal ? <Folder size={13} strokeWidth={1.75} /> : <GitBranch size={13} strokeWidth={1.75} />}
              <span>{worktree.branch}</span>
            </WorkspaceButton>
            {treeOpen && (
              <SourceTree
                key={worktree.path}
                root={worktree.path}
                activeFile={isCurrent ? activeFile : null}
                indent={10}
                onFile={(file) => onFile(folder, file)}
                onContextAction={(action) => onTreeAction?.(folder, action)}
              />
            )}
          </div>
        );
      })}
      {isGit && (creating ? (
        <div className="worktree-create-box">
          <form
            className="worktree-create-form"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <GitBranch size={13} strokeWidth={1.75} />
            <Input
              className="folder-beui-input"
              classNames={{ field: 'folder-beui-field', input: 'worktree-create-input' }}
              aria-label="New worktree branch name"
              placeholder="Branch name…"
              value={branch}
              spellCheck={false}
              autoComplete="off"
              disabled={submitting}
              autoFocus
              onChange={setBranch}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  cancelCreate();
                }
              }}
            />
            {submitting ? (
              <Loader variant="comet" size={12} label="Creating worktree" className="shrink-0" />
            ) : (
              <WorkspaceButton
                type="button"
                className="worktree-create-cancel"
                title="Cancel"
                aria-label="Cancel new worktree"
                onClick={cancelCreate}
              >
                <X size={12} />
              </WorkspaceButton>
            )}
          </form>
          {createError && (
            <p className="worktree-create-error" role="alert">
              {createError}
            </p>
          )}
        </div>
      ) : (
        <WorkspaceButton
          className="tree-row worktree-create-row"
          onClick={() => {
            setCreating(true);
            setCreateError('');
          }}
        >
          <Plus size={13} strokeWidth={1.75} />
          <span>New worktree</span>
        </WorkspaceButton>
      ))}
    </div>
  );
}

export default function WorktreeNav({
  repo,
  activePath,
  activeFile,
  expanded,
  onToggle,
  onSelect,
  onFile,
  onTreeAction,
}: {
  repo: ProjectFolder;
  activePath: string | null;
  activeFile: string | null;
  expanded: boolean;
  onToggle: () => void;
  onSelect: (worktree: Worktree, isLocal?: boolean) => void;
  onFile: (folder: ProjectFolder, file: FileTab) => void;
  onTreeAction?: (folder: ProjectFolder, action: TreeContextAction) => void;
}) {
  return (
    <div>
      <WorkspaceButton
        className="nav-item repo-child repo-source-button"
        aria-expanded={expanded}
        onClick={onToggle}
      >
        {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        <Waypoints size={15} strokeWidth={1.75} />
        <span>Worktrees</span>
      </WorkspaceButton>
      {expanded && (
        <WorktreeList
          repo={repo}
          activePath={activePath}
          activeFile={activeFile}
          onSelect={onSelect}
          onFile={onFile}
          onTreeAction={onTreeAction}
        />
      )}
    </div>
  );
}
