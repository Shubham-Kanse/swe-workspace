"use client";
import { WorkspaceButton } from '@/components/ui/workspace-button';

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  ArrowUpLeft,
  Box,
  Braces,
  ChevronRight,
  Code2,
  GitFork,
  Hash,
  ListTree,
  Search,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";
import type { CodeSemanticsSnapshot } from "@/CodeEditor";
import { FileTypeIcon } from "@/components/file-type-icon";
import { Button } from "@/components/motion/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/motion/dropdown-menu";
import { Input } from "@/components/motion/input";
import { Loader } from "@/components/motion/loader";
import { Tooltip } from "@/components/motion/tooltip";
import { Tabs, TabsList, TabsTrigger } from "@/components/motion/tabs";
import type { FileSymbol, SymbolKind } from "@/lib/code-semantics";
import { EASE_OUT } from "@/lib/ease";
import { cn } from "@/lib/utils";
import type { SemanticLocation, SymbolInspectResult } from "@/repository-api";

export type SemanticTab = "all" | "definitions" | "parents" | "usages";

const PANEL_TRANSITION = { duration: 0.18, ease: EASE_OUT } as const;

export function SymbolKindIcon({
  kind,
  size = 12,
  className,
}: {
  kind: SymbolKind | string;
  size?: number;
  className?: string;
}) {
  const props = { size, strokeWidth: 1.75, className: cn("shrink-0", className), "aria-hidden": true as const };
  switch (kind) {
    case "class":
    case "struct":
      return <Box {...props} />;
    case "interface":
    case "trait":
      return <GitFork {...props} />;
    case "type":
    case "enum":
      return <Braces {...props} />;
    case "heading":
    case "rule":
      return <Hash {...props} />;
    default:
      return <Code2 {...props} />;
  }
}

