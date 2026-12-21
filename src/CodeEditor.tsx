import { WorkspaceButton } from '@/components/ui/workspace-button';
import { useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react';
import { AnimatePresence, LayoutGroup, motion, useReducedMotion } from 'motion/react';
import { EASE_OUT } from '@/lib/ease';
import { autocompletion, startCompletion, type CompletionContext } from '@codemirror/autocomplete';
import { indentWithTab } from '@codemirror/commands';
import { foldAll, foldCode, HighlightStyle, syntaxHighlighting, unfoldAll, unfoldCode } from '@codemirror/language';
import { linter, nextDiagnostic, type Diagnostic } from '@codemirror/lint';
import { Compartment, EditorState, RangeSetBuilder, StateEffect, StateField } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  gutter,
  GutterMarker,
  keymap,
  lineNumbers,
  WidgetType,
  type DecorationSet,
} from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { basicSetup } from 'codemirror';
import { detectFileLanguage } from './file-language';
import {
  collectIdentifierPool,
  enclosingBreadcrumb,
  expandSelectionRange,
  extractFileOutline,
  getLanguageInjectionAtPos,
  getLocalDiagnostics,
  getRunnableTargets,
  getSymbolAtPos,
  reformatCode,
  type CursorSymbolInfo,
  type FileSymbol,
  type LanguageInjection,
  type LocalDiagnostic,
  type RunnableTarget,
} from './lib/code-semantics';
import type { BlameLine, CodeVisionCount, GitGutterChanges } from './lib/ide-api';
import type { AgentCodeNote, Breakpoint } from './lib/ide-store';

export interface CodeSemanticsSnapshot {
  outline: FileSymbol[];
  breadcrumb: FileSymbol[];
  cursorSymbol: CursorSymbolInfo | null;
  line: number;
  endLine: number;
  selection: string;
  diagnostics: LocalDiagnostic[];
}

export type EditorCommandKind =
  | 'declaration'
  | 'implementation'
  | 'type-declaration'
  | 'super'
  | 'test'
  | 'find-usages'
  | 'show-usages'
  | 'quick-definition'
  | 'quick-doc'
  | 'call-hierarchy'
  | 'type-hierarchy'
  | 'method-hierarchy'
  | 'context-actions'
  | 'refactor-this'
  | 'rename'
  | 'extract-method'
  | 'extract-variable'
  | 'inline'
  | 'change-signature'
  | 'move'
  | 'safe-delete'
  | 'add-note'
  | 'copy-ref'
  | 'toggle-breakpoint'
  | 'eval-expression'
  | 'show-diff'
  | 'rollback'
  | 'reformat'
  | 'next-problem'
  | 'run-line';

export interface EditorCommandPayload {
  kind: EditorCommandKind;
  symbol?: string;
  line: number;
  endLine: number;
  selection: string;
  heritageHints?: string[];
  injection?: LanguageInjection | null;
  runnable?: RunnableTarget | null;
  codeContext?: string;
}

export interface EditorContextPayload {
  x: number;
  y: number;
  line: number;
  endLine: number;
  selection: string;
  symbol?: string;
  heritageHints?: string[];
  injection?: LanguageInjection | null;
  runnable?: RunnableTarget | null;
  breakpoint?: Breakpoint | null;
  diagnostics: LocalDiagnostic[];
}

export interface CodeSelectionRect {
  text: string;
  line: number;
  endLine: number;
  top: number;
  left: number;
  anchor?: {
    top: number;
    left: number;
    width: number;
    height: number;
    hostWidth: number;
    hostHeight: number;
  };
}

export interface CodeEditorHandle {
  foldAll: () => void;
  unfoldAll: () => void;
  foldAtCursor: () => void;
  unfoldAtCursor: () => void;
  reformat: () => void;
  nextProblem: () => void;
  replaceRange: (from: number, to: number, insert: string) => void;
  replaceAll: (next: string) => void;
  getSelectionPayload: () => EditorCommandPayload | null;
}

const darkHighlight = HighlightStyle.define([
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: 'oklch(0.62 0 0)', fontStyle: 'italic' },
  { tag: [tags.keyword, tags.operatorKeyword, tags.controlKeyword, tags.definitionKeyword, tags.moduleKeyword], color: '#c4a7e7' },
  { tag: [tags.string, tags.special(tags.string)], color: '#a6e3a1' },
  { tag: [tags.number, tags.integer, tags.float, tags.bool, tags.null, tags.atom], color: '#f6c177' },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: '#89b4fa' },
  { tag: [tags.typeName, tags.className, tags.namespace, tags.tagName], color: '#ebbcba' },
  { tag: [tags.attributeName, tags.propertyName], color: '#9ccfd8' },
  { tag: [tags.operator, tags.punctuation, tags.separator, tags.bracket], color: 'oklch(0.74 0 0)' },
  { tag: [tags.heading, tags.strong], color: '#f5e0dc', fontWeight: '600' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: [tags.link, tags.url], color: '#89dceb', textDecoration: 'underline' },
]);

const lightHighlight = HighlightStyle.define([
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: 'oklch(0.54 0 0)', fontStyle: 'italic' },
  { tag: [tags.keyword, tags.operatorKeyword, tags.controlKeyword, tags.definitionKeyword, tags.moduleKeyword], color: '#6e40c9' },
  { tag: [tags.string, tags.special(tags.string)], color: '#0f766e' },
  { tag: [tags.number, tags.integer, tags.float, tags.bool, tags.null, tags.atom], color: '#b45309' },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: '#1d4ed8' },
  { tag: [tags.typeName, tags.className, tags.namespace, tags.tagName], color: '#be123c' },
  { tag: [tags.attributeName, tags.propertyName], color: '#0369a1' },
  { tag: [tags.operator, tags.punctuation, tags.separator, tags.bracket], color: 'oklch(0.45 0 0)' },
  { tag: [tags.heading, tags.strong], color: '#111827', fontWeight: '600' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: [tags.link, tags.url], color: '#0284c7', textDecoration: 'underline' },
]);

