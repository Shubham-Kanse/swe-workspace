import { lazy, Suspense, useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  GitBranch,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { ChevronDown, FileText, Plus, X } from '@/components/icons';
import { AnimatedBadge } from '@/components/motion/animated-badge';
import { Button, StatefulButton } from '@/components/motion/button';
import {
  CARD_TARGET_CLASS,
  Card,
  CardAction,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/motion/card';
import { Checkbox } from '@/components/motion/checkbox';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/motion/dropdown-menu';
import { WorkspaceInput as Input, WorkspaceTextarea } from '@/components/ui/workspace-input';
import { Loader } from '@/components/motion/loader';
import { Switch } from '@/components/motion/switch';
import { ProviderLogo } from '@/components/provider-logo';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { WorkspaceButton } from '@/components/ui/workspace-button';
import { useScrollMemory } from '@/lib/hooks/use-scroll-memory';
import { WorkspaceDialog } from '@/components/ui/workspace-dialog';
import { CodeViewTabs } from '@/components/ui/code-view-tabs';
import { cn } from '@/lib/utils';
import type { AgentProvider } from './agent-session-api';
import {
  createManualSkill,
  importGithubSkills,
  inspectGithubSkills,
  listInstalledSkills,
  removeInstalledSkill,
  saveInstalledSkill,
  toggleInstalledSkill,
} from './agent-skills-api';
import type {
  DiscoveredGithubSkill,
  GithubInspectResult,
  InstalledSkill,
  SkillTarget,
} from './agent-skills-api';
import { agentSections } from './workspace';
import type { AgentSection } from './workspace';
import AccountsSetup from './AccountsSetup';
import AgentSettingsSetup from './AgentSettingsSetup';
import McpSetup from './McpSetup';

const MarkdownView = lazy(() => import('./MarkdownView'));

interface SetupItem {
  id: string;
  title: string;
  content: string;
  section: AgentSection;
}

const storageKey = 'swe-agent-setup-v1';
const skillSessionPrefix = 'Skill creator · ';

const skillAgents: {
  id: 'codex' | 'claude' | 'kiro';
  label: string;
  prompt: (projectPath?: string) => string;
}[] = [
  {
    id: 'codex',
    label: 'Codex',
    prompt: (projectPath) =>
      `Use $skill-creator to help me create a new Codex skill. First ask me what workflow or capability the skill should teach and whether to save it globally (~/.codex/skills or ~/.agents/skills)${projectPath ? ` or in this project (${projectPath}/.codex/skills or .agents/skills)` : ''}, then draft and write SKILL.md and any supporting scripts or references.`,
  },
  {
    id: 'claude',
    label: 'Claude Code',
    prompt: (projectPath) =>
      `Help me create a new Claude Code skill (a folder containing SKILL.md with YAML frontmatter \`name\` and \`description\`, plus optional scripts/ or references/). Ask me what workflow or expertise the skill should cover and whether to save it globally (~/.claude/skills/<skill-name>/SKILL.md)${projectPath ? ` or in this project (${projectPath}/.claude/skills/<skill-name>/SKILL.md)` : ''}, then create the files step by step.`,
  },
  {
    id: 'kiro',
    label: 'Kiro',
    prompt: (projectPath) =>
      `Help me create a new Kiro Agent Skill (a folder containing SKILL.md with YAML frontmatter \`name\` and \`description\`, plus optional scripts/, references/, or assets/). Ask me what procedure or workflow the skill should package and whether to save it globally (~/.kiro/skills/<skill-name>/SKILL.md)${projectPath ? ` or in this workspace (${projectPath}/.kiro/skills/<skill-name>/SKILL.md)` : ''}, then create the files step by step.`,
  },
];

const targetChoices: { id: SkillTarget; label: string; hint: string }[] = [
  { id: 'agents', label: 'Shared', hint: '.agents/skills' },
  { id: 'claude', label: 'Claude Code', hint: '.claude/skills' },
  { id: 'codex', label: 'Codex', hint: '.codex/skills' },
  { id: 'kiro', label: 'Kiro', hint: '.kiro/skills' },
];

function loadItems(): SetupItem[] {
  try {
    const items = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
    return Array.isArray(items) ? items : [];
  } catch {
    return [];
  }
}

function DiscoveredSkillCard({
  skill,
  checked,
  onToggle,
}: {
  skill: DiscoveredGithubSkill;
  checked: boolean;
  onToggle: () => void;
}) {
  const descriptionId = useId();
  const detail = skill.description || (skill.relPath !== '.' ? skill.relPath : '');
  return (
    <Card variant="muted" size="compact" interactive selected={checked} className="gap-1.5 py-2.5">
      <CardHeader>
        <CardTitle className="text-[13px]">{skill.name}</CardTitle>
        {detail && (
          <CardDescription id={descriptionId} className="line-clamp-2 text-xs">
            {detail}
          </CardDescription>
        )}
        <CardAction>
          <Checkbox
            checked={checked}
            onCheckedChange={onToggle}
            aria-label={skill.name}
            aria-describedby={detail ? descriptionId : undefined}
            className={CARD_TARGET_CLASS}
          />
        </CardAction>
      </CardHeader>
    </Card>
  );
}

function GithubImportDialog({
  projectPath,
  onClose,
  onImported,
}: {
  projectPath?: string;
  onClose: () => void;
  onImported: (skills: InstalledSkill[]) => void;
}) {
  const [source, setSource] = useState('');
  const [inspecting, setInspecting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState('');
  const [discovered, setDiscovered] = useState<GithubInspectResult | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [targets, setTargets] = useState<SkillTarget[]>(['agents']);
  const [scope, setScope] = useState<'global' | 'project'>('global');

  const busy = inspecting || importing;

  async function handleInspect() {
    if (!source.trim() || busy) return;
    setInspecting(true);
    setError('');
    try {
      const result = await inspectGithubSkills(source);
      setDiscovered(result);
      setSelected(result.skills.map((skill) => skill.relPath));
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Could not fetch GitHub repository.');
    } finally {
      setInspecting(false);
    }
  }

  async function handleImport() {
    if (!discovered || !selected.length || !targets.length || busy) return;
    setImporting(true);
    setError('');
    try {
      const result = await importGithubSkills(discovered.importId, selected, targets, scope, projectPath);
      onImported(result.skills);
      onClose();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Could not import selected skills.');
    } finally {
      setImporting(false);
    }
  }

  function toggleSkill(relPath: string) {
    setSelected((previous) =>
      previous.includes(relPath) ? previous.filter((item) => item !== relPath) : [...previous, relPath],
    );
  }

  function toggleTarget(target: SkillTarget) {
    setTargets((previous) =>
      previous.includes(target)
        ? previous.length > 1
          ? previous.filter((item) => item !== target)
          : previous
        : [...previous, target],
    );
  }

  return (
    <WorkspaceDialog
      className="skill-import-dialog"
      aria-labelledby="github-import-title"
      dismissible={!busy}
      onClose={onClose}
    >
      <div className="folder-dialog-content">
        <header className="folder-dialog-header">
          <div className="folder-dialog-title">
            <GitBranch size={18} />
            <h2 id="github-import-title">Import skill from GitHub</h2>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            title="Close"
            aria-label="Close GitHub import"
            disabled={busy}
            onClick={onClose}
          >
            <X size={17} />
          </Button>
        </header>

        <form
          className="skill-import-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (!discovered) void handleInspect();
            else void handleImport();
          }}
        >
          <div className="skill-import-source-row">
            <div className="session-directory-field skill-import-field">
              <GitBranch size={15} strokeWidth={1.75} aria-hidden />
              <Input
                className="folder-beui-input"
                classNames={{ field: 'folder-beui-field', input: 'session-directory-input' }}
                aria-label="GitHub repository or skill URL"
                placeholder="owner/repo or https://github.com/owner/repo/tree/main/skills/..."
                value={source}
                spellCheck={false}
                autoComplete="off"
                autoFocus
                disabled={busy}
                onChange={(next) => {
                  setSource(next);
                  if (discovered) setDiscovered(null);
                }}
              />
            </div>
            <StatefulButton
              type="button"
              size="sm"
              className="h-10 px-4 text-[13px]"
              state={inspecting ? 'loading' : 'idle'}
              loadingText="Fetching…"
              disabled={!source.trim() || importing}
              onClick={() => void handleInspect()}
            >
              Fetch
            </StatefulButton>
          </div>
          <p className="skill-import-hint">
            Supports <code>owner/repo</code>, GitHub repo URLs, or direct <code>/tree/branch/path</code> skill links.
          </p>

          {discovered && (
            <div className="skill-import-results">
              <div className="skill-import-section-header">
                <span>
                  Found {discovered.skills.length} skill{discovered.skills.length === 1 ? '' : 's'} in{' '}
                  <strong>{discovered.repo}</strong>
                </span>
                {discovered.skills.length > 1 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-6 px-2 text-[11px]"
                    onClick={() =>
                      setSelected(
                        selected.length === discovered.skills.length
                          ? []
                          : discovered.skills.map((skill) => skill.relPath),
                      )
                    }
                  >
                    {selected.length === discovered.skills.length ? 'Clear' : 'Select all'}
                  </Button>
                )}
              </div>
              <div className="skill-import-list">
                {discovered.skills.map((skill) => (
                  <DiscoveredSkillCard
                    key={skill.relPath}
                    skill={skill}
                    checked={selected.includes(skill.relPath)}
                    onToggle={() => toggleSkill(skill.relPath)}
                  />
                ))}
              </div>

              <div className="skill-import-targets">
                <span className="skill-import-targets-label">Install to</span>
                <div className="skill-import-target-pills">
                  {targetChoices.map((choice) => {
                    const active = targets.includes(choice.id);
                    return (
                      <Button
                        key={choice.id}
                        type="button"
                        variant={active ? 'primary' : 'ghost'}
                        size="sm"
                        className="h-7 px-2.5 text-[11px]"
                        title={choice.hint}
                        onClick={() => toggleTarget(choice.id)}
                      >
                        {choice.label}
                      </Button>
                    );
                  })}
                </div>
                {projectPath && (
                  <div className="skill-import-scope">
                    <Button
                      type="button"
                      variant={scope === 'global' ? 'primary' : 'ghost'}
                      size="sm"
                      className="h-7 px-2.5 text-[11px]"
                      onClick={() => setScope('global')}
                    >
                      Global (~/)
                    </Button>
                    <Button
                      type="button"
                      variant={scope === 'project' ? 'primary' : 'ghost'}
                      size="sm"
                      className="h-7 px-2.5 text-[11px]"
                      onClick={() => setScope('project')}
                    >
                      Project
                    </Button>
                  </div>
                )}
              </div>
            </div>
          )}

          {error && <p className="session-error" role="alert">{error}</p>}

          <footer className="folder-dialog-footer session-launcher-footer">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-9 px-3 text-[13px]"
              disabled={busy}
              onClick={onClose}
            >
              Cancel
            </Button>
            <StatefulButton
              type="submit"
              size="sm"
              className="h-9 px-4 text-[13px]"
              state={importing ? 'loading' : 'idle'}
              loadingText="Importing…"
              disabled={!discovered || !selected.length || !targets.length || inspecting}
            >
              {selected.length > 1 ? `Import ${selected.length} skills` : 'Import skill'}
            </StatefulButton>
          </footer>
        </form>
      </div>
    </WorkspaceDialog>
  );
}

