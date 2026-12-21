import {
  AlertCircle,
  Brain,
  Check,
  ChevronDown,
  Circle,
  FileText,
  FolderOpen,
  Globe2,
  ImageIcon,
  MessageSquare,
  PencilLine,
  Search,
  SquareTerminal,
  Wrench,
} from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useState, type ReactNode } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { IconSwap } from "@/components/agents/icon-swap";
import { EASE_OUT, SPRING_LAYOUT } from "@/lib/ease";
import { cn } from "@/lib/utils";
import type { AgentActivityTranslate } from "./messages";
import type {
  AgentActivityItem,
  AgentActivitySearch,
  AgentActivityStep,
  AgentActivityText,
  AgentActivityTool,
  AgentActivityTrace,
  AgentExecutionStatus,
  AgentSearchResult,
} from "./types";

function ActivePulseDot() {
  return (
    <span className="relative grid size-3 place-items-center">
      <motion.span
        className="absolute inset-0 rounded-full bg-foreground/15"
        animate={{ opacity: [0.35, 0.85, 0.35] }}
        transition={{ duration: 1.5, ease: "easeInOut", repeat: Number.POSITIVE_INFINITY }}
      />
      <span className="size-1.5 rounded-full bg-foreground/70" />
    </span>
  );
}

function DetailPayload({ detail, prose = false }: { detail: string; prose?: boolean }) {
  const isDiff = /^(diff --git|---\s|@@\s)/m.test(detail);
  return (
    <div
      className={cn(
        "my-1 ml-5.5 max-h-48 overflow-y-auto rounded-lg bg-muted/40 px-2.5 py-2 text-[11px] leading-4 text-muted-foreground",
        prose ? "whitespace-pre-wrap break-words" : "overflow-x-auto font-mono whitespace-pre-wrap break-words",
      )}
    >
      {isDiff ? (
        detail.split("\n").map((line, idx) => (
          <div
            key={idx}
            className={cn(
              line.startsWith("+") && !line.startsWith("+++")
                ? "text-emerald-500"
                : line.startsWith("-") && !line.startsWith("---")
                  ? "text-rose-500"
                  : line.startsWith("@@")
                    ? "text-muted-foreground/60"
                    : undefined,
            )}
          >
            {line || " "}
          </div>
        ))
      ) : (
        detail
      )}
    </div>
  );
}

function DetailToggle({
  open,
  onToggle,
  label,
}: {
  open: boolean;
  onToggle: () => void;
  label?: string;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      aria-label={label ?? (open ? "Hide details" : "Show details")}
      className="inline-flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground/55 outline-none transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
    >
      <ChevronDown
        className={cn("size-3.5 transition-transform duration-150", open && "rotate-180")}
      />
    </button>
  );
}

function StatusMeta({
  status,
  durationLabel,
  timestamp,
}: {
  status?: AgentExecutionStatus;
  durationLabel?: ReactNode;
  timestamp?: ReactNode;
}) {
  if (!durationLabel && !timestamp && status !== "failed") return null;
  return (
    <span className="flex shrink-0 items-center gap-1.5 text-[11px] tabular-nums text-muted-foreground/55">
      {durationLabel ? (
        <span className={cn(status === "failed" && "text-rose-500")}>{durationLabel}</span>
      ) : null}
      {timestamp ? <span>{timestamp}</span> : null}
    </span>
  );
}

function StepRow({ item }: { item: AgentActivityStep }) {
  const [open, setOpen] = useState(false);
  const state = item.status ?? "complete";

  return (
    <div>
      <div className="flex min-h-6 items-start gap-2 px-0 py-0.5">
        {/* The marker morphs as the step moves on: a finished step's dot
            blurs into its check rather than snapping. */}
        <span
          aria-hidden="true"
          className="relative mt-0.5 grid size-3.5 shrink-0 place-items-center text-muted-foreground/65"
        >
          <IconSwap id={state}>
            {state === "complete" ? (
              <Check className="size-3.5" strokeWidth={1.75} />
            ) : state === "active" ? (
              <ActivePulseDot />
            ) : (
              <Circle className="size-3" strokeWidth={1.5} />
            )}
          </IconSwap>
        </span>
        <span
          className={cn(
            "min-w-0 flex-1 leading-5",
            state === "pending" ? "text-muted-foreground/55" : "text-foreground/80",
          )}
        >
          {item.label}
        </span>
        {item.meta ? (
          <span className="shrink-0 leading-5 text-muted-foreground/55">
            {item.meta}
          </span>
        ) : null}
        {item.detail ? <DetailToggle open={open} onToggle={() => setOpen((v) => !v)} /> : null}
      </div>
      {open && item.detail ? <DetailPayload detail={item.detail} prose /> : null}
    </div>
  );
}