function createThemeExtension(dark: boolean) {
  return [
    EditorView.theme(
      {
        '&': {
          height: '100%',
          fontSize: '12px',
          fontFamily: "'Geist Mono', Menlo, monospace",
          backgroundColor: 'transparent',
          color: 'var(--foreground)',
        },
        '.cm-scroller': {
          overflow: 'auto',
          fontFamily: "'Geist Mono', Menlo, monospace",
          lineHeight: '20px',
        },
        '.cm-content': {
          padding: '10px 0 40px',
          caretColor: 'var(--foreground)',
        },
        '.cm-gutters': {
          backgroundColor: 'transparent',
          color: 'var(--muted-foreground)',
          borderRight: 'none',
          paddingLeft: '4px',
          userSelect: 'none',
        },
        '.cm-lineNumbers .cm-gutterElement': {
          padding: '0 6px 0 8px',
          minWidth: '28px',
        },
        '.cm-activeLineGutter': {
          backgroundColor: 'transparent',
          color: 'var(--foreground)',
        },
        '.cm-activeLine': {
          backgroundColor: 'color-mix(in oklab, var(--foreground) 3.5%, transparent)',
        },
        '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection': {
          backgroundColor: 'color-mix(in oklab, var(--foreground) 16%, transparent)',
        },
        '.cm-cursor, .cm-dropCursor': {
          borderLeftColor: 'var(--foreground)',
        },
        '&.cm-focused': {
          outline: 'none',
        },
        '.cm-matchingBracket': {
          backgroundColor: 'color-mix(in oklab, var(--foreground) 12%, transparent)',
          outline: '1px solid var(--border-strong)',
        },
        '.cm-tooltip': {
          border: 'none',
          backgroundColor: 'var(--popover)',
          color: 'var(--foreground)',
          borderRadius: 'var(--radius)',
          boxShadow: 'var(--shadow-panel)',
        },
        '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
          backgroundColor: 'var(--surface-hover)',
          color: 'var(--foreground)',
        },
        '.cm-lintRange-error': {
          backgroundImage: 'none',
          textDecoration: 'wavy underline rgba(244, 63, 94, 0.75)',
          textUnderlineOffset: '3px',
        },
        '.cm-lintRange-warning': {
          backgroundImage: 'none',
          textDecoration: 'wavy underline rgba(245, 158, 11, 0.75)',
          textUnderlineOffset: '3px',
        },
        '.cm-lintRange-info': {
          backgroundImage: 'none',
          textDecoration: 'dotted underline var(--muted-foreground)',
          textUnderlineOffset: '3px',
        },
        '.cm-code-vision-row': {
          display: 'inline-flex',
          alignItems: 'center',
          gap: '8px',
          paddingLeft: '14px',
          fontSize: '10.5px',
          lineHeight: '20px',
          verticalAlign: 'baseline',
          color: 'var(--muted-foreground)',
          opacity: '0.58',
          userSelect: 'none',
        },
        '.cm-code-vision-btn': {
          background: 'transparent',
          border: 'none',
          padding: '0',
          font: 'inherit',
          color: 'inherit',
          cursor: 'pointer',
          transition: 'opacity 120ms, color 120ms',
        },
        '.cm-code-vision-btn:hover': {
          color: 'var(--foreground)',
          opacity: '1',
        },
        '.cm-blame-gutter': {
          paddingRight: '8px',
          fontSize: '10.5px',
          color: 'var(--muted-foreground)',
          opacity: '0.65',
          whiteSpace: 'nowrap',
          maxWidth: '150px',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        },
        '.cm-bp-gutter': {
          width: '14px',
          cursor: 'pointer',
        },
        '.cm-bp-dot': {
          width: '7px',
          height: '7px',
          borderRadius: '999px',
          background: '#f43f5e',
        },
        '.cm-bp-dot-log': {
          width: '7px',
          height: '7px',
          borderRadius: '999px',
          background: '#f59e0b',
        },
        '.cm-bp-dot-off': {
          width: '7px',
          height: '7px',
          borderRadius: '999px',
          border: '1.5px solid #f43f5e',
          opacity: '0.6',
        },
        '.cm-marker-box': {
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: '100%',
          height: '100%',
        },
        '.cm-run-marker': {
          color: 'var(--muted-foreground)',
          fontSize: '9px',
          cursor: 'pointer',
          lineHeight: '1',
        },
        '.cm-run-marker:hover': {
          color: '#34d399',
        },
        '.cm-note-marker': {
          color: '#89b4fa',
          fontSize: '9px',
          lineHeight: '1',
        },
        '.cm-git-gutter': {
          width: '4px',
        },
        '.cm-git-bar-add': {
          width: '2.5px',
          height: '100%',
          background: 'rgba(52, 211, 153, 0.72)',
          borderRadius: '2px',
        },
        '.cm-git-bar-mod': {
          width: '2.5px',
          height: '100%',
          background: 'rgba(251, 191, 36, 0.75)',
          borderRadius: '2px',
        },
        '.cm-git-bar-del': {
          width: '6px',
          height: '2px',
          background: 'rgba(244, 63, 94, 0.8)',
          borderRadius: '2px',
          alignSelf: 'flex-end',
        },
      },
      { dark },
    ),
    syntaxHighlighting(dark ? darkHighlight : lightHighlight),
  ];
}

