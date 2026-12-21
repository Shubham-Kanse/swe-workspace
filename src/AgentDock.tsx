import { useEffect, useRef, useState } from 'react';

type Dock = 'right' | 'bottom';
type DockSettings = { dock: Dock; width: number; height: number };
const storageKey = 'swe-agent-dock';
const defaults: DockSettings = { dock: 'right', width: 360, height: 330 };

function readSettings(): DockSettings {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? '{}') ?? {};
    return {
      dock: saved.dock === 'bottom' ? 'bottom' : 'right',
      width: Number.isFinite(saved.width) ? saved.width : defaults.width,
      height: Number.isFinite(saved.height) ? saved.height : defaults.height,
    };
  } catch {
    return defaults;
  }
}

export function useAgentDock(sidebarOpen: boolean, sidebarWidth?: number) {
  const [settings, setSettings] = useState(readSettings);
  const [viewport, setViewport] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }));
  useEffect(() => {
    const resize = () => setViewport({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(settings)); } catch { /* Storage is optional. */ }
  }, [settings]);

  const bottom = settings.dock === 'bottom';
  const minimum = bottom ? 200 : 260;
  const sidebar = sidebarOpen ? (sidebarWidth ?? (viewport.width < 1100 ? 220 : 240)) : 0;
  const maximum = Math.max(minimum, bottom
    ? Math.min(viewport.height - 105, Math.round(viewport.height * 0.8))
    : viewport.width < 768 ? viewport.width - 22 : viewport.width - sidebar - 276);
  const dimension = bottom ? 'height' : 'width';
  const clamp = (size: number) => Math.round(Math.max(minimum, Math.min(maximum, size)));
  return {
    dock: settings.dock,
    minimum,
    maximum,
    size: clamp(settings[dimension]),
    resize: (size: number) => setSettings((previous) => ({ ...previous, [dimension]: clamp(size) })),
    toggle: () => setSettings((previous) => ({ ...previous, dock: previous.dock === 'right' ? 'bottom' : 'right' })),
  };
}

export function AgentSplitter({ layout }: { layout: ReturnType<typeof useAgentDock> }) {
  const start = useRef<{ pointer: number; coordinate: number; size: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const bottom = layout.dock === 'bottom';
  const label = bottom ? 'Resize agent panel height' : 'Resize agent panel width';
  return (
    <div
      role="separator"
      tabIndex={0}
      title={label}
      aria-label={label}
      aria-controls="agent-panel"
      aria-orientation={bottom ? 'horizontal' : 'vertical'}
      aria-valuemin={layout.minimum}
      aria-valuemax={layout.maximum}
      aria-valuenow={layout.size}
      className={`agent-splitter${dragging ? ' dragging' : ''}`}
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary) return;
        start.current = { pointer: event.pointerId, coordinate: bottom ? event.clientY : event.clientX, size: layout.size };
        event.currentTarget.focus();
        event.currentTarget.setPointerCapture(event.pointerId);
        setDragging(true);
      }}
      onPointerMove={(event) => {
        const drag = start.current;
        if (drag?.pointer !== event.pointerId) return;
        layout.resize(drag.size + drag.coordinate - (bottom ? event.clientY : event.clientX));
      }}
      onLostPointerCapture={() => { start.current = null; setDragging(false); }}
      onDoubleClick={() => layout.resize(bottom ? defaults.height : defaults.width)}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 40 : 10;
        const increase = bottom ? 'ArrowUp' : 'ArrowLeft';
        const decrease = bottom ? 'ArrowDown' : 'ArrowRight';
        const size = { [increase]: layout.size + step, [decrease]: layout.size - step, Home: layout.minimum, End: layout.maximum }[event.key];
        if (size === undefined) return;
        event.preventDefault();
        layout.resize(size);
      }}
    />
  );
}