export default function AgentSetup({
  section,
  providers = [],
  projectPath,
  onCreateSkillSession,
  onOpenAccounts,
}: {
  section: AgentSection;
  providers?: AgentProvider[];
  projectPath?: string;
  onCreateSkillSession?: (provider: string, name: string, initialPrompt: string) => Promise<void>;
  onOpenAccounts?: () => void;
}) {
  const [items, setItems] = useState(loadItems);
  const [draft, setDraft] = useState<SetupItem | null>(null);
  const [skills, setSkills] = useState<InstalledSkill[]>([]);
  const [skillsLoading, setSkillsLoading] = useState(false);
  const [skillsError, setSkillsError] = useState('');
  const [editingSkill, setEditingSkill] = useState<InstalledSkill | null>(null);
  const [skillDraftContent, setSkillDraftContent] = useState('');
  const [skillPreview, setSkillPreview] = useState(false);
  const [savingSkill, setSavingSkill] = useState(false);
  const [confirmingDeleteSkill, setConfirmingDeleteSkill] = useState(false);
  const [confirmingDeleteDraft, setConfirmingDeleteDraft] = useState(false);
  const [removingSkill, setRemovingSkill] = useState(false);
  const [removeSkillError, setRemoveSkillError] = useState('');
  const [togglingIds, setTogglingIds] = useState<Record<string, boolean>>({});
  const [githubOpen, setGithubOpen] = useState(false);
  const [launchingAgent, setLaunchingAgent] = useState<string | null>(null);
  const [sessionError, setSessionError] = useState('');

  const label = agentSections.find((item) => item.id === section)!.label;
  const visible = items.filter((item) => item.section === section);
  const isSkills = section === 'skills';
  const scrollRef = useRef<HTMLDivElement>(null);
  useScrollMemory(
    scrollRef,
    section === 'accounts' || section === 'mcp' || section === 'settings'
      ? undefined
      : `swe-agent-setup-scroll-${section}-${projectPath ?? 'global'}`,
  );

  const refreshSkills = useCallback(async () => {
    if (!isSkills) return;
    setSkillsLoading(true);
    setSkillsError('');
    try {
      setSkills(await listInstalledSkills(projectPath));
    } catch (problem) {
      setSkillsError(problem instanceof Error ? problem.message : 'Could not load installed skills.');
    } finally {
      setSkillsLoading(false);
    }
  }, [isSkills, projectPath]);

  useEffect(() => {
    setDraft(null);
    setEditingSkill(null);
    setConfirmingDeleteSkill(false);
    setConfirmingDeleteDraft(false);
    setSessionError('');
    if (isSkills) void refreshSkills();
  }, [isSkills, refreshSkills, section]);

  async function saveManual() {
    if (!draft || !draft.title.trim()) return;
    if (isSkills) {
      setSavingSkill(true);
      setSkillsError('');
      try {
        const updated = await createManualSkill(
          draft.title.trim(),
          draft.content,
          'agents',
          projectPath ? 'project' : 'global',
          projectPath,
        );
        setSkills(updated);
        setDraft(null);
      } catch (problem) {
        setSkillsError(problem instanceof Error ? problem.message : 'Could not save skill.');
      } finally {
        setSavingSkill(false);
      }
      return;
    }

    const next = [
      ...items.filter((item) => item.id !== draft.id),
      { ...draft, title: draft.title.trim() },
    ];
    setItems(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      /* The current session retains the setup. */
    }
    setDraft(null);
  }

  async function saveExistingSkill() {
    if (!editingSkill || savingSkill) return;
    setSavingSkill(true);
    setSkillsError('');
    try {
      const updated = await saveInstalledSkill(editingSkill.path, skillDraftContent, projectPath);
      setSkills(updated);
      setEditingSkill(null);
    } catch (problem) {
      setSkillsError(problem instanceof Error ? problem.message : 'Could not save SKILL.md.');
    } finally {
      setSavingSkill(false);
    }
  }

  async function deleteExistingSkill() {
    if (!editingSkill || removingSkill) return;
    setRemovingSkill(true);
    setRemoveSkillError('');
    try {
      const updated = await removeInstalledSkill(editingSkill.path, projectPath);
      setSkills(updated);
      setConfirmingDeleteSkill(false);
      setEditingSkill(null);
    } catch (problem) {
      setRemoveSkillError(problem instanceof Error ? problem.message : 'Could not remove skill.');
    } finally {
      setRemovingSkill(false);
    }
  }

  function deleteLocalDraft() {
    if (!draft) return;
    const next = items.filter((item) => item.id !== draft.id);
    setItems(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      /* Storage is optional. */
    }
    setConfirmingDeleteDraft(false);
    setDraft(null);
  }

  async function toggleSkill(skill: InstalledSkill, enabled: boolean) {
    if (togglingIds[skill.id]) return;
    setSkillsError('');
    setTogglingIds((prev) => ({ ...prev, [skill.id]: true }));
    setSkills((prev) => prev.map((item) => (item.id === skill.id ? { ...item, enabled } : item)));
    try {
      const updated = await toggleInstalledSkill(skill.path, enabled, projectPath);
      setSkills(updated);
    } catch (problem) {
      setSkills((prev) => prev.map((item) => (item.id === skill.id ? { ...item, enabled: skill.enabled } : item)));
      setSkillsError(problem instanceof Error ? problem.message : `Could not update ${skill.name}.`);
    } finally {
      setTogglingIds((prev) => {
        const next = { ...prev };
        delete next[skill.id];
        return next;
      });
    }
  }

  async function startAgentSkillSession(agentId: 'codex' | 'claude' | 'kiro') {
    const config = skillAgents.find((item) => item.id === agentId);
    if (!config || !onCreateSkillSession || launchingAgent) return;
    setLaunchingAgent(agentId);
    setSessionError('');
    try {
      await onCreateSkillSession(agentId, `${skillSessionPrefix}${config.label}`, config.prompt(projectPath));
    } catch (problem) {
      setSessionError(problem instanceof Error ? problem.message : `Could not start ${config.label} skill session.`);
    } finally {
      setLaunchingAgent(null);
    }
  }

  function openSkillEditor(skill: InstalledSkill) {
    setDraft(null);
    setEditingSkill(skill);
    setSkillDraftContent(skill.content);
    setSkillPreview(false);
  }

  function startManualDraft() {
    setEditingSkill(null);
    setDraft({
      id: crypto.randomUUID(),
      title: '',
      content: isSkills
        ? '---\nname: my-skill\ndescription: Describe when an agent should use this skill.\n---\n\n# Instructions\n'
        : '',
      section,
    });
  }

  if (section === 'mcp') {
    return (
      <McpSetup
        providers={providers}
        projectPath={projectPath}
        onCreateAgentSession={onCreateSkillSession}
      />
    );
  }

  if (section === 'accounts') {
    return <AccountsSetup />;
  }

  if (section === 'settings') {
    return <AgentSettingsSetup onOpenAccounts={onOpenAccounts} />;
  }

  return (
    <div className="content-view">
      <header className="content-heading">
        <div>
          <h2>{label}</h2>
          <p>{isSkills ? 'Create with an agent, import from GitHub, or add manually' : 'Shared, agent-agnostic configuration'}</p>
        </div>
        <div className="setup-header-actions">
          {isSkills && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-8 rounded-full"
              title="Refresh skills"
              aria-label="Refresh skills"
              disabled={skillsLoading}
              onClick={() => void refreshSkills()}
            >
              <RefreshCw size={14} className={skillsLoading ? 'folder-loading' : ''} />
            </Button>
          )}
          {isSkills ? (
            <DropdownMenu>
              <DropdownMenuTrigger disabled={Boolean(launchingAgent)}>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="h-8 gap-1.5 border-0 bg-muted px-3.5 text-[13px] font-medium"
                  disabled={Boolean(launchingAgent)}
                >
                  <Plus size={14} />
                  <span>Add skill</span>
                  <ChevronDown size={13} />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                side="bottom"
                align="end"
                sideOffset={6}
                className="w-60 border-0 bg-popover shadow-[var(--shadow-float),0_0_0_1px_var(--border-subtle)]"
              >
                <DropdownMenuLabel>Create with agent</DropdownMenuLabel>
                {skillAgents.map((agent) => {
                  const installed = providers.some((item) => item.id === agent.id);
                  return (
                    <DropdownMenuItem
                      key={agent.id}
                      disabled={!installed || Boolean(launchingAgent)}
                      onSelect={() => void startAgentSkillSession(agent.id)}
                    >
                      <ProviderLogo provider={agent.id} size={14} />
                      <span className="min-w-0 flex-1 truncate">{agent.label}</span>
                      {!installed && <span className="text-[11px] text-muted-foreground">Not installed</span>}
                    </DropdownMenuItem>
                  );
                })}
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => setGithubOpen(true)}>
                  <GitBranch size={14} className="text-muted-foreground" />
                  <span>Import from GitHub…</span>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={startManualDraft}>
                  <FileText size={14} className="text-muted-foreground" />
                  <span>Manual input</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="h-8 border-0 bg-muted px-3.5 text-[13px] font-medium"
              onClick={startManualDraft}
            >
              <Plus size={15} /> Add
            </Button>
          )}
        </div>
      </header>

      {sessionError && <p className="session-error" role="alert">{sessionError}</p>}
      {skillsError && <p className="session-error" role="alert">{skillsError}</p>}

      {isSkills && editingSkill ? (
        <div className="setup-form skill-editor-view">
          <div className="skill-editor-bar">
            <div className="skill-editor-meta">
              <strong>{editingSkill.name}</strong>
              <span title={editingSkill.path}>{editingSkill.path}</span>
            </div>
            <div className="code-header-actions">
              <span className="code-language-badge">Markdown</span>
              <CodeViewTabs preview={skillPreview} onPreviewChange={setSkillPreview} label="Skill view mode" />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-7 text-muted-foreground hover:text-destructive"
                title="Remove skill"
                aria-label={`Remove ${editingSkill.name}`}
                disabled={removingSkill || savingSkill}
                onClick={() => {
                  setRemoveSkillError('');
                  setConfirmingDeleteSkill(true);
                }}
              >
                <Trash2 size={14} />
              </Button>
            </div>
          </div>
          {skillPreview ? (
            <div className="readme-scroll">
              <Suspense fallback={<div className="view-empty"><Loader variant="spinner" size={20} /></div>}>
                <MarkdownView
                  content={skillDraftContent}
                  root={editingSkill.path.replace(/\/SKILL\.md(?:\.disabled)?$/, '')}
                />
              </Suspense>
            </div>
          ) : (
            <WorkspaceTextarea
              id="setup-skill-content"
              rows={16}
              value={skillDraftContent}
              onChange={(event) => setSkillDraftContent(event.target.value)}
            />
          )}
          <div className="form-actions">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-9 px-3.5 text-[13px]"
              disabled={savingSkill || removingSkill}
              onClick={() => setEditingSkill(null)}
            >
              Back
            </Button>
            <StatefulButton
              type="button"
              size="sm"
              className="h-9 px-4 text-[13px]"
              state={savingSkill ? 'loading' : 'idle'}
              loadingText="Saving…"
              disabled={skillDraftContent === editingSkill.content || removingSkill}
              onClick={() => void saveExistingSkill()}
            >
              Save
            </StatefulButton>
          </div>
        </div>
      ) : draft && draft.section === section ? (
        <div className="setup-form">
          <Input
            id="setup-name"
            label="Name"
            value={draft.title}
            placeholder={`Name your ${label.toLowerCase().replace(/s$/, '')}`}
            onChange={(title) => setDraft({ ...draft, title })}
          />
          <label htmlFor="setup-content">{isSkills ? 'SKILL.md content' : 'Content'}</label>
          <WorkspaceTextarea
            id="setup-content"
            rows={12}
            value={draft.content}
            placeholder={isSkills ? 'Write skill instructions in Markdown…' : 'Add configuration or instructions…'}
            onChange={(event) => setDraft({ ...draft, content: event.target.value })}
          />
          <div className="form-actions">
            {items.some((item) => item.id === draft.id) && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="mr-auto h-9 px-3 text-[13px] text-muted-foreground hover:text-destructive"
                disabled={savingSkill}
                onClick={() => setConfirmingDeleteDraft(true)}
              >
                <Trash2 size={14} />
                <span>Delete</span>
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-9 px-3.5 text-[13px]"
              disabled={savingSkill}
              onClick={() => setDraft(null)}
            >
              Cancel
            </Button>
            <StatefulButton
              type="button"
              size="sm"
              className="h-9 px-4 text-[13px]"
              state={savingSkill ? 'loading' : 'idle'}
              loadingText="Saving…"
              disabled={!draft.title.trim()}
              onClick={() => void saveManual()}
            >
              Save
            </StatefulButton>
          </div>
        </div>
      ) : isSkills ? (
        <div ref={scrollRef} className="setup-skills-scroll">
          <section className="setup-create-strip" aria-label="Create or import skills">
            <div className="setup-create-group">
              <span className="setup-create-label">Create with agent</span>
              <div className="setup-create-buttons">
                {skillAgents.map((agent) => {
                  const installed = providers.some((item) => item.id === agent.id);
                  const loading = launchingAgent === agent.id;
                  return (
                    <Button
                      key={agent.id}
                      type="button"
                      variant="secondary"
                      size="sm"
                      className="h-8 gap-1.5 border-0 bg-muted px-3 text-xs font-medium hover:opacity-85"
                      disabled={!installed || Boolean(launchingAgent)}
                      title={installed ? `Start a ${agent.label} skill-making session` : `${agent.label} CLI is not installed`}
                      onClick={() => void startAgentSkillSession(agent.id)}
                    >
                      {loading ? <Loader variant="spinner" size={13} /> : <ProviderLogo provider={agent.id} size={13} />}
                      <span>{agent.label}</span>
                    </Button>
                  );
                })}
              </div>
            </div>
            <div className="setup-create-group">
              <span className="setup-create-label">Import or write</span>
              <div className="setup-create-buttons">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="h-8 gap-1.5 border-0 bg-muted px-3 text-xs font-medium hover:opacity-85"
                  onClick={() => setGithubOpen(true)}
                >
                  <GitBranch size={13} />
                  <span>Import from GitHub</span>
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-8 gap-1.5 px-3 text-xs"
                  onClick={startManualDraft}
                >
                  <FileText size={13} />
                  <span>Manual input</span>
                </Button>
              </div>
            </div>
          </section>

          <section className="setup-subsection">
            <h3 className="setup-subsection-title">Installed skills</h3>
            {skillsLoading && !skills.length ? (
              <div className="view-empty">
                <Loader variant="spinner" size={20} />
                <p>Loading skills…</p>
              </div>
            ) : skills.length || visible.length ? (
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
                {skills.map((skill) => {
                  const badgeLabel = skill.scope === 'project' ? `Project · ${skill.targetLabel}` : skill.targetLabel;
                  return (
                    <Card
                      key={skill.id}
                      variant="muted"
                      size="compact"
                      className={cn('justify-between gap-2.5 py-3 transition-opacity', !skill.enabled && 'opacity-60')}
                    >
                      <CardHeader className="gap-1">
                        <CardTitle className="min-w-0 truncate text-[13px] leading-snug">
                          <WorkspaceButton
                            type="button"
                            className="max-w-full truncate text-left hover:underline underline-offset-4"
                            onClick={() => openSkillEditor(skill)}
                          >
                            {skill.name}
                          </WorkspaceButton>
                        </CardTitle>
                        {skill.description && (
                          <CardDescription className="line-clamp-1 text-xs leading-snug">
                            {skill.description}
                          </CardDescription>
                        )}
                        <CardAction>
                          <Switch
                            checked={skill.enabled}
                            disabled={Boolean(togglingIds[skill.id])}
                            onCheckedChange={(next) => void toggleSkill(skill, next)}
                            ariaLabel={`${skill.enabled ? 'Disable' : 'Enable'} ${skill.name}`}
                            className="origin-right scale-[0.76]"
                          />
                        </CardAction>
                      </CardHeader>
                      <CardFooter className="justify-between pt-0">
                        <AnimatedBadge
                          size="sm"
                          status="neutral"
                          className="border-0 bg-foreground/[0.06]"
                          showIcon={skill.target !== 'agents'}
                          icon={skill.target !== 'agents' ? <ProviderLogo provider={skill.target} size={11} /> : undefined}
                        >
                          {badgeLabel}
                        </AnimatedBadge>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-6 px-2 text-xs"
                          onClick={() => openSkillEditor(skill)}
                        >
                          Edit
                        </Button>
                      </CardFooter>
                    </Card>
                  );
                })}
                {visible.map((item) => (
                  <Card key={item.id} variant="muted" size="compact" className="justify-between gap-2.5 py-3">
                    <CardHeader className="gap-1">
                      <CardTitle className="min-w-0 truncate text-[13px] leading-snug">
                        <WorkspaceButton
                          type="button"
                          className="max-w-full truncate text-left hover:underline underline-offset-4"
                          onClick={() => setDraft(item)}
                        >
                          {item.title}
                        </WorkspaceButton>
                      </CardTitle>
                    </CardHeader>
                    <CardFooter className="justify-between pt-0">
                      <AnimatedBadge size="sm" status="neutral" className="border-0 bg-foreground/[0.06]" showIcon={false}>
                        Local
                      </AnimatedBadge>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-6 px-2 text-xs"
                        onClick={() => setDraft(item)}
                      >
                        Edit
                      </Button>
                    </CardFooter>
                  </Card>
                ))}
              </div>
            ) : (
              <div className="view-empty">
                <FileText size={24} strokeWidth={1.5} />
                <p>No skills installed yet</p>
              </div>
            )}
          </section>
        </div>
      ) : (
        <div ref={scrollRef} className="setup-skills-scroll">
          <section className="setup-subsection">
            <h3 className="setup-subsection-title">Saved {label.toLowerCase()}</h3>
            {visible.length ? (
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
                {visible.map((item) => (
                  <Card key={item.id} variant="muted" size="compact" className="justify-between gap-2.5 py-3">
                    <CardHeader className="gap-1">
                      <CardTitle className="min-w-0 truncate text-[13px] leading-snug">
                        <WorkspaceButton
                          type="button"
                          className="max-w-full truncate text-left underline-offset-4 hover:underline"
                          onClick={() => setDraft(item)}
                        >
                          {item.title}
                        </WorkspaceButton>
                      </CardTitle>
                      {item.content.trim() && (
                        <CardDescription className="line-clamp-1 text-xs leading-snug">
                          {item.content.trim().split('\n')[0]}
                        </CardDescription>
                      )}
                    </CardHeader>
                    <CardFooter className="justify-between pt-0">
                      <AnimatedBadge
                        size="sm"
                        status="neutral"
                        className="border-0 bg-foreground/[0.06]"
                        showIcon={false}
                      >
                        Local
                      </AnimatedBadge>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-6 px-2 text-xs"
                        onClick={() => setDraft(item)}
                      >
                        Edit
                      </Button>
                    </CardFooter>
                  </Card>
                ))}
              </div>
            ) : (
              <div className="view-empty">
                <FileText size={24} strokeWidth={1.5} />
                <p>No {label.toLowerCase()} added yet</p>
              </div>
            )}
          </section>
        </div>
      )}

      {githubOpen && (
        <GithubImportDialog
          projectPath={projectPath}
          onClose={() => setGithubOpen(false)}
          onImported={(next) => setSkills(next)}
        />
      )}
      {confirmingDeleteSkill && editingSkill && (
        <ConfirmDialog
          title="Delete skill?"
          icon={<Trash2 size={17} />}
          description={`Delete “${editingSkill.name}” (${editingSkill.path})? This permanently removes the skill folder from disk.`}
          confirmLabel="Delete"
          loadingText="Deleting…"
          pending={removingSkill}
          error={removeSkillError}
          onConfirm={deleteExistingSkill}
          onClose={() => setConfirmingDeleteSkill(false)}
        />
      )}
      {confirmingDeleteDraft && draft && (
        <ConfirmDialog
          title={`Delete ${label.toLowerCase().replace(/s$/, '')}?`}
          icon={<Trash2 size={17} />}
          description={`Delete “${draft.title || 'Untitled'}” from ${label}?`}
          confirmLabel="Delete"
          onConfirm={deleteLocalDraft}
          onClose={() => setConfirmingDeleteDraft(false)}
        />
      )}
    </div>
  );
}
