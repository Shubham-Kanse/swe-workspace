import { Fragment, lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { Radio } from '@base-ui/react/radio';
import { RadioGroup } from '@base-ui/react/radio-group';
import { useReducedMotion } from 'motion/react';
import { FolderOpen, GitBranch } from 'lucide-react';
import { ChevronDown, FolderKanban as Folder, Plus, Terminal, X } from '@/components/icons';
import { Button, StatefulButton } from '@/components/motion/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/motion/dropdown-menu';
import { Input } from '@/components/motion/input';
import { MenuItemHighlight } from '@/components/motion/menu/menu-item-highlight';
import { ProviderLogo } from '@/components/provider-logo';
import { WorkspaceDialog } from '@/components/ui/workspace-dialog';
import type { AgentProvider } from './agent-session-api';
import type { ProjectFolder } from './FolderPicker';
import type { Worktree } from './RepositoryContent';
import { createWorktree } from './repository-api';

const FolderPicker = lazy(() => import('./FolderPicker'));

interface RepoWorktrees {
  repo: ProjectFolder;
  worktrees: Worktree[];
}

export default function SessionLauncher({ providers, repositories = [], cwd, onLaunch, onClose }: {
  providers: AgentProvider[]; repositories?: ProjectFolder[]; cwd: string; onLaunch: (provider: string, cwd: string) => Promise<void>; onClose: () => void;
}) {
  const reduce = useReducedMotion() ?? false;
  const [provider, setProvider] = useState(providers[0]?.id ?? '');
  const [directory, setDirectory] = useState(cwd);
  const [repoWorktrees, setRepoWorktrees] = useState<RepoWorktrees[]>([]);
  const [worktreeMenuOpen, setWorktreeMenuOpen] = useState(false);
  const [browsingPath, setBrowsingPath] = useState(false);
  const [creatingRepo, setCreatingRepo] = useState<ProjectFolder | null>(null);
  const [newBranch, setNewBranch] = useState('');
  const [creatingWorktree, setCreatingWorktree] = useState(false);
  const [worktreeError, setWorktreeError] = useState('');
  const [launching, setLaunching] = useState(false);
  const [error, setError] = useState('');
  const selectedProvider = providers.find((item) => item.id === provider) ?? providers[0];

  useEffect(() => {
    if (!repositories.length) {
      setRepoWorktrees([]);
      return;
    }
    const controller = new AbortController();
    Promise.all(
      repositories.map(async (repo) => {
        try {
          const query = new URLSearchParams({ root: repo.path, action: 'worktrees' });
          const response = await fetch(`/api/repository?${query}`, {
            headers: { 'X-SWE-Workspace': 'repository' },
            signal: controller.signal,
          });
          if (!response.ok) return null;
          const data = (await response.json()) as { available?: boolean; worktrees?: Worktree[] };
          return data.available && data.worktrees?.length ? { repo, worktrees: data.worktrees } : null;
        } catch {
          return null;
        }
      }),
    ).then((results) => {
      if (!controller.signal.aborted) {
        setRepoWorktrees(results.filter((entry): entry is RepoWorktrees => entry !== null));
      }
    });
    return () => controller.abort();
  }, [repositories]);

  const allWorktrees = useMemo(
    () => repoWorktrees.flatMap(({ repo, worktrees }) => worktrees.map((worktree) => ({ ...worktree, repoName: repo.name }))),
    [repoWorktrees],
  );
  const matchedWorktree = allWorktrees.find((item) => item.path === directory.trim());

  async function submitNewWorktree() {
    const trimmed = newBranch.trim();
    if (!creatingRepo || !trimmed || creatingWorktree) return;
    setCreatingWorktree(true);
    setWorktreeError('');
    try {
      const worktree = await createWorktree(creatingRepo.path, trimmed);
      setRepoWorktrees((previous) =>
        previous.map((entry) =>
          entry.repo.path === creatingRepo.path
            ? { ...entry, worktrees: [...entry.worktrees.filter((item) => item.path !== worktree.path), worktree] }
            : entry,
        ),
      );
      setDirectory(worktree.path);
      setCreatingRepo(null);
      setNewBranch('');
    } catch (problem) {
      setWorktreeError(problem instanceof Error ? problem.message : 'Could not create worktree.');
    } finally {
      setCreatingWorktree(false);
    }
  }

  function startNewWorktree(repo: ProjectFolder) {
    setWorktreeMenuOpen(false);
    setCreatingRepo(repo);
    setNewBranch('');
    setWorktreeError('');
  }

  async function launch() {
    if (!selectedProvider || launching || creatingWorktree) return;
    setLaunching(true);
    setError('');
    try { await onLaunch(selectedProvider.id, directory.trim()); }
    catch (error) { setError(error instanceof Error ? error.message : 'Could not start session.'); setLaunching(false); }
  }
  return (
    <>
      <WorkspaceDialog className="session-launcher" aria-labelledby="session-launcher-title" onClose={onClose} dismissible={!launching && !worktreeMenuOpen && !browsingPath}>
        <form className="folder-dialog-content" onSubmit={(event) => { event.preventDefault(); void launch(); }}>
          <header className="folder-dialog-header">
            <div className="folder-dialog-title">
              <Terminal size={19} />
              <h2 id="session-launcher-title">New agent session</h2>
            </div>
            <Button type="button" variant="ghost" size="icon" title="Close" aria-label="Close session launcher" disabled={launching} onClick={onClose}>
              <X size={17} />
            </Button>
          </header>
          <RadioGroup className="session-provider-list" aria-label="Installed CLI agents" value={selectedProvider?.id ?? ''}
            onValueChange={(value) => setProvider(String(value))} disabled={launching}>
            {providers.length ? providers.map((item) => {
              const selected = selectedProvider?.id === item.id;
              return (
                <Radio.Root key={item.id} value={item.id} className="session-provider">
                  {selected && <MenuItemHighlight layoutId="session-provider-highlight" reduce={reduce} />}
                  <ProviderLogo provider={item.id} size={16} />
                  <span>{item.label}</span>
                </Radio.Root>
              );
            }) : <p className="view-empty">No CLI agents detected</p>}
          </RadioGroup>
          <div className="session-directory-header">
            <label htmlFor="session-cwd" className="session-directory-label">Working directory</label>
            {allWorktrees.length > 0 && (
              <DropdownMenu open={worktreeMenuOpen} onOpenChange={setWorktreeMenuOpen}>
                <DropdownMenuTrigger disabled={launching}>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-6 max-w-48 gap-1.5 rounded-md px-2 text-xs text-muted-foreground hover:text-foreground"
                    disabled={launching}
                  >
                    <GitBranch size={12} aria-hidden className="shrink-0" />
                    <span className="truncate">{matchedWorktree ? `${matchedWorktree.repoName} · ${matchedWorktree.branch}` : 'Worktrees'}</span>
                    <ChevronDown size={13} aria-hidden className="shrink-0" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent side="bottom" align="end" sideOffset={6} className="max-h-64 w-64">
                  <DropdownMenuRadioGroup
                    value={matchedWorktree?.path ?? ''}
                    onValueChange={(nextPath) => {
                      setDirectory(nextPath);
                      setCreatingRepo(null);
                      setWorktreeMenuOpen(false);
                    }}
                  >
                    {repoWorktrees.map(({ repo, worktrees }, index) => (
                      <Fragment key={repo.path}>
                        {index > 0 && <DropdownMenuSeparator />}
                        <DropdownMenuLabel>{repo.name}</DropdownMenuLabel>
                        {worktrees.map((worktree) => (
                          <DropdownMenuRadioItem
                            key={worktree.path}
                            value={worktree.path}
                            closeOnSelect
                            textValue={`${repo.name} ${worktree.branch}`}
                          >
                            <GitBranch size={13} aria-hidden className="shrink-0 text-muted-foreground" />
                            <span className="min-w-0 truncate">{worktree.branch}</span>
                          </DropdownMenuRadioItem>
                        ))}
                      </Fragment>
                    ))}
                  </DropdownMenuRadioGroup>
                  <DropdownMenuSeparator />
                  {repoWorktrees.length === 1 ? (
                    <DropdownMenuItem onSelect={() => startNewWorktree(repoWorktrees[0].repo)}>
                      <Plus size={13} aria-hidden className="shrink-0 text-muted-foreground" />
                      <span>New worktree…</span>
                    </DropdownMenuItem>
                  ) : (
                    <DropdownMenuSub>
                      <DropdownMenuSubTrigger>
                        <Plus size={13} aria-hidden className="shrink-0 text-muted-foreground" />
                        <span>New worktree</span>
                      </DropdownMenuSubTrigger>
                      <DropdownMenuSubContent className="w-48">
                        {repoWorktrees.map(({ repo }) => (
                          <DropdownMenuItem key={repo.path} onSelect={() => startNewWorktree(repo)}>
                            <Folder size={13} aria-hidden className="shrink-0 text-muted-foreground" />
                            <span className="min-w-0 truncate">{repo.name}</span>
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuSubContent>
                    </DropdownMenuSub>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
          {creatingRepo ? (
            <div className="session-worktree-creator">
              <div className="session-directory-field">
                <GitBranch size={15} strokeWidth={1.75} aria-hidden />
                <Input
                  className="folder-beui-input"
                  classNames={{ field: 'folder-beui-field', input: 'session-directory-input' }}
                  aria-label={`New worktree branch in ${creatingRepo.name}`}
                  placeholder={`New branch in ${creatingRepo.name}…`}
                  value={newBranch}
                  spellCheck={false}
                  autoComplete="off"
                  disabled={creatingWorktree}
                  autoFocus
                  onChange={setNewBranch}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                      event.preventDefault();
                      event.stopPropagation();
                      void submitNewWorktree();
                    } else if (event.key === 'Escape') {
                      event.preventDefault();
                      event.stopPropagation();
                      if (!creatingWorktree) {
                        setCreatingRepo(null);
                        setWorktreeError('');
                      }
                    }
                  }}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-xs"
                  disabled={creatingWorktree}
                  onClick={() => { setCreatingRepo(null); setWorktreeError(''); }}
                >
                  Cancel
                </Button>
                <StatefulButton
                  type="button"
                  size="sm"
                  className="h-7 px-2.5 text-xs"
                  state={creatingWorktree ? 'loading' : 'idle'}
                  loadingText="Creating…"
                  disabled={!newBranch.trim()}
                  onClick={() => void submitNewWorktree()}
                >
                  Create
                </StatefulButton>
              </div>
              {worktreeError && <p className="session-error" role="alert">{worktreeError}</p>}
            </div>
          ) : (
            <div className="session-directory-field">
              <Folder size={15} strokeWidth={1.75} aria-hidden />
              <Input
                id="session-cwd"
                className="folder-beui-input"
                classNames={{ field: 'folder-beui-field', input: 'session-directory-input' }}
                value={directory}
                placeholder="/path/to/repository"
                spellCheck={false}
                autoComplete="off"
                disabled={launching}
                onChange={setDirectory}
              />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-7 shrink-0 text-muted-foreground hover:text-foreground"
                title="Browse folders"
                aria-label="Browse folders"
                disabled={launching}
                onClick={() => setBrowsingPath(true)}
              >
                <FolderOpen size={15} strokeWidth={1.75} />
              </Button>
            </div>
          )}
          {error && <p className="session-error" role="alert">{error}</p>}
          <footer className="folder-dialog-footer session-launcher-footer">
            <Button type="button" variant="ghost" size="sm" className="h-9 px-3 text-[13px]" disabled={launching} onClick={onClose}>
              Cancel
            </Button>
            <StatefulButton
              type="submit"
              size="sm"
              className="h-9 px-3.5 text-[13px]"
              state={launching ? 'loading' : 'idle'}
              loadingText="Starting…"
              icon={<Plus size={14} />}
              disabled={!selectedProvider || !directory.trim() || Boolean(creatingRepo)}
            >
              Start session
            </StatefulButton>
          </footer>
        </form>
      </WorkspaceDialog>
      {browsingPath && (
        <Suspense>
          <FolderPicker
            initialPath={directory}
            title="Choose working directory"
            actionLabel="Use folder"
            stacked
            onClose={() => setBrowsingPath(false)}
            onSelect={(folder) => {
              setDirectory(folder.path);
              setBrowsingPath(false);
            }}
          />
        </Suspense>
      )}
    </>
  );
}
