"use client";
import { WorkspaceButton } from '@/components/ui/workspace-button';

import { ChevronUp, RefreshCw } from "lucide-react";
import { AnimatePresence, LayoutGroup, motion, useReducedMotion } from "motion/react";
import { useEffect, useId, useRef, useState } from "react";
import type { AgentUsageItem, AgentUsageWindow } from "@/agent-usage-api";
import { useAgentAuth } from "@/agent-auth-api";
import { AgentAuthControls } from "@/components/agents/agent-auth-panel";
import { AnimatedBadge } from "@/components/motion/animated-badge";
import { AnimatedNumber } from "@/components/motion/animated-number";
import { Button } from "@/components/motion/button";
import { ProviderLogo } from "@/components/provider-logo";
import { EASE_OUT, SPRING_MORPH } from "@/lib/ease";
import { useDismiss } from "@/lib/hooks/use-dismiss";
import { PresenceGate } from "@/lib/presence-gate";
import { cn } from "@/lib/utils";

const RING_SIZE = 15;
const HEADER_RING_SIZE = 18;
const RING_STROKE = 2;

function toneColor(percent: number | null, configured: boolean) {
  if (!configured || percent === null) return "text-muted-foreground/45";
  if (percent <= 10) return "text-red-500";
  if (percent <= 30) return "text-amber-500";
  return "text-foreground";
}

function barFillClass(remainingPercent: number) {
  if (remainingPercent <= 10) return "bg-red-500";
  if (remainingPercent <= 30) return "bg-amber-500";
  return "bg-foreground/80";
}

function badgeStatus(agent: AgentUsageItem): "success" | "warning" | "danger" | "neutral" {
  if (!agent.configured) return "neutral";
  if (agent.percent !== null && agent.percent <= 10) return "danger";
  if (agent.percent !== null && agent.percent <= 30) return "warning";
  return "success";
}

function formatResetCountdown(resetsAt: number, nowMs: number): string {
  const diffSec = Math.max(0, Math.round(resetsAt - nowMs / 1000));
  if (diffSec < 60) return "Resets in <1m";

  const totalMin = Math.floor(diffSec / 60);
  const days = Math.floor(totalMin / (60 * 24));
  const hours = Math.floor((totalMin % (60 * 24)) / 60);
  const mins = totalMin % 60;

  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0) parts.push(`${hours}h`);
  if (days === 0 && mins > 0) parts.push(`${mins}m`);

  const targetDate = new Date(resetsAt * 1000);
  const timeText =
    days >= 1
      ? targetDate.toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" })
      : targetDate.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

  return `Resets in ${parts.join(" ")} · ${timeText}`;
}

function UsageRing({
  percent,
  configured,
  size = RING_SIZE,
}: {
  percent: number | null;
  configured: boolean;
  size?: number;
}) {
  const reduce = useReducedMotion();
  const radius = (size - RING_STROKE) / 2;
  const circumference = 2 * Math.PI * radius;
  const clamped = percent === null ? 0 : Math.max(0, Math.min(100, percent));
  const dashOffset = circumference * (1 - clamped / 100);

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      className={cn("-rotate-90 shrink-0", toneColor(percent, configured))}
      aria-hidden="true"
    >
      <circle
        cx={size / 2}
        cy={size / 2}
        r={radius}
        fill="none"
        stroke="currentColor"
        strokeWidth={RING_STROKE}
        opacity={0.18}
      />
      {percent !== null && (
        <motion.circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth={RING_STROKE}
          strokeLinecap="round"
          strokeDasharray={circumference}
          initial={false}
          animate={{ strokeDashoffset: dashOffset }}
          transition={reduce ? { duration: 0 } : { duration: 0.45, ease: EASE_OUT }}
        />
      )}
    </svg>
  );
}

function WindowRow({
  windowItem,
  nowMs,
  reduce,
}: {
  windowItem: AgentUsageWindow;
  nowMs: number;
  reduce: boolean | null;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2 text-[12px]">
        <span className="text-muted-foreground">{windowItem.label}</span>
        <span className="font-medium text-foreground tabular-nums">
          {windowItem.remainingPercent}% left
        </span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-foreground/[0.08]">
        <motion.div
          className={cn("h-full rounded-full", barFillClass(windowItem.remainingPercent))}
          initial={{ width: 0 }}
          animate={{ width: `${windowItem.remainingPercent}%` }}
          transition={reduce ? { duration: 0 } : { duration: 0.45, ease: EASE_OUT }}
        />
      </div>
      {windowItem.resetsAt !== null && (
        <p className="text-[11px] text-muted-foreground/85 tabular-nums">
          {formatResetCountdown(windowItem.resetsAt, nowMs)}
        </p>
      )}
    </div>
  );
}