export function CodeSemanticBar({
  fileName,
  semantics,
  onJumpLocal,
  onJumpParentScope,
  onInspectSymbol,
}: {
  fileName: string;
  semantics: CodeSemanticsSnapshot | null;
  onJumpLocal: (line: number) => void;
  onJumpParentScope: () => void;
  onInspectSymbol: (
    symbol: string,
    mode: "definition" | "parent" | "usages",
    heritageHints?: string[],
  ) => void;
}) {
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [outlineFilter, setOutlineFilter] = useState("");

  const outline = semantics?.outline ?? [];
  const breadcrumb = semantics?.breadcrumb ?? [];
  const cursorSymbol = semantics?.cursorSymbol ?? null;

  const filteredOutline = useMemo(() => {
    const q = outlineFilter.trim().toLowerCase();
    if (!q) return outline;
    return outline.filter((item) => item.name.toLowerCase().includes(q));
  }, [outline, outlineFilter]);

  // Nearest enclosing class/parent heritage (e.g. `extends Base`, `class Sub(Base):`)
  const activeHeritage = useMemo(() => {
    const out: string[] = [];
    for (const item of breadcrumb) {
      if (item.heritage) out.push(...item.heritage);
    }
    return [...new Set(out)];
  }, [breadcrumb]);

  const enclosingParent = breadcrumb.length > 1
    ? breadcrumb[breadcrumb.length - 2]
    : breadcrumb.length === 1 && semantics && semantics.line > breadcrumb[0].line
      ? breadcrumb[0]
      : null;

  if (!outline.length && !cursorSymbol) return null;

  return (
    <div className="flex min-h-[28px] shrink-0 items-center justify-between gap-2 px-1.5 pb-1 text-[11.5px] text-muted-foreground">
      {/* Left: Outline dropdown + scope breadcrumb */}
      <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto scrollbar-hide">
        {outline.length > 0 && (
          <DropdownMenu
            open={outlineOpen}
            onOpenChange={(next) => {
              setOutlineOpen(next);
              if (!next) setOutlineFilter("");
            }}
          >
            <DropdownMenuTrigger>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 gap-1 rounded-full border-0 px-2 text-[11.5px] font-normal text-muted-foreground hover:text-foreground"
                aria-label="File symbol outline"
              >
                <ListTree size={12} strokeWidth={1.75} />
                <span className="max-w-[140px] truncate">{fileName.split("/").pop()}</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              sideOffset={4}
              className="w-72 border-0 bg-popover p-1.5 shadow-[var(--shadow-float)]"
            >
              <div className="px-1.5 pb-1.5">
                <Input
                  value={outlineFilter}
                  onChange={setOutlineFilter}
                  placeholder="Filter symbols in file…"
                  aria-label="Filter symbols in file"
                  classNames={{
                    field: "h-7 min-h-0 rounded-full border-0 bg-foreground/[0.05] px-2.5 ring-0 shadow-none",
                    input: "h-full border-0 bg-transparent px-0 text-[12px] shadow-none outline-none",
                  }}
                />
              </div>
              <div className="max-h-64 overflow-y-auto scrollbar-hide">
                {filteredOutline.length > 0 ? (
                  filteredOutline.map((sym) => {
                    const indentClass =
                      sym.depth === 0
                        ? "pl-2"
                        : sym.depth === 1
                          ? "pl-5"
                          : sym.depth === 2
                            ? "pl-8"
                            : "pl-11";
                    return (
                      <DropdownMenuItem
                        key={sym.id}
                        onSelect={() => onJumpLocal(sym.line)}
                        className={cn("gap-2 rounded-lg py-1.5 pr-2 text-[12px]", indentClass)}
                      >
                        <SymbolKindIcon kind={sym.kind} size={12} className="text-muted-foreground" />
                        <span className="min-w-0 flex-1 truncate text-foreground">{sym.name}</span>
                        {sym.heritage?.length ? (
                          <span className="max-w-[90px] truncate text-[10.5px] text-muted-foreground/75">
                            ← {sym.heritage[0]}
                          </span>
                        ) : null}
                        <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground/65">
                          :{sym.line}
                        </span>
                      </DropdownMenuItem>
                    );
                  })
                ) : (
                  <p className="px-2.5 py-3 text-center text-[11.5px] text-muted-foreground">
                    No matching symbols
                  </p>
                )}
              </div>
            </DropdownMenuContent>
          </DropdownMenu>
        )}

        {breadcrumb.map((sym) => (
          <div key={sym.id} className="flex shrink-0 items-center gap-0.5">
            <ChevronRight size={11} className="text-muted-foreground/45" aria-hidden />
            <WorkspaceButton
              type="button"
              onClick={() => onJumpLocal(sym.line)}
              title={`Jump to ${sym.kind} ${sym.name} (line ${sym.line})`}
              className="inline-flex h-6 items-center gap-1 rounded-full px-1.5 text-[11.5px] text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
            >
              <SymbolKindIcon kind={sym.kind} size={11} />
              <span className="max-w-[160px] truncate font-medium text-foreground/85">
                {sym.name}
              </span>
            </WorkspaceButton>
          </div>
        ))}

        {activeHeritage.length > 0 && (
          <div className="flex shrink-0 items-center gap-0.5">
            <span className="px-1 text-[10.5px] text-muted-foreground/55">←</span>
            {activeHeritage.slice(0, 2).map((parentSym) => (
              <Tooltip key={parentSym} content={`Jump to parent ${parentSym}`} side="top">
                <WorkspaceButton
                  type="button"
                  onClick={() => onInspectSymbol(parentSym, "definition", activeHeritage)}
                  className="inline-flex h-5 items-center gap-1 rounded-full bg-foreground/[0.05] px-2 text-[10.5px] text-muted-foreground transition-colors hover:bg-foreground/[0.1] hover:text-foreground"
                >
                  <ArrowUpLeft size={10} />
                  <span>{parentSym}</span>
                </WorkspaceButton>
              </Tooltip>
            ))}
          </div>
        )}
      </div>

      {/* Right: Actions for enclosing parent / cursor symbol */}
      <div className="flex shrink-0 items-center gap-0.5">
        {enclosingParent && (
          <Tooltip content={`Jump to parent ${enclosingParent.name}`} side="top">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 gap-1 rounded-full border-0 px-2 text-[11px] font-normal text-muted-foreground hover:text-foreground"
              onClick={onJumpParentScope}
            >
              <ArrowUpLeft size={11} />
              <span>Parent</span>
            </Button>
          </Tooltip>
        )}

        {cursorSymbol && (
          <>
            <Tooltip content={`Go to definition of ${cursorSymbol.name} (F12 / ⌘Click)`} side="top">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 gap-1 rounded-full border-0 px-2 text-[11px] font-normal text-muted-foreground hover:text-foreground"
                onClick={() => onInspectSymbol(cursorSymbol.name, "definition", activeHeritage)}
              >
                <Code2 size={11} />
                <span>Definition</span>
              </Button>
            </Tooltip>
            <Tooltip content={`See usages of ${cursorSymbol.name} (⇧F12)`} side="top">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 gap-1 rounded-full border-0 px-2 text-[11px] font-normal text-muted-foreground hover:text-foreground"
                onClick={() => onInspectSymbol(cursorSymbol.name, "usages", activeHeritage)}
              >
                <Search size={11} />
                <span>Usages</span>
              </Button>
            </Tooltip>
          </>
        )}
      </div>
    </div>
  );
}