class CodeVisionWidget extends WidgetType {
  constructor(
    readonly symbol: string,
    readonly usages: number,
    readonly inheritors: number,
    readonly hasNote: boolean,
    readonly onAction: (symbol: string, action: 'usages' | 'inheritors' | 'note') => void,
  ) {
    super();
  }
  eq(other: CodeVisionWidget) {
    return (
      other.symbol === this.symbol &&
      other.usages === this.usages &&
      other.inheritors === this.inheritors &&
      other.hasNote === this.hasNote
    );
  }
  toDOM() {
    const wrap = document.createElement('span');
    wrap.className = 'cm-code-vision-row';
    if (this.usages > 0) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cm-code-vision-btn';
      btn.textContent = `${this.usages} ${this.usages === 1 ? 'usage' : 'usages'}`;
      btn.onmousedown = (e) => {
        e.preventDefault();
        this.onAction(this.symbol, 'usages');
      };
      wrap.appendChild(btn);
    }
    if (this.inheritors > 0) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cm-code-vision-btn';
      btn.textContent = `${this.inheritors} ${this.inheritors === 1 ? 'inheritor' : 'inheritors'}`;
      btn.onmousedown = (e) => {
        e.preventDefault();
        this.onAction(this.symbol, 'inheritors');
      };
      wrap.appendChild(btn);
    }
    if (this.hasNote) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cm-code-vision-btn';
      btn.textContent = 'agent note';
      btn.onmousedown = (e) => {
        e.preventDefault();
        this.onAction(this.symbol, 'note');
      };
      wrap.appendChild(btn);
    }
    return wrap;
  }
  ignoreEvent() {
    return true;
  }
}

class DotMarker extends GutterMarker {
  constructor(readonly cls: string, readonly title: string) {
    super();
  }
  toDOM() {
    const box = document.createElement('div');
    box.className = 'cm-marker-box';
    const el = document.createElement('div');
    el.className = this.cls;
    box.title = this.title;
    box.appendChild(el);
    return box;
  }
}

class TextMarker extends GutterMarker {
  constructor(readonly text: string, readonly cls: string, readonly title: string) {
    super();
  }
  toDOM() {
    const box = document.createElement('div');
    box.className = 'cm-marker-box';
    const el = document.createElement('div');
    el.className = this.cls;
    el.textContent = this.text;
    box.title = this.title;
    box.appendChild(el);
    return box;
  }
}

const setVisionEffect = StateEffect.define<DecorationSet>();
const visionField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    for (const e of tr.effects) {
      if (e.is(setVisionEffect)) return e.value;
    }
    return value.map(tr.changes);
  },
  provide: (f) => EditorView.decorations.from(f),
});