function TextRow({ item }: { item: AgentActivityText }) {
  const [open, setOpen] = useState(false);

  return (
    <div className="px-0 py-0.5 leading-5 text-muted-foreground">
      <div className="flex items-start gap-2">
        {item.status === "active" ? (
          <span aria-hidden="true" className="mt-1 grid size-3.5 shrink-0 place-items-center">
            <ActivePulseDot />
          </span>
        ) : null}
        <div className="min-w-0 flex-1 break-words">
          {typeof item.content === "string" ? (
            <div className="chat-markdown is-thinking">
              <Markdown remarkPlugins={[remarkGfm]}>{item.content}</Markdown>
            </div>
          ) : (
            item.content
          )}
        </div>
        {(item.timestamp || item.detail) ? (
          <span className="flex shrink-0 items-center gap-1 pt-0.5">
            {item.timestamp ? (
              <span className="text-[11px] leading-4 tabular-nums text-muted-foreground/55">
                {item.timestamp}
              </span>
            ) : null}
            {item.detail ? <DetailToggle open={open} onToggle={() => setOpen((v) => !v)} /> : null}
          </span>
        ) : null}
      </div>
      {open && item.detail ? <DetailPayload detail={item.detail} prose /> : null}
    </div>
  );
}

function SearchResultRow({
  result,
}: {
  result: AgentSearchResult;
}) {
  const content = (
    <>
      <span
        aria-hidden="true"
        className="grid size-5 shrink-0 place-items-center text-muted-foreground"
      >
        {result.icon ?? <Globe2 className="size-3" strokeWidth={2} />}
      </span>
      <span className="min-w-0 truncate font-medium text-foreground/90">
        {result.title}
      </span>
      {result.domain ? (
        <span className="min-w-0 truncate text-muted-foreground/55">
          {result.domain}
        </span>
      ) : null}
    </>
  );
  const className = cn(
    "flex min-h-7 items-center gap-2 rounded-md px-1.5 py-1 text-left outline-none transition-colors",
    result.url && "hover:bg-foreground/[0.04] focus-visible:ring-2 focus-visible:ring-ring",
  );

  return result.url ? (
    <a href={result.url} target="_blank" rel="noopener noreferrer" className={className}>
      {content}
    </a>
  ) : (
    <div className={className}>{content}</div>
  );
}

function SearchRow({
  item,
  t,
}: {
  item: AgentActivitySearch;
  t: AgentActivityTranslate;
}) {
  const [open, setOpen] = useState(false);
  const reduce = useReducedMotion() ?? false;
  const enter = reduce ? { opacity: 1 } : { opacity: 0, y: 6 };
  const visible = { opacity: 1, y: 0 };
  const exit = reduce ? { opacity: 0 } : { opacity: 0, y: -3 };
  const transition = reduce
    ? { duration: 0 }
    : {
        opacity: { duration: 0.18, ease: EASE_OUT },
        y: SPRING_LAYOUT,
        layout: SPRING_LAYOUT,
      };

  return (
    <div className="space-y-0.5">
      <div className="flex min-h-6 items-center gap-2 px-0 py-0.5 text-muted-foreground">
        <span aria-hidden="true" className="grid size-3.5 shrink-0 place-items-center text-muted-foreground/65">
          {item.status === "active" ? (
            <ActivePulseDot />
          ) : (
            <Search className="size-3.5" strokeWidth={1.7} />
          )}
        </span>
        <span className="min-w-0 flex-1 truncate">{item.query}</span>
        <StatusMeta status={item.status} timestamp={item.timestamp} />
        {item.detail ? <DetailToggle open={open} onToggle={() => setOpen((v) => !v)} /> : null}
      </div>
      {item.results?.length ? (
        <div className="space-y-0.5 pl-4">
          <AnimatePresence initial mode="popLayout">
            {item.results.map((result) => (
              <motion.div
                layout="position"
                key={result.id}
                initial={enter}
                animate={visible}
                exit={exit}
                transition={transition}
              >
                <SearchResultRow result={result} />
              </motion.div>
            ))}
          </AnimatePresence>
        </div>
      ) : null}
      <AnimatePresence initial>
        {item.moreCount ? (
          <motion.div
            key="more-results"
            initial={enter}
            animate={visible}
            exit={exit}
            transition={transition}
            className="px-0 py-0.5 pl-5.5 text-muted-foreground/55"
          >
            {t("moreResults", { count: item.moreCount })}
          </motion.div>
        ) : null}
      </AnimatePresence>
      {open && item.detail ? <DetailPayload detail={item.detail} /> : null}
    </div>
  );
}

function ActionIcon({ action }: { action: string }) {
  if (action === "read") return <FileText className="size-3.5" strokeWidth={1.65} />;
  if (action === "list") return <FolderOpen className="size-3.5" strokeWidth={1.65} />;
  if (action === "edit" || action === "write") {
    return <PencilLine className="size-3.5" strokeWidth={1.65} />;
  }
  if (action === "run") return <SquareTerminal className="size-3.5" strokeWidth={1.65} />;
  if (action === "search") return <Search className="size-3.5" strokeWidth={1.65} />;
  if (action === "fetch") return <Globe2 className="size-3.5" strokeWidth={1.65} />;
  return <Wrench className="size-3.5" strokeWidth={1.65} />;
}