export function CodeSemanticPanel({
  open,
  loading,
  error,
  result,
  tab,
  onTabChange,
  onClose,
  onNavigate,
}: {
  open: boolean;
  loading: boolean;
  error?: string;
  result: SymbolInspectResult | null;
  tab: SemanticTab;
  onTabChange: (tab: SemanticTab) => void;
  onClose: () => void;
  onNavigate: (loc: SemanticLocation) => void;
}) {
  const reduce = useReducedMotion() ?? false;

  const definitions = result?.definitions ?? [];
  const parents = result?.parents ?? [];
  const usages = result?.usages ?? [];

  const sections = useMemo(() => {
    const out: { title: string; items: SemanticLocation[] }[] = [];
    if ((tab === "all" || tab === "definitions") && definitions.length) {
      out.push({ title: "Definitions", items: definitions });
    }
    if ((tab === "all" || tab === "parents") && parents.length) {
      out.push({ title: "Parents / Supertypes", items: parents });
    }
    if ((tab === "all" || tab === "usages") && usages.length) {
      out.push({ title: "Usages", items: usages });
    }
    return out;
  }, [definitions, parents, tab, usages]);

  const tabs: { id: SemanticTab; label: string; count: number }[] = [
    { id: "all", label: "All", count: definitions.length + parents.length + usages.length },
    { id: "definitions", label: "Definitions", count: definitions.length },
    { id: "parents", label: "Parents", count: parents.length },
    { id: "usages", label: "Usages", count: usages.length },
  ];

  return (
    <AnimatePresence initial={false}>
      {open ? (
        <motion.section
          key="code-semantic-panel"
          aria-label="Symbol references and definitions"
          initial={reduce ? { opacity: 0 } : { opacity: 0, height: 0 }}
          animate={reduce ? { opacity: 1 } : { opacity: 1, height: 224 }}
          exit={reduce ? { opacity: 0 } : { opacity: 0, height: 0 }}
          transition={PANEL_TRANSITION}
          className="mt-2 flex shrink-0 flex-col overflow-hidden rounded-[var(--radius)] border-0 bg-foreground/[0.03]"
        >
          {/* Header */}
          <div className="flex shrink-0 items-center justify-between gap-2 px-3 py-1.5">
            <div className="flex min-w-0 items-center gap-2">
              {result?.symbol ? (
                <span className="truncate font-mono text-[12px] font-medium text-foreground">
                  {result.symbol}
                </span>
              ) : null}
              <Tabs<SemanticTab> value={tab} onValueChange={onTabChange} className="min-w-0">
                <TabsList aria-label="Reference filter" className="gap-0.5 bg-transparent p-0">
                  {tabs.map((item) => (
                    <TabsTrigger key={item.id} value={item.id} className="gap-1 px-2 py-0.5 text-[11px]">
                      {item.label}<span className="text-[10px] opacity-65">{item.count}</span>
                    </TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {loading ? <Loader variant="comet" size={12} className="text-muted-foreground" /> : null}
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-6 rounded-full border-0 text-muted-foreground hover:text-foreground"
                aria-label="Close semantic panel"
                onClick={onClose}
              >
                <X size={13} />
              </Button>
            </div>
          </div>

          {/* Results */}
          <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2 scrollbar-hide">
            {loading && !result ? (
              <div className="flex h-full items-center justify-center gap-2 text-xs text-muted-foreground">
                <Loader variant="comet" size={13} />
                <span>Analyzing symbol…</span>
              </div>
            ) : error ? (
              <div className="flex h-full items-center justify-center px-4 text-xs text-muted-foreground">
                {error}
              </div>
            ) : sections.length === 0 ? (
              <div className="flex h-full items-center justify-center px-4 text-xs text-muted-foreground">
                No {tab === "all" ? "matches" : tab} found for “{result?.symbol ?? ""}”
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {sections.map((section) => (
                  <div key={section.title} className="flex flex-col gap-0.5">
                    <div className="px-2 pt-1 text-[10.5px] font-medium text-muted-foreground/75">
                      {section.title}
                    </div>
                    {section.items.map((loc, idx) => (
                      <WorkspaceButton
                        key={`${loc.repoPath}:${loc.path}:${loc.line}:${idx}`}
                        type="button"
                        onClick={() => onNavigate(loc)}
                        className="flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-[12px] text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
                      >
                        <FileTypeIcon name={loc.name} size={13} className="shrink-0" />
                        <span className="shrink-0 font-mono text-[11px] text-foreground/85">
                          {loc.path}:{loc.line}
                        </span>
                        <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-muted-foreground">
                          {loc.text}
                        </span>
                        <span className="shrink-0 text-[10.5px] text-muted-foreground/70">
                          {loc.symbolKind ?? loc.kind}
                        </span>
                      </WorkspaceButton>
                    ))}
                  </div>
                ))}
              </div>
            )}
          </div>
        </motion.section>
      ) : null}
    </AnimatePresence>
  );
}