export default function CodeEditor({
  editorRef,
  filename,
  value,
  dark,
  focusLine,
  codeVision,
  breakpoints = [],
  notes = [],
  blameLines,
  gitChanges,
  onChange,
  onSave,
  onSemanticsChange,
  onCommand,
  onContextMenu,
  onToggleBreakpoint,
  onConfigureBreakpoint,
  onVisionAction,
  onRunLine,
  onSelectionAiAction,
}: {
  editorRef?: Ref<CodeEditorHandle>;
  filename: string;
  value: string;
  dark: boolean;
  focusLine?: { line: number; nonce: number } | null;
  codeVision?: Record<string, CodeVisionCount>;
  breakpoints?: Breakpoint[];
  notes?: AgentCodeNote[];
  blameLines?: BlameLine[] | null;
  gitChanges?: GitGutterChanges | null;
  onChange: (value: string) => void;
  onSave: () => void;
  onSemanticsChange?: (snapshot: CodeSemanticsSnapshot) => void;
  onCommand?: (payload: EditorCommandPayload) => void;
  onContextMenu?: (payload: EditorContextPayload) => void;
  onToggleBreakpoint?: (line: number) => void;
  onConfigureBreakpoint?: (bp: Breakpoint) => void;
  onVisionAction?: (symbol: string, action: 'usages' | 'inheritors' | 'note') => void;
  onRunLine?: (target: RunnableTarget) => void;
  onSelectionAiAction?: (action: 'explain' | 'generate' | 'tests' | 'refactor' | 'problems' | 'note', sel: CodeSelectionRect) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const handledFocusNonce = useRef<number | null>(null);
  const outlineRef = useRef<FileSymbol[]>([]);
  const selectionStackRef = useRef<{ from: number; to: number }[]>([]);
  const [stickyCrumbs, setStickyCrumbs] = useState<FileSymbol[]>([]);
  const [selectionBar, setSelectionBar] = useState<CodeSelectionRect | null>(null);
  const [activeSelAction, setActiveSelAction] = useState<'explain' | 'tests' | 'refactor' | 'problems' | 'note'>('explain');
  const reduce = useReducedMotion() ?? false;

  const themeCompartment = useMemo(() => new Compartment(), []);
  const languageCompartment = useMemo(() => new Compartment(), []);
  const bpCompartment = useMemo(() => new Compartment(), []);
  const blameCompartment = useMemo(() => new Compartment(), []);
  const gitCompartment = useMemo(() => new Compartment(), []);

  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const onSemanticsRef = useRef(onSemanticsChange);
  const onCommandRef = useRef(onCommand);
  const onContextMenuRef = useRef(onContextMenu);
  const onToggleBpRef = useRef(onToggleBreakpoint);
  const onConfigureBpRef = useRef(onConfigureBreakpoint);
  const onVisionRef = useRef(onVisionAction);
  const onRunLineRef = useRef(onRunLine);
  const onSelectionAiRef = useRef(onSelectionAiAction);
  const breakpointsRef = useRef(breakpoints);
  const notesRef = useRef(notes);
  onChangeRef.current = onChange;
  onSaveRef.current = onSave;
  onSemanticsRef.current = onSemanticsChange;
  onCommandRef.current = onCommand;
  onContextMenuRef.current = onContextMenu;
  onToggleBpRef.current = onToggleBreakpoint;
  onConfigureBpRef.current = onConfigureBreakpoint;
  onVisionRef.current = onVisionAction;
  onRunLineRef.current = onRunLine;
  onSelectionAiRef.current = onSelectionAiAction;
  breakpointsRef.current = breakpoints;
  notesRef.current = notes;

  const buildPayload = (view: EditorView, kind: EditorCommandKind, pos?: number): EditorCommandPayload => {
    const sel = view.state.selection.main;
    const targetPos = pos ?? sel.head;
    const lineNum = view.state.doc.lineAt(targetPos).number;
    const endLine = view.state.doc.lineAt(sel.to).number;
    const sym = getSymbolAtPos(view.state, targetPos);
    const crumbs = enclosingBreadcrumb(outlineRef.current, targetPos, lineNum);
    const heritage = crumbs.flatMap((c) => c.heritage ?? []);
    const selection = sel.from !== sel.to ? view.state.sliceDoc(sel.from, sel.to) : '';
    const targets = getRunnableTargets(view.state.doc.toString(), filename);
    const runnable = targets.find((t) => t.line === lineNum) ?? null;
    const injection = getLanguageInjectionAtPos(view.state, targetPos);
    const ctxStart = Math.max(1, lineNum - 8);
    const ctxEnd = Math.min(view.state.doc.lines, endLine + 8);
    const codeContext = view.state.sliceDoc(view.state.doc.line(ctxStart).from, view.state.doc.line(ctxEnd).to);
    return {
      kind,
      symbol: sym?.name,
      line: lineNum,
      endLine,
      selection,
      heritageHints: heritage,
      injection,
      runnable,
      codeContext,
    };
  };

  useImperativeHandle(editorRef, () => ({
    foldAll: () => viewRef.current && foldAll(viewRef.current),
    unfoldAll: () => viewRef.current && unfoldAll(viewRef.current),
    foldAtCursor: () => viewRef.current && foldCode(viewRef.current),
    unfoldAtCursor: () => viewRef.current && unfoldCode(viewRef.current),
    reformat: () => {
      const view = viewRef.current;
      if (!view) return;
      const cur = view.state.doc.toString();
      const next = reformatCode(cur, filename);
      if (next !== cur) view.dispatch({ changes: { from: 0, to: cur.length, insert: next } });
    },
    nextProblem: () => viewRef.current && nextDiagnostic(viewRef.current),
    replaceRange: (from: number, to: number, insert: string) => {
      viewRef.current?.dispatch({ changes: { from, to, insert } });
    },
    replaceAll: (next: string) => {
      const view = viewRef.current;
      if (!view) return;
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: next } });
    },
    getSelectionPayload: () => (viewRef.current ? buildPayload(viewRef.current, 'context-actions') : null),
  }));

  const emitSemantics = (state: EditorState, recomputeOutline: boolean) => {
    if (recomputeOutline) {
      outlineRef.current = extractFileOutline(state);
    }
    if (!onSemanticsRef.current) return;
    const sel = state.selection.main;
    const pos = sel.head;
    const lineNum = state.doc.lineAt(pos).number;
    const endLine = state.doc.lineAt(sel.to).number;
    const breadcrumb = enclosingBreadcrumb(outlineRef.current, pos, lineNum);
    const cursorSymbol = getSymbolAtPos(state, pos);
    const diagnostics = recomputeOutline ? getLocalDiagnostics(state, filename) : getLocalDiagnostics(state, filename);
    onSemanticsRef.current({
      outline: outlineRef.current,
      breadcrumb,
      cursorSymbol,
      line: lineNum,
      endLine,
      selection: sel.from !== sel.to ? state.sliceDoc(sel.from, sel.to) : '',
      diagnostics,
    });
  };

  const updateSticky = (view: EditorView) => {
    if (!outlineRef.current.length || !view.scrollDOM) return;
    const topPos = view.lineBlockAtHeight(view.scrollDOM.scrollTop + 4).from;
    const topLine = view.state.doc.lineAt(topPos).number;
    const active = outlineRef.current
      .filter((s) => s.line < topLine && s.endLine > topLine && s.depth <= 1)
      .slice(-2);
    setStickyCrumbs((prev) =>
      prev.length === active.length && prev.every((p, i) => p.id === active[i]?.id) ? prev : active,
    );
  };

  useEffect(() => {
    const element = hostRef.current;
    if (!element) return;

    const fire = (view: EditorView, kind: EditorCommandKind, pos?: number) => {
      onCommandRef.current?.(buildPayload(view, kind, pos));
      return true;
    };

    const completionSource = (context: CompletionContext) => {
      const word = context.matchBefore(/[A-Za-z_$]\w*/);
      if (!word && !context.explicit) return null;
      const prefix = word?.text.toLowerCase() ?? '';
      const pool = collectIdentifierPool(context.state);
      const options = pool
        .filter((item) => item.toLowerCase().startsWith(prefix) && item !== word?.text)
        .slice(0, 40)
        .map((label) => ({ label, type: /^[A-Z]/.test(label) ? 'class' : 'variable' }));
      return { from: word?.from ?? context.pos, options };
    };

    const lintExtension = linter(
      (view): Diagnostic[] =>
        getLocalDiagnostics(view.state, filename).map((d) => ({
          from: d.from,
          to: Math.max(d.from + 1, d.to),
          severity: d.severity,
          message: d.message,
          actions: d.fix
            ? [
                {
                  name: d.fix.label,
                  apply(v) {
                    v.dispatch({ changes: { from: d.fix!.from, to: d.fix!.to, insert: d.fix!.insert } });
                  },
                },
              ]
            : undefined,
        })),
      { delay: 450 },
    );

    const state = EditorState.create({
      doc: value,
      extensions: [
        basicSetup,
        visionField,
        lintExtension,
        autocompletion({ override: [completionSource], activateOnTyping: true }),
        keymap.of([
          indentWithTab,
          { key: 'Mod-s', run: () => { onSaveRef.current(); return true; } },
          { key: 'Ctrl-Space', run: startCompletion },
          { key: 'Ctrl-Shift-Space', run: startCompletion },
          { key: 'F12', run: (v) => fire(v, 'declaration') },
          { key: 'Shift-F12', run: (v) => fire(v, 'find-usages') },
          { key: 'Mod-b', run: (v) => fire(v, 'declaration') },
          { key: 'Mod-Alt-b', run: (v) => fire(v, 'implementation') },
          { key: 'Mod-Shift-b', run: (v) => fire(v, 'type-declaration') },
          { key: 'Mod-u', run: (v) => fire(v, 'super') },
          { key: 'Mod-Shift-t', run: (v) => fire(v, 'test') },
          { key: 'Alt-F7', run: (v) => fire(v, 'find-usages') },
          { key: 'Mod-Alt-F7', run: (v) => fire(v, 'show-usages') },
          { key: 'Alt-Space', run: (v) => fire(v, 'quick-definition') },
          { key: 'Ctrl-Shift-i', run: (v) => fire(v, 'quick-definition') },
          { key: 'F1', run: (v) => fire(v, 'quick-doc') },
          { key: 'Ctrl-q', run: (v) => fire(v, 'quick-doc') },
          { key: 'F4', run: (v) => fire(v, 'declaration') },
          { key: 'Ctrl-Alt-h', run: (v) => fire(v, 'call-hierarchy') },
          { key: 'Ctrl-h', run: (v) => fire(v, 'type-hierarchy') },
          { key: 'Mod-Shift-h', run: (v) => fire(v, 'method-hierarchy') },
          { key: 'Alt-Enter', run: (v) => fire(v, 'context-actions') },
          { key: 'Ctrl-t', run: (v) => fire(v, 'refactor-this') },
          { key: 'Ctrl-Alt-Shift-t', run: (v) => fire(v, 'refactor-this') },
          { key: 'Shift-F6', run: (v) => fire(v, 'rename') },
          { key: 'Mod-Alt-m', run: (v) => fire(v, 'extract-method') },
          { key: 'Mod-Alt-v', run: (v) => fire(v, 'extract-variable') },
          { key: 'Mod-Alt-n', run: (v) => fire(v, 'inline') },
          { key: 'Mod-F6', run: (v) => fire(v, 'change-signature') },
          { key: 'F6', run: (v) => fire(v, 'move') },
          { key: 'Mod-Backspace', run: (v) => fire(v, 'safe-delete') },
          { key: 'Mod-Delete', run: (v) => fire(v, 'safe-delete') },
          { key: 'Alt-Delete', run: (v) => fire(v, 'safe-delete') },
          { key: 'Mod-=', run: (v) => unfoldCode(v) },
          { key: 'Mod--', run: (v) => foldCode(v) },
          { key: 'Mod-NumpadAdd', run: (v) => unfoldCode(v) },
          { key: 'Mod-NumpadSubtract', run: (v) => foldCode(v) },
          { key: 'Alt-Shift-k', run: (v) => fire(v, 'add-note') },
          { key: 'Mod-Alt-Shift-c', run: (v) => fire(v, 'copy-ref') },
          { key: 'Mod-Alt-l', run: (v) => {
            const cur = v.state.doc.toString();
            const next = reformatCode(cur, filename);
            if (next !== cur) v.dispatch({ changes: { from: 0, to: cur.length, insert: next } });
            return true;
          }},
          { key: 'F2', run: (v) => nextDiagnostic(v) },
          { key: 'Mod-F8', run: (v) => fire(v, 'toggle-breakpoint') },
          { key: 'Alt-F8', run: (v) => fire(v, 'eval-expression') },
          { key: 'Mod-d', run: (v) => fire(v, 'show-diff') },
          { key: 'Mod-Alt-z', run: (v) => fire(v, 'rollback') },
          {
            key: 'Alt-ArrowUp',
            run: (v) => {
              const sel = v.state.selection.main;
              const next = expandSelectionRange(v.state, sel.from, sel.to);
              if (!next) return false;
              selectionStackRef.current.push({ from: sel.from, to: sel.to });
              v.dispatch({ selection: { anchor: next.from, head: next.to } });
              return true;
            },
          },
          {
            key: 'Alt-ArrowDown',
            run: (v) => {
              const prev = selectionStackRef.current.pop();
              if (!prev) return false;
              v.dispatch({ selection: { anchor: prev.from, head: prev.to } });
              return true;
            },
          },
        ]),
        themeCompartment.of(createThemeExtension(dark)),
        languageCompartment.of([]),
        bpCompartment.of([]),
        gitCompartment.of([]),
        blameCompartment.of([]),
        EditorView.domEventHandlers({
          mousedown(event, view) {
            if ((event.metaKey || event.ctrlKey) && event.button === 0) {
              const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
              if (pos !== null && getSymbolAtPos(view.state, pos)) {
                event.preventDefault();
                fire(view, 'declaration', pos);
                return true;
              }
            }
            return false;
          },
          contextmenu(event, view) {
            if (!onContextMenuRef.current) return false;
            event.preventDefault();
            const pos = view.posAtCoords({ x: event.clientX, y: event.clientY }) ?? view.state.selection.main.head;
            const sel = view.state.selection.main;
            const targetPos = sel.from !== sel.to ? sel.from : pos;
            const lineNum = view.state.doc.lineAt(targetPos).number;
            const endLine = sel.from !== sel.to ? view.state.doc.lineAt(sel.to).number : lineNum;
            const sym = getSymbolAtPos(view.state, pos);
            const crumbs = enclosingBreadcrumb(outlineRef.current, pos, lineNum);
            const targets = getRunnableTargets(view.state.doc.toString(), filename);
            onContextMenuRef.current({
              x: event.clientX,
              y: event.clientY,
              line: lineNum,
              endLine,
              selection: sel.from !== sel.to ? view.state.sliceDoc(sel.from, sel.to) : '',
              symbol: sym?.name,
              heritageHints: crumbs.flatMap((c) => c.heritage ?? []),
              injection: getLanguageInjectionAtPos(view.state, pos),
              runnable: targets.find((t) => t.line === lineNum) ?? null,
              breakpoint: breakpointsRef.current.find((b) => b.line === lineNum) ?? null,
              diagnostics: getLocalDiagnostics(view.state, filename).filter((d) => d.line === lineNum),
            });
            return true;
          },
          scroll(_e, view) {
            updateSticky(view);
            return false;
          },
        }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) onChangeRef.current(update.state.doc.toString());
          if (update.docChanged || update.selectionSet) {
            emitSemantics(update.state, update.docChanged);
            const sel = update.state.selection.main;
            const host = hostRef.current;
            if (onSelectionAiRef.current && host && sel.from !== sel.to) {
              const selectedText = update.state.sliceDoc(sel.from, sel.to);
              if (selectedText.trim().length >= 3) {
                const startCoords = update.view.coordsAtPos(sel.from);
                const hostRect = host.getBoundingClientRect();
                if (startCoords) {
                  const line = update.state.doc.lineAt(sel.from).number;
                  const endLine = update.state.doc.lineAt(sel.to).number;
                  const rawTop = startCoords.top - hostRect.top - 38;
                  setSelectionBar({
                    text: selectedText,
                    line,
                    endLine,
                    top: rawTop < 6 ? Math.min(hostRect.height - 42, startCoords.bottom - hostRect.top + 8) : rawTop,
                    left: Math.max(12, Math.min(hostRect.width - 340, startCoords.left - hostRect.left)),
                  });
                }
              } else {
                setSelectionBar(null);
              }
            } else {
              setSelectionBar(null);
            }
          }
          if (update.docChanged || update.viewportChanged) {
            updateSticky(update.view);
          }
        }),
      ],
    });

    const view = new EditorView({ state, parent: element });
    viewRef.current = view;
    emitSemantics(view.state, true);
    updateSticky(view);

    return () => {
      view.destroy();
      viewRef.current = null;
      outlineRef.current = [];
    };
  }, [filename]);

  // Reconfigure breakpoints, runnable targets, and note markers in gutter
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const bpByLine = new Map(breakpoints.map((b) => [b.line, b]));
    const noteLines = new Set(notes.map((n) => n.line));
    const runnableByLine = new Map(getRunnableTargets(value, filename).map((t) => [t.line, t]));

    const bpGutter = gutter({
      class: 'cm-bp-gutter',
      lineMarker(_v, line) {
        const ln = view.state.doc.lineAt(line.from).number;
        const bp = bpByLine.get(ln);
        if (bp) {
          const cls = !bp.enabled ? 'cm-bp-dot-off' : bp.logMessage ? 'cm-bp-dot-log' : 'cm-bp-dot';
          return new DotMarker(cls, bp.condition ? `Condition: ${bp.condition}` : bp.logMessage ? `Log: ${bp.logMessage}` : `Breakpoint line ${ln}`);
        }
        const runTarget = runnableByLine.get(ln);
        if (runTarget) return new TextMarker('▶', 'cm-run-marker', runTarget.label);
        if (noteLines.has(ln)) return new TextMarker('●', 'cm-note-marker', 'Agent note anchored here');
        return null;
      },
      domEventHandlers: {
        mousedown(_v, line, event) {
          const btn = (event as MouseEvent).button;
          const ln = view.state.doc.lineAt(line.from).number;
          const runTarget = runnableByLine.get(ln);
          if (runTarget && btn === 0 && !bpByLine.has(ln)) {
            onRunLineRef.current?.(runTarget);
            return true;
          }
          if (btn === 0) {
            onToggleBpRef.current?.(ln);
            return true;
          }
          return false;
        },
        contextmenu(_v, line, event) {
          const ln = view.state.doc.lineAt(line.from).number;
          const bp = bpByLine.get(ln);
          if (bp && onConfigureBpRef.current) {
            event.preventDefault();
            onConfigureBpRef.current(bp);
            return true;
          }
          return false;
        },
      },
    });
    view.dispatch({ effects: bpCompartment.reconfigure(bpGutter) });
  }, [breakpoints, notes, value, filename, bpCompartment]);

  // Live Git change bars in editor gutter
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (!gitChanges || (!gitChanges.added.length && !gitChanges.modified.length && !gitChanges.deleted.length)) {
      view.dispatch({ effects: gitCompartment.reconfigure([]) });
      return;
    }
    const addedSet = new Set(gitChanges.added);
    const modSet = new Set(gitChanges.modified);
    const delSet = new Set(gitChanges.deleted);
    const ext = gutter({
      class: 'cm-git-gutter',
      lineMarker(_v, line) {
        const ln = view.state.doc.lineAt(line.from).number;
        if (addedSet.has(ln)) return new DotMarker('cm-git-bar-add', 'Git: added line');
        if (modSet.has(ln)) return new DotMarker('cm-git-bar-mod', 'Git: modified line');
        if (delSet.has(ln)) return new DotMarker('cm-git-bar-del', 'Git: deleted lines here');
        return null;
      },
    });
    view.dispatch({ effects: gitCompartment.reconfigure(ext) });
  }, [gitChanges, gitCompartment]);

  // Inline Git Blame gutter
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (!blameLines || !blameLines.length) {
      view.dispatch({ effects: blameCompartment.reconfigure([]) });
      return;
    }
    const blameMap = new Map(blameLines.map((b) => [b.line, b]));
    const ext = gutter({
      class: 'cm-blame-gutter',
      lineMarker(_v, line) {
        const ln = view.state.doc.lineAt(line.from).number;
        const b = blameMap.get(ln);
        if (!b) return null;
        return new TextMarker(`${b.author.split(' ')[0]} · ${b.time.slice(5)}`, 'cm-blame-gutter', `${b.hash} ${b.author} (${b.time}): ${b.summary}`);
      },
    });
    view.dispatch({ effects: blameCompartment.reconfigure(ext) });
  }, [blameLines, blameCompartment]);

  // Inline Code Vision hints above declarations
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const outline = outlineRef.current;
    const builder = new RangeSetBuilder<Decoration>();
    const noteLines = new Set(notes.map((n) => n.line));
    const entries = outline
      .filter((s) => s.depth === 0 || s.kind === 'method')
      .map((sym) => {
        const count = codeVision?.[sym.name];
        const hasNote = noteLines.has(sym.line);
        if (!count?.usages && !count?.inheritors && !hasNote) return null;
        return { sym, usages: count?.usages ?? 0, inheritors: count?.inheritors ?? 0, hasNote };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x))
      .sort((a, b) => a.sym.line - b.sym.line);

    const seenLines = new Set<number>();
    const doc = view.state.doc;
    for (const item of entries) {
      // Skip annotation/decorator lines above a declaration so the hint lands on the actual declaration line.
      let targetLineNum = Math.min(item.sym.line, doc.lines);
      const maxProbe = Math.min(doc.lines, targetLineNum + 4);
      while (targetLineNum < maxProbe && !doc.line(targetLineNum).text.includes(item.sym.name)) {
        targetLineNum += 1;
      }
      if (seenLines.has(targetLineNum)) continue;
      seenLines.add(targetLineNum);
      const lineEnd = doc.line(targetLineNum).to;
      builder.add(
        lineEnd,
        lineEnd,
        Decoration.widget({
          widget: new CodeVisionWidget(
            item.sym.name,
            item.usages,
            item.inheritors,
            item.hasNote,
            (sym, action) => onVisionRef.current?.(sym, action),
          ),
          side: 1,
        }),
      );
    }
    view.dispatch({ effects: setVisionEffect.of(builder.finish()) });
    view.requestMeasure();
  }, [codeVision, notes, value, filename]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current !== value) {
      view.dispatch({ changes: { from: 0, to: current.length, insert: value } });
    }
  }, [value]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ effects: themeCompartment.reconfigure(createThemeExtension(dark)) });
  }, [dark, themeCompartment]);

  useEffect(() => {
    let cancelled = false;
    const description = detectFileLanguage(filename);
    if (!description) {
      viewRef.current?.dispatch({ effects: languageCompartment.reconfigure([]) });
      return;
    }
    void description.load().then((support) => {
      if (!cancelled && viewRef.current) {
        viewRef.current.dispatch({ effects: languageCompartment.reconfigure(support) });
        emitSemantics(viewRef.current.state, true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [filename, languageCompartment]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || !focusLine || focusLine.line <= 0 || handledFocusNonce.current === focusLine.nonce) return;
    if (view.state.doc.length === 0) return;
    handledFocusNonce.current = focusLine.nonce;
    const lineNum = Math.min(focusLine.line, view.state.doc.lines);
    const info = view.state.doc.line(lineNum);
    requestAnimationFrame(() => {
      if (viewRef.current !== view) return;
      view.dispatch({
        selection: { anchor: info.from },
        effects: EditorView.scrollIntoView(info.from, { y: 'center' }),
      });
      view.focus();
    });
  }, [focusLine, value]);

  return (
    <div className="relative min-h-0 flex-1 overflow-hidden">
      {stickyCrumbs.length > 0 && (
        <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex flex-col bg-[var(--background)]/82 px-10 py-0.5 font-mono text-[11px] text-[var(--muted-foreground)] backdrop-blur-sm">
          {stickyCrumbs.map((c) => (
            <WorkspaceButton
              key={c.id}
              type="button"
              className="pointer-events-auto truncate text-left transition-colors hover:text-[var(--foreground)]"
              onClick={() => {
                const view = viewRef.current;
                if (!view || c.line > view.state.doc.lines) return;
                const pos = view.state.doc.line(c.line).from;
                view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'start' }) });
                view.focus();
              }}
            >
              {c.kind} {c.name}
            </WorkspaceButton>
          ))}
        </div>
      )}
      <AnimatePresence>
        {selectionBar && onSelectionAiAction && (
          <motion.div
            initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.96, y: 4 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.96, y: 2 }}
            transition={{ duration: 0.14, ease: EASE_OUT }}
            className="absolute z-30 flex items-center rounded-full border-0 bg-[oklch(0.93_0_0)] p-1 shadow-[0_10px_28px_-8px_rgb(0_0_0/0.22)] dark:bg-[oklch(0.22_0_0)] dark:shadow-[0_12px_32px_-8px_rgb(0_0_0/0.68)]"
            style={{ top: selectionBar.top, left: selectionBar.left }}
            onMouseDown={(e) => e.preventDefault()}
            onPointerLeave={() => setActiveSelAction('explain')}
          >
            <LayoutGroup id="code-sel-ai-pills">
              {(['explain', 'tests', 'refactor', 'problems', 'note'] as const).map((action) => {
                const isActive = activeSelAction === action;
                return (
                  <WorkspaceButton
                    key={action}
                    type="button"
                    onPointerEnter={() => setActiveSelAction(action)}
                    onClick={(e) => {
                      const hostRect = hostRef.current?.getBoundingClientRect();
                      const btnRect = e.currentTarget.getBoundingClientRect();
                      const current: CodeSelectionRect = hostRect
                        ? {
                            ...selectionBar,
                            anchor: {
                              top: btnRect.top - hostRect.top,
                              left: btnRect.left - hostRect.left,
                              width: btnRect.width,
                              height: btnRect.height,
                              hostWidth: hostRect.width,
                              hostHeight: hostRect.height,
                            },
                          }
                        : selectionBar;
                      setSelectionBar(null);
                      onSelectionAiAction(action, current);
                    }}
                    className={`relative rounded-full px-3 py-1 text-[12px] font-medium transition-colors ${
                      isActive ? 'text-background' : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {isActive && (
                      <motion.span
                        layoutId="code-sel-ai-pill-bg"
                        transition={reduce ? { duration: 0 } : { type: 'spring', stiffness: 520, damping: 38, mass: 0.8 }}
                        className="absolute inset-0 rounded-full bg-foreground"
                      />
                    )}
                    <span className="relative z-10">
                      {action === 'explain' ? 'Explain' : action === 'tests' ? 'Tests' : action === 'refactor' ? 'Refactor' : action === 'problems' ? 'Problems' : 'Note'}
                    </span>
                  </WorkspaceButton>
                );
              })}
            </LayoutGroup>
          </motion.div>
        )}
      </AnimatePresence>
      <div ref={hostRef} className="code-editor h-full" aria-label={`Code editor for ${filename}`} />
    </div>
  );
}

const PREVIEW_HIGHLIGHT_LINE = Decoration.line({
  attributes: { style: 'background: color-mix(in oklab, var(--foreground) 7%, transparent);' },
});

export function CodePreview({
  filename,
  value,
  dark,
  highlightLine,
  className,
}: {
  filename: string;
  value: string;
  dark: boolean;
  highlightLine?: number;
  className?: string;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const themeCompartment = useMemo(() => new Compartment(), []);
  const languageCompartment = useMemo(() => new Compartment(), []);
  const highlightCompartment = useMemo(() => new Compartment(), []);

  useEffect(() => {
    const element = hostRef.current;
    if (!element) return;

    const state = EditorState.create({
      doc: value,
      extensions: [
        lineNumbers(),
        EditorState.readOnly.of(true),
        EditorView.editable.of(false),
        themeCompartment.of(createThemeExtension(dark)),
        languageCompartment.of([]),
        highlightCompartment.of([]),
      ],
    });

    const view = new EditorView({ state, parent: element });
    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current !== value) {
      view.dispatch({ changes: { from: 0, to: current.length, insert: value } });
    }
  }, [value]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: themeCompartment.reconfigure(createThemeExtension(dark)),
    });
  }, [dark, themeCompartment]);

  useEffect(() => {
    let cancelled = false;
    const description = detectFileLanguage(filename);
    if (!description) {
      viewRef.current?.dispatch({ effects: languageCompartment.reconfigure([]) });
      return;
    }
    void description.load().then((support) => {
      if (!cancelled) {
        viewRef.current?.dispatch({ effects: languageCompartment.reconfigure(support) });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [filename, languageCompartment]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (!highlightLine || highlightLine <= 0 || view.state.doc.lines === 0) {
      view.dispatch({ effects: highlightCompartment.reconfigure([]) });
      if (view.scrollDOM) view.scrollDOM.scrollTop = 0;
      return;
    }
    const lineNum = Math.min(highlightLine, view.state.doc.lines);
    const info = view.state.doc.line(lineNum);
    const deco = Decoration.set([PREVIEW_HIGHLIGHT_LINE.range(info.from)]);
    view.dispatch({
      effects: [
        highlightCompartment.reconfigure(EditorView.decorations.of(deco)),
        EditorView.scrollIntoView(info.from, { y: 'center' }),
      ],
    });
  }, [highlightCompartment, highlightLine, value]);

  return (
    <div
      ref={hostRef}
      className={className}
      aria-label={`Code preview for ${filename}`}
    />
  );
}
