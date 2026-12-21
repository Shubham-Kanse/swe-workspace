import { useEffect, useRef, useState } from 'react';

const storageKey = 'swe-sidebar-width';
const DEFAULT_WIDTH = 240;
const MIN_WIDTH = DEFAULT_WIDTH;
const MAX_WIDTH = 540;

function readWidth(): number {
  try {
    const raw = Number(localStorage.getItem(storageKey));
    return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_WIDTH;
  } catch {
    return DEFAULT_WIDTH;
  }
}

export function useSidebarWidth() {
  const [width, setWidth] = useState(readWidth);
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);

  useEffect(() => {
    const resize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, String(width));
    } catch {
      /* Storage is optional. */
    }
  }, [width]);

  const minimum = MIN_WIDTH;
  const maximum = Math.max(minimum, Math.min(MAX_WIDTH, viewportWidth - 320));
  const clamp = (next: number) => Math.round(Math.max(minimum, Math.min(maximum, next)));

  return {
    minimum,
    maximum,
    size: clamp(width),
    resize: (next: number) => setWidth(clamp(next)),
    reset: () => setWidth(DEFAULT_WIDTH),
  };
}

export function SidebarSplitter({ layout }: { layout: ReturnType<typeof useSidebarWidth> }) {
  const start = useRef<{ pointer: number; coordinate: number; size: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  return (
    <div
      role="separator"
      tabIndex={0}
      title="Resize navigation sidebar width"
      aria-label="Resize navigation sidebar width"
      aria-orientation="vertical"
      aria-valuemin={layout.minimum}
      aria-valuemax={layout.maximum}
      aria-valuenow={layout.size}
      className={`sidebar-splitter${dragging ? ' dragging' : ''}`}
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary) return;
        start.current = { pointer: event.pointerId, coordinate: event.clientX, size: layout.size };
        event.currentTarget.focus();
        event.currentTarget.setPointerCapture(event.pointerId);
        setDragging(true);
      }}
      onPointerMove={(event) => {
        const drag = start.current;
        if (drag?.pointer !== event.pointerId) return;
        layout.resize(drag.size + event.clientX - drag.coordinate);
      }}
      onLostPointerCapture={() => {
        start.current = null;
        setDragging(false);
      }}
      onDoubleClick={() => layout.reset()}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 40 : 10;
        const size = {
          ArrowRight: layout.size + step,
          ArrowLeft: layout.size - step,
          Home: layout.minimum,
          End: layout.maximum,
        }[event.key];
        if (size === undefined) return;
        event.preventDefault();
        layout.resize(size);
      }}
    />
  );
}