function MeterAuthSection({
  provider,
  note,
  onRefresh,
}: {
  provider: AgentUsageItem["provider"];
  note?: string;
  onRefresh?: () => void;
}) {
  const { current: auth, refresh } = useAgentAuth(provider);
  if (!auth?.supportsAuth) {
    return note ? (
      <p className="text-[11px] leading-relaxed text-muted-foreground">{note}</p>
    ) : null;
  }
  const showNote = Boolean(note && auth.loggedIn && !/\blogin\b|sign in/i.test(note));
  return (
    <div className="pt-1">
      {showNote && (
        <p className="mb-2 text-[11px] leading-relaxed text-muted-foreground">{note}</p>
      )}
      <AgentAuthControls
        auth={auth}
        compact
        onChanged={refresh}
        onSignedIn={() => {
          void onRefresh?.();
        }}
      />
    </div>
  );
}

export interface AgentUsageMeterProps {
  agent: AgentUsageItem;
  refreshing?: boolean;
  onRefresh?: () => void;
}

export function AgentUsageMeter({ agent, refreshing = false, onRefresh }: AgentUsageMeterProps) {
  const [open, setOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const reduce = useReducedMotion();
  const rootRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const surfaceId = `agent-usage-surface-${agent.provider}-${panelId}`;

  useDismiss(open, () => setOpen(false), rootRef, {
    behavior: "pass-through",
    ignore: (target) => Boolean(target.closest(".workspace-dialog-backdrop, .folder-dialog")),
  });

  useEffect(() => {
    setNowMs(Date.now());
    if (!open) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, [open, agent.updatedAt]);

  const pillLabel = agent.percent !== null ? `${agent.percent}%` : "—";

  return (
    <LayoutGroup id={`usage-meter-${agent.provider}`}>
      <div ref={rootRef} className="relative inline-flex items-center">
        {open ? (
          <div
            aria-hidden="true"
            className="pointer-events-none inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium opacity-0 select-none"
          >
            <ProviderLogo provider={agent.provider} size={13} />
            <span className="size-[15px]" />
            <span className="tabular-nums">{pillLabel}</span>
          </div>
        ) : (
          <WorkspaceButton
            type="button"
            layoutId={surfaceId}
            onClick={() => setOpen(true)}
            aria-expanded={false}
            aria-controls={panelId}
            title={`${agent.label}${agent.percent !== null ? `: ${agent.percent}% left` : ` · ${agent.statusLabel}`}`}
            transition={reduce ? { duration: 0 } : SPRING_MORPH}
            className={cn(
              "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border-0 px-2.5 text-[12px] font-medium",
              "bg-foreground/[0.06] text-foreground transition-colors hover:bg-foreground/[0.11]",
              "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
              !agent.configured && "text-muted-foreground",
            )}
          >
            <ProviderLogo provider={agent.provider} size={13} />
            <UsageRing percent={agent.percent} configured={agent.configured} />
            <span className="tabular-nums leading-none">{pillLabel}</span>
          </WorkspaceButton>
        )}

        <AnimatePresence>
          {open && (
            <PresenceGate>
              {({ gate }) => (
                <motion.div
                  id={panelId}
                  layoutId={surfaceId}
                  role="dialog"
                  aria-label={`${agent.label} usage summary`}
                  transition={reduce ? { duration: 0 } : SPRING_MORPH}
                  {...gate}
                  className={cn(
                    "absolute top-0 right-0 z-50 w-[290px] origin-top-right overflow-hidden rounded-2xl border-0",
                    "bg-popover text-popover-foreground shadow-[var(--shadow-float),0_0_0_1px_var(--border-subtle)]",
                  )}
                >
                  <motion.div
                    initial={reduce ? false : { opacity: 0, filter: "blur(4px)" }}
                    animate={{ opacity: 1, filter: "blur(0px)" }}
                    exit={reduce ? { opacity: 0 } : { opacity: 0, filter: "blur(3px)" }}
                    transition={reduce ? { duration: 0 } : { duration: 0.18, ease: EASE_OUT }}
                    className="p-3.5 space-y-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <WorkspaceButton
                        type="button"
                        onClick={() => setOpen(false)}
                        className="inline-flex min-w-0 cursor-pointer items-center gap-2 rounded-lg border-0 bg-transparent px-1 py-0.5 text-left text-[13px] font-medium text-foreground transition-colors hover:bg-foreground/[0.06]"
                      >
                        <ChevronUp className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                        <ProviderLogo provider={agent.provider} size={14} />
                        <span className="truncate">{agent.label}</span>
                      </WorkspaceButton>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {onRefresh && (
                          <Button
                            variant="ghost"
                            size="icon"
                            className="size-6 rounded-full"
                            onClick={() => onRefresh()}
                            aria-label={`Refresh ${agent.label} usage`}
                            title="Refresh"
                          >
                            <RefreshCw
                              className={cn("size-3 text-muted-foreground", refreshing && "animate-spin")}
                              aria-hidden="true"
                            />
                          </Button>
                        )}
                        <UsageRing percent={agent.percent} configured={agent.configured} size={HEADER_RING_SIZE} />
                        <span className="text-[12px] font-medium tabular-nums text-foreground">
                          {pillLabel}
                        </span>
                      </div>
                    </div>

                    {agent.percent !== null ? (
                      <div className="flex items-center justify-between gap-3 rounded-xl bg-foreground/[0.04] px-3 py-2.5">
                        <div className="min-w-0">
                          <div className="flex items-baseline gap-1">
                            <span className="inline-flex items-baseline gap-0.5">
                              <AnimatedNumber
                                value={agent.percent}
                                duration={0.5}
                                startOnView={false}
                                className="text-2xl font-semibold tracking-tight text-foreground"
                              />
                              <span className="text-sm font-medium text-muted-foreground">%</span>
                            </span>
                            <span className="text-xs text-muted-foreground">left</span>
                          </div>
                          {agent.account && (
                            <p className="truncate text-[11px] text-muted-foreground">{agent.account}</p>
                          )}
                        </div>

                        <AnimatedBadge
                          status={badgeStatus(agent)}
                          size="sm"
                          showIcon={false}
                          className="shrink-0 border-0 bg-foreground/[0.06] text-foreground/85"
                        >
                          {agent.statusLabel}
                        </AnimatedBadge>
                      </div>
                    ) : (
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-[12px] text-muted-foreground">
                          {agent.account ?? "Status"}
                        </span>
                        <AnimatedBadge
                          status={badgeStatus(agent)}
                          size="sm"
                          showIcon={false}
                          className="shrink-0 border-0 bg-foreground/[0.06] text-foreground/85"
                        >
                          {agent.statusLabel}
                        </AnimatedBadge>
                      </div>
                    )}

                    {agent.windows.length > 0 && (
                      <div className="space-y-3">
                        {agent.windows.map((windowItem) => (
                          <WindowRow
                            key={windowItem.id}
                            windowItem={windowItem}
                            nowMs={nowMs}
                            reduce={reduce}
                          />
                        ))}
                      </div>
                    )}

                    {agent.metrics.length > 0 && (
                      <dl className="space-y-1.5 rounded-xl bg-foreground/[0.03] px-3 py-2 text-[12px]">
                        {agent.metrics.map((metric) => (
                          <div key={metric.label} className="flex items-center justify-between gap-3">
                            <dt className="text-muted-foreground">{metric.label}</dt>
                            <dd className="font-medium text-foreground tabular-nums">{metric.value}</dd>
                          </div>
                        ))}
                      </dl>
                    )}

                    {agent.note && !["codex", "claude", "kiro"].includes(agent.provider) && (
                      <p className="text-[11px] leading-relaxed text-muted-foreground">
                        {agent.note}
                      </p>
                    )}

                    <MeterAuthSection
                      provider={agent.provider}
                      note={agent.note}
                      onRefresh={onRefresh}
                    />
                  </motion.div>
                </motion.div>
              )}
            </PresenceGate>
          )}
        </AnimatePresence>
      </div>
    </LayoutGroup>
  );
}
