import { useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useAgentAuth } from './agent-auth-api';
import { effortLabel, modelLabel } from './AgentModelPicker';
import { AnimatedBadge } from '@/components/motion/animated-badge';
import { Button } from '@/components/motion/button';
import {
  CARD_TARGET_CLASS,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/motion/card';
import { Loader } from '@/components/motion/loader';
import { RadioGroup, RadioGroupItem } from '@/components/motion/radio';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/motion/select';
import { ProviderLogo } from '@/components/provider-logo';
import { useScrollMemory } from '@/lib/hooks/use-scroll-memory';
import { fetchQuickAiModels, type QuickAiModelOption } from '@/lib/ide-api';
import {
  QUICK_AI_META,
  QUICK_AI_PROVIDER_ORDER,
  resolveDefaultAiAgent,
  useDefaultAiAgent,
  type QuickAiProvider,
} from '@/lib/workspace-ai';
import { cn } from '@/lib/utils';

export default function AgentSettingsSetup({
  onOpenAccounts,
}: {
  onOpenAccounts?: () => void;
}) {
  const { providers, loading, refresh } = useAgentAuth();
  const { choice, setChoice, setModelSelection, getSelection } = useDefaultAiAgent();
  const scrollRef = useRef<HTMLDivElement>(null);
  useScrollMemory(scrollRef, 'swe-agent-settings-scroll', true);

  const [catalogByProvider, setCatalogByProvider] = useState<Partial<Record<QuickAiProvider, QuickAiModelOption[]>>>({});
  const [modelsLoading, setModelsLoading] = useState(false);
  const [openSelect, setOpenSelect] = useState<'model' | 'effort' | null>(null);

  const resolved = resolveDefaultAiAgent(choice, providers);
  const activeSelection = getSelection(resolved);
  const activeCatalog = catalogByProvider[resolved];

  useEffect(() => {
    const controller = new AbortController();
    setModelsLoading(!catalogByProvider[resolved]);
    void fetchQuickAiModels(resolved, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setCatalogByProvider((prev) => ({ ...prev, [resolved]: res.models }));
      })
      .catch(() => {
        // Keep current selection if model lookup fails.
      })
      .finally(() => {
        if (!controller.signal.aborted) setModelsLoading(false);
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolved]);

  const selectAgent = (id: QuickAiProvider) => {
    setOpenSelect(null);
    setChoice(id);
  };

  const describeProviderModel = (id: QuickAiProvider) => {
    const sel = getSelection(id);
    const name = sel.model ? modelLabel(sel.model) : QUICK_AI_META[id].fastModelLabel;
    return sel.effort ? `${name} · ${effortLabel(sel.effort)}` : name;
  };

  return (
    <div className="content-view">
      <header className="content-heading">
        <div>
          <h2>Settings</h2>
          <p>Default agent, model, and effort for inline AI actions</p>
        </div>
        <div className="setup-header-actions">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8 rounded-full"
            title="Refresh available agents"
            aria-label="Refresh available agents"
            disabled={loading}
            onClick={() => void refresh()}
          >
            <RefreshCw size={14} className={loading ? 'folder-loading' : ''} />
          </Button>
          {onOpenAccounts && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="h-8 gap-1.5 border-0 bg-muted px-3.5 text-[13px] font-medium"
              onClick={onOpenAccounts}
            >
              Accounts
            </Button>
          )}
        </div>
      </header>

      <div ref={scrollRef} className="setup-skills-scroll">
        <section className="setup-subsection" aria-labelledby="default-workspace-ai-heading">
          <h3 id="default-workspace-ai-heading" className="setup-subsection-title">
            Default workspace AI
          </h3>

          <RadioGroup
            value={resolved}
            onValueChange={(id) => selectAgent(id as QuickAiProvider)}
            aria-labelledby="default-workspace-ai-heading"
            className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3"
          >
            {QUICK_AI_PROVIDER_ORDER.map((id) => {
              const meta = QUICK_AI_META[id];
              const auth = providers.find((item) => item.provider === id);
              const installed = Boolean(auth?.installed);
              const loggedIn = Boolean(auth?.loggedIn);
              const selected = resolved === id;
              const statusText = !installed
                ? 'Not installed'
                : loggedIn
                  ? auth?.plan || 'Signed in'
                  : 'Not signed in';
              const statusTone = !installed
                ? 'neutral'
                : loggedIn
                  ? 'success'
                  : 'warning';

              const activeModel = selected
                ? (activeCatalog?.find((item) => item.id === activeSelection.model) ?? activeCatalog?.[0])
                : undefined;
              const availableEfforts = activeModel?.efforts ?? [];

              return (
                <Card
                  key={id}
                  variant="muted"
                  size="compact"
                  interactive={installed}
                  className={cn(
                    'overflow-visible justify-between gap-2.5 border-0 py-3 ring-0 transition-[background-color,opacity]',
                    selected && 'bg-foreground/[0.075]',
                    selected && openSelect && 'relative z-30',
                    !installed && 'opacity-60',
                  )}
                >
                  <CardHeader className="gap-1">
                    <CardTitle className="flex min-w-0 items-center gap-2 text-[13px] leading-snug">
                      <ProviderLogo provider={id} size={14} />
                      <span className="truncate">{meta.label}</span>
                    </CardTitle>
                    {!selected && (
                      <CardDescription className="line-clamp-1 text-xs leading-snug">
                        {installed
                          ? loggedIn
                            ? describeProviderModel(id)
                            : 'Sign in under Accounts'
                          : 'CLI not installed'}
                      </CardDescription>
                    )}
                    <CardAction>
                      <RadioGroupItem
                        value={id}
                        disabled={!installed}
                        label={`Use ${meta.label} as default AI agent`}
                        className={cn('size-6 justify-center [&>span]:sr-only [&>button]:z-10 after:z-0', CARD_TARGET_CLASS)}
                      />
                    </CardAction>
                  </CardHeader>

                  {selected && installed && loggedIn && (
                    <CardContent className={cn('relative py-0', openSelect ? 'z-40' : 'z-20')}>
                      {modelsLoading && !activeCatalog ? (
                        <div className="flex items-center gap-1.5 py-1 text-xs text-muted-foreground">
                          <Loader variant="spinner" size={12} />
                          <span>Loading models…</span>
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <div className="min-w-[120px] flex-1">
                            <Select
                              value={activeSelection.model ?? activeModel?.id}
                              open={openSelect === 'model'}
                              onOpenChange={(next) => setOpenSelect(next ? 'model' : null)}
                              onValueChange={(nextId) => {
                                const found = activeCatalog?.find((item) => item.id === nextId);
                                const nextEffort = found?.efforts.length
                                  ? found.efforts.includes(activeSelection.effort ?? '')
                                    ? activeSelection.effort
                                    : (found.defaultEffort ?? found.efforts[0])
                                  : undefined;
                                setModelSelection(id, { model: nextId, effort: nextEffort });
                              }}
                            >
                              <SelectTrigger
                                aria-label={`${meta.label} model`}
                                className="h-7 rounded-full border-0 bg-foreground/[0.06] px-2.5 text-xs hover:bg-foreground/[0.1]"
                              >
                                <SelectValue placeholder="Model" />
                              </SelectTrigger>
                              <SelectContent>
                                {(activeCatalog ?? [{ id: meta.fastModelId, label: meta.fastModelLabel, efforts: [] }]).map((item) => (
                                  <SelectItem key={item.id} value={item.id}>
                                    {modelLabel(item.label)}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>

                          {availableEfforts.length > 0 && (
                            <div className="w-[100px] shrink-0">
                              <Select
                                value={activeSelection.effort ?? activeModel?.defaultEffort ?? availableEfforts[0]}
                                open={openSelect === 'effort'}
                                onOpenChange={(next) => setOpenSelect(next ? 'effort' : null)}
                                onValueChange={(nextEffort) => {
                                  setModelSelection(id, {
                                    model: activeSelection.model ?? activeModel?.id,
                                    effort: nextEffort,
                                  });
                                }}
                              >
                                <SelectTrigger
                                  aria-label={`${meta.label} effort`}
                                  className="h-7 rounded-full border-0 bg-foreground/[0.06] px-2.5 text-xs hover:bg-foreground/[0.1]"
                                >
                                  <SelectValue placeholder="Effort" />
                                </SelectTrigger>
                                <SelectContent>
                                  {availableEfforts.map((effort) => (
                                    <SelectItem key={effort} value={effort}>
                                      {effortLabel(effort)}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            </div>
                          )}
                        </div>
                      )}
                    </CardContent>
                  )}

                  <CardFooter className="relative z-0 justify-between pt-0">
                    <AnimatedBadge
                      size="sm"
                      status={statusTone}
                      showIcon={false}
                      className="border-0 bg-foreground/[0.06]"
                    >
                      {statusText}
                    </AnimatedBadge>
                  </CardFooter>
                </Card>
              );
            })}
          </RadioGroup>
        </section>
      </div>
    </div>
  );
}
