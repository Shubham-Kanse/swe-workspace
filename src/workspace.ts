import {
  BookOpen,
  Braces,
  Code2,
  FileText,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  KeyRound,
  ListChecks,
  Plug,
  ScrollText,
  Settings,
  Waypoints,
} from 'lucide-react';
import type { ProjectFolder } from './FolderPicker';

export const repositoryViews = [
  { id: 'source', label: 'Source', icon: Code2 },
  { id: 'changes', label: 'Changes', icon: GitBranch },
  { id: 'commits', label: 'Commits', icon: GitCommitHorizontal },
  { id: 'pull-requests', label: 'Pull requests', icon: GitPullRequest },
  { id: 'worktrees', label: 'Worktrees', icon: Waypoints },
] as const;
export type RepositoryView = (typeof repositoryViews)[number]['id'];

export const agentSections = [
  { id: 'skills', label: 'Skills', icon: BookOpen },
  { id: 'mcp', label: 'MCP', icon: Plug },
  { id: 'accounts', label: 'Accounts', icon: KeyRound },
  { id: 'instructions', label: 'Instructions', icon: FileText },
  { id: 'hooks', label: 'Hooks', icon: Braces },
  { id: 'rules', label: 'Rules', icon: ListChecks },
  { id: 'settings', label: 'Settings', icon: Settings },
] as const;
export type AgentSection = (typeof agentSections)[number]['id'];

export const agentSetupIcon = ScrollText;
export interface FileTab {
  name: string;
  path: string;
}
export interface RepositoryTab {
  type: 'repository';
  id: string;
  repositoryPath: string;
  folder: ProjectFolder;
  label: string;
  view: RepositoryView;
  files: FileTab[];
  activeFile: string | null;
}
export interface AgentTab {
  type: 'agents';
  id: 'agents';
  section: AgentSection;
}
export type MainTab = RepositoryTab | AgentTab;
export interface WorkspaceState {
  repositories: ProjectFolder[];
  tabs: MainTab[];
  activeId: string | null;
}

export const workspaceKey = 'swe-workspace-v1';
export const emptyWorkspace: WorkspaceState = { repositories: [], tabs: [], activeId: null };

export function loadWorkspace(): WorkspaceState {
  try {
    const saved = JSON.parse(localStorage.getItem(workspaceKey) ?? 'null') as WorkspaceState | null;
    if (saved && Array.isArray(saved.repositories) && Array.isArray(saved.tabs)) return saved;
  } catch {
    /* An empty workspace is available when storage is disabled. */
  }
  return emptyWorkspace;
}

export function makeRepositoryTab(
  folder: ProjectFolder,
  repositoryPath = folder.path,
  label = folder.name,
): RepositoryTab {
  return {
    type: 'repository',
    id: folder.path,
    repositoryPath,
    folder,
    label,
    view: 'source',
    files: [],
    activeFile: null,
  };
}
