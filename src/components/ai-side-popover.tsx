"use client";

import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { ArrowUpRight, Check, Copy, RotateCcw, X } from "lucide-react";
import { ThinkingOrb } from "thinking-orbs";
import { useAgentAuth } from "@/agent-auth-api";
import { ThinkingShimmer } from "@/components/agents/loading-states/thinking-shimmer";
import { Button } from "@/components/motion/button";
import { Loader } from "@/components/motion/loader";
import { EASE_OUT, SPRING_MORPH } from "@/lib/ease";
import { useDismiss } from "@/lib/hooks/use-dismiss";
import { askAiInline } from "@/lib/ide-api";
import { resolveDefaultAiAgent, useDefaultAiAgent, type QuickAiProvider } from "@/lib/workspace-ai";
import { cn } from "@/lib/utils";

const MarkdownView = lazy(() => import("../MarkdownView"));

const POPUP_WIDTH = 340;
const POPUP_MAX_HEIGHT = 340;
const EDGE_GAP = 12;

export interface AiPopoverAnchor {
  top: number;
  left: number;
  width: number;
  height: number;
  hostWidth: number;
  hostHeight: number;
}

export interface AiPopoverRequest {
  id: number;
  title: string;
  prompt: string;
  file?: string;
  line?: number;
  endLine?: number;
  snippet?: string;
  anchor?: AiPopoverAnchor;
  root: string;
}

function computePlacement(anchor?: AiPopoverAnchor): {
  style: React.CSSProperties;
  transformOrigin: string;
  maxHeight: number;
} {
  if (!anchor) {
    return {
      style: { top: EDGE_GAP, right: EDGE_GAP, width: `min(${POPUP_WIDTH}px, calc(100% - 24px))` },
      transformOrigin: "top right",
      maxHeight: POPUP_MAX_HEIGHT,
    };
  }

  const popupW = Math.min(POPUP_WIDTH, Math.max(240, anchor.hostWidth - EDGE_GAP * 2));
  const maxH = Math.min(POPUP_MAX_HEIGHT, Math.max(180, anchor.hostHeight - EDGE_GAP * 2));

  let left = anchor.left + anchor.width + 8;
  let top = anchor.top - 6;

  if (left + popupW > anchor.hostWidth - EDGE_GAP) {
    left = Math.max(EDGE_GAP, anchor.hostWidth - popupW - EDGE_GAP);
    const belowTop = anchor.top + anchor.height + 8;
    const aboveTop = anchor.top - maxH - 8;
    if (belowTop + 160 <= anchor.hostHeight - EDGE_GAP) {
      top = belowTop;
    } else if (aboveTop >= EDGE_GAP) {
      top = aboveTop;
    }
  }

  top = Math.max(EDGE_GAP, Math.min(anchor.hostHeight - Math.min(maxH, 160) - EDGE_GAP, top));
  const availableH = Math.max(140, Math.min(maxH, anchor.hostHeight - top - EDGE_GAP));

  const btnCenterX = anchor.left + anchor.width / 2;
  const btnCenterY = anchor.top + anchor.height / 2;
  const originX = Math.max(0, Math.min(popupW, btnCenterX - left));
  const originY = Math.max(0, Math.min(availableH, btnCenterY - top));

  return {
    style: { top, left, width: popupW },
    transformOrigin: `${Math.round(originX)}px ${Math.round(originY)}px`,
    maxHeight: availableH,
  };
}