const KNOWN_ACTIONS = ["read", "edit", "write", "run"] as const;

function ToolRow({
  item,
  t,
}: {
  item: AgentActivityTool;
  t: AgentActivityTranslate;
}) {
  const [open, setOpen] = useState(false);
  const known = KNOWN_ACTIONS.find((action) => action === item.action);
  const action = known
    ? t(known)
    : item.action.charAt(0).toUpperCase() + item.action.slice(1);

  return (
    <div>
      <div className="flex min-h-6 min-w-0 items-center gap-2 px-0 py-0.5 leading-5">
        <span
          aria-hidden="true"
          className={cn(
            "grid size-3.5 shrink-0 place-items-center",
            item.status === "failed" ? "text-rose-500" : "text-muted-foreground/65",
          )}
        >
          <IconSwap id={item.status ?? "complete"}>
            {item.status === "active" ? (
              <ActivePulseDot />
            ) : item.status === "failed" ? (
              <AlertCircle className="size-3.5" />
            ) : (
              <ActionIcon action={item.action} />
            )}
          </IconSwap>
        </span>
        <span className="shrink-0 font-normal text-foreground/80">{action}</span>
        <span
          title={typeof item.target === "string" ? item.target : undefined}
          className="min-w-0 flex-1 truncate rounded-md bg-muted/45 px-2 py-0.5 font-mono text-[11px] text-muted-foreground"
        >
          {item.target}
        </span>
        {typeof item.additions === "number" || typeof item.deletions === "number" ? (
          <span className="flex shrink-0 items-center gap-2 font-mono text-xs tabular-nums">
            {typeof item.additions === "number" ? (
              <span className="text-emerald-500">+{item.additions}</span>
            ) : null}
            {typeof item.deletions === "number" ? (
              <span className="text-rose-500">−{item.deletions}</span>
            ) : null}
          </span>
        ) : null}
        <StatusMeta
          status={item.status}
          durationLabel={item.durationLabel}
          timestamp={item.timestamp}
        />
        {item.detail ? <DetailToggle open={open} onToggle={() => setOpen((v) => !v)} /> : null}
      </div>
      {open && item.detail ? <DetailPayload detail={item.detail} /> : null}
    </div>
  );
}

function TraceIcon({ kind }: { kind: AgentActivityTrace["kind"] }) {
  if (kind === "thinking") return <Brain className="size-3.5" strokeWidth={1.65} />;
  if (kind === "message") return <MessageSquare className="size-3.5" strokeWidth={1.65} />;
  if (kind === "write") return <PencilLine className="size-3.5" strokeWidth={1.65} />;
  if (kind === "run") return <SquareTerminal className="size-3.5" strokeWidth={1.65} />;
  if (kind === "read") return <ImageIcon className="size-3.5" strokeWidth={1.65} />;
  return <Wrench className="size-3.5" strokeWidth={1.65} />;
}

function TraceRow({ item }: { item: AgentActivityTrace }) {
  const [open, setOpen] = useState(false);

  return (
    <div>
      <div className="flex min-h-6 min-w-0 items-center gap-2 px-0 py-0.5 leading-5">
        <span
          aria-hidden="true"
          className={cn(
            "grid size-3.5 shrink-0 place-items-center",
            item.status === "failed" ? "text-rose-500" : "text-muted-foreground/65",
          )}
        >
          {item.status === "active" ? (
            <ActivePulseDot />
          ) : item.status === "failed" ? (
            <AlertCircle className="size-3.5" />
          ) : (
            item.icon ?? <TraceIcon kind={item.kind} />
          )}
        </span>
        <span className="shrink-0 font-normal text-foreground/80">{item.label}</span>
        {item.detail ? (
          <span className="min-w-0 flex-1 truncate rounded-md bg-muted/45 px-2 py-0.5 font-mono text-[11px] text-muted-foreground">
            {item.detail}
          </span>
        ) : (
          <span className="flex-1" />
        )}
        <StatusMeta
          status={item.status}
          durationLabel={item.durationLabel}
          timestamp={item.timestamp}
        />
        {item.rawDetail ? <DetailToggle open={open} onToggle={() => setOpen((v) => !v)} /> : null}
      </div>
      {open && item.rawDetail ? <DetailPayload detail={item.rawDetail} /> : null}
    </div>
  );
}

export function ActivityRow({
  item,
  t,
}: {
  item: AgentActivityItem;
  t: AgentActivityTranslate;
}) {
  if (item.type === "text") return <TextRow item={item} />;
  if (item.type === "search") return <SearchRow item={item} t={t} />;
  if (item.type === "tool") return <ToolRow item={item} t={t} />;
  if (item.type === "trace") return <TraceRow item={item} />;
  return <StepRow item={item} />;
}