export function AiSidePopover({
  request,
  dark,
  onClose,
  onOpenInSession,
}: {
  request: AiPopoverRequest | null;
  dark: boolean;
  onClose: () => void;
  onOpenInSession: (title: string, prompt: string, answer?: string) => void;
}) {
  const reduce = useReducedMotion() ?? false;
  const { providers: authProviders } = useAgentAuth();
  const { choice: defaultAiChoice, getSelection } = useDefaultAiAgent();
  const [loading, setLoading] = useState(false);
  const [answer, setAnswer] = useState("");
  const [usedProvider, setUsedProvider] = useState("");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  const open = Boolean(request);

  useDismiss(open, onClose, rootRef, {
    behavior: "pass-through",
    ignore: (target) => Boolean(target.closest(".workspace-dialog-backdrop, .folder-dialog")),
  });

  // Resolve the user's configured default workspace AI (server uses its fast model).
  const defaultProvider: QuickAiProvider = useMemo(
    () => resolveDefaultAiAgent(defaultAiChoice, authProviders),
    [defaultAiChoice, authProviders],
  );

  const placement = useMemo(() => computePlacement(request?.anchor), [request?.anchor]);

  const runAsk = async (root: string, promptText: string, chosenProvider: QuickAiProvider) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setError("");
    setAnswer("");
    const sel = getSelection(chosenProvider);
    try {
      const res = await askAiInline(root, promptText, chosenProvider, controller.signal, sel.model, sel.effort);
      if (controller.signal.aborted) return;
      if (res.ok && res.answer) {
        setUsedProvider(res.provider);
        setAnswer(res.answer);
      } else {
        setError(res.error || "No response returned.");
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(err instanceof Error ? err.message : "Could not reach agent.");
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  };

  useEffect(() => {
    if (!request) {
      abortRef.current?.abort();
      return;
    }
    setCopied(false);
    void runAsk(request.root, request.prompt, defaultProvider);
    return () => abortRef.current?.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request?.id]);

  const fullTextForSession = () => {
    if (!request) return "";
    return answer
      ? `${request.prompt}\n\n---\nPrevious inline response (${usedProvider || defaultProvider}):\n${answer}`
      : request.prompt;
  };

  const settled = !loading && Boolean(answer || error);

  return (
    <AnimatePresence>
      {request && (
        <motion.div
          ref={rootRef}
          key={request.id}
          role="dialog"
          aria-label={request.title}
          style={{
            ...placement.style,
            maxHeight: placement.maxHeight,
            transformOrigin: placement.transformOrigin,
          }}
          initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.9, filter: "blur(4px)" }}
          animate={reduce ? { opacity: 1 } : { opacity: 1, scale: 1, filter: "blur(0px)" }}
          exit={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.93, filter: "blur(3px)" }}
          transition={reduce ? { duration: 0.12 } : SPRING_MORPH}
          className={cn(
            "absolute z-40 flex flex-col overflow-hidden rounded-2xl border-0",
            "bg-popover text-popover-foreground",
            "shadow-[0_14px_38px_-12px_rgb(0_0_0/0.28)] dark:shadow-[0_18px_44px_-12px_rgb(0_0_0/0.72),inset_0_0_0_1px_rgb(255_255_255/0.055)]",
          )}
        >
          {/* Minimal header */}
          <div className="flex items-center justify-between gap-2 px-3.5 pt-2.5 pb-1">
            <span className="truncate text-[12.5px] font-medium text-foreground/90">
              {request.title}
            </span>

            <div className="flex shrink-0 items-center gap-0.5">
              {answer && !loading && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-6 rounded-full text-muted-foreground hover:text-foreground"
                  aria-label={copied ? "Copied" : "Copy answer"}
                  title={copied ? "Copied" : "Copy"}
                  onClick={() => {
                    void navigator.clipboard?.writeText(answer);
                    setCopied(true);
                    window.setTimeout(() => setCopied(false), 1400);
                  }}
                >
                  {copied ? <Check size={12} /> : <Copy size={12} />}
                </Button>
              )}
              {settled && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-6 rounded-full text-muted-foreground hover:text-foreground"
                  aria-label="Retry"
                  title="Retry"
                  onClick={() => void runAsk(request.root, request.prompt, defaultProvider)}
                >
                  <RotateCcw size={11.5} />
                </Button>
              )}
              <Button
                variant="ghost"
                size="icon"
                className="size-6 rounded-full text-muted-foreground hover:text-foreground"
                aria-label="Close"
                title="Close"
                onClick={onClose}
              >
                <X size={13} />
              </Button>
            </div>
          </div>

          {/* Body */}
          <div className="min-h-0 flex-1 overflow-y-auto px-3.5 pt-1 pb-3">
            <AnimatePresence mode="wait" initial={false}>
              {loading ? (
                <motion.div
                  key="loading"
                  initial={reduce ? { opacity: 0 } : { opacity: 0, filter: "blur(3px)" }}
                  animate={reduce ? { opacity: 1 } : { opacity: 1, filter: "blur(0px)" }}
                  exit={reduce ? { opacity: 0 } : { opacity: 0, filter: "blur(2px)" }}
                  transition={{ duration: 0.14, ease: EASE_OUT }}
                  className="flex items-center gap-2 py-2"
                >
                  <ThinkingOrb state="working" size={20} theme={dark ? "dark" : "light"} />
                  <ThinkingShimmer className="text-[12.5px]">Thinking…</ThinkingShimmer>
                </motion.div>
              ) : error ? (
                <motion.p
                  key="error"
                  initial={reduce ? { opacity: 0 } : { opacity: 0, y: 3 }}
                  animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.16, ease: EASE_OUT }}
                  className="py-1 text-[12px] leading-relaxed text-[var(--color-destructive)]"
                >
                  {error}
                </motion.p>
              ) : (
                <motion.div
                  key="answer"
                  initial={reduce ? { opacity: 0 } : { opacity: 0, y: 4, filter: "blur(3px)" }}
                  animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0, filter: "blur(0px)" }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.2, ease: EASE_OUT }}
                  className="text-[12.5px] leading-relaxed text-foreground/95"
                >
                  <Suspense fallback={<Loader variant="spinner" size={14} />}>
                    <MarkdownView content={answer} root={request.root} />
                  </Suspense>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Footer revealed cleanly once answered */}
          <AnimatePresence initial={false}>
            {settled && (
              <motion.div
                initial={reduce ? { opacity: 0 } : { opacity: 0, y: 4 }}
                animate={reduce ? { opacity: 1 } : { opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.16, ease: EASE_OUT }}
                className="flex items-center justify-end px-3 pt-0.5 pb-2.5"
              >
                <Button
                  size="sm"
                  className="h-7 rounded-full px-3 text-[11.5px]"
                  onClick={() => {
                    onOpenInSession(request.title, fullTextForSession(), answer);
                    onClose();
                  }}
                >
                  <ArrowUpRight size={12} />
                  <span>Open in session</span>
                </Button>
              </motion.div>
            )}
          </AnimatePresence>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
