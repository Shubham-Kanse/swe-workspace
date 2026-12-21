import { useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/motion/dropdown-menu';

export interface ContextMenuItem {
  id: string;
  label: string;
  shortcut?: string;
  disabled?: boolean;
  danger?: boolean;
  separator?: boolean;
  onSelect?: () => void;
  children?: ContextMenuItem[];
}

const PANEL_CLASS = 'min-w-[220px] max-w-[calc(100vw-16px)]';
const ITEM_CLASS = 'min-h-8 px-2.5 py-1.5 text-[12px]';

function MenuItems({ items }: { items: ContextMenuItem[] }) {
  return items.map((item) => {
    if (item.separator) return <DropdownMenuSeparator key={item.id} />;
    if (item.children?.length) {
      return (
        <DropdownMenuSub key={item.id}>
          <DropdownMenuSubTrigger disabled={item.disabled} className={ITEM_CLASS} textValue={item.label}>
            <span className="min-w-0 flex-1 truncate">{item.label}</span>
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className={`${PANEL_CLASS} z-[1201]`}>
            <MenuItems items={item.children} />
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      );
    }
    return (
      <DropdownMenuItem
        key={item.id}
        disabled={item.disabled}
        tone={item.danger ? 'destructive' : 'default'}
        textValue={item.label}
        onSelect={item.onSelect}
        className={ITEM_CLASS}
      >
        <span className="min-w-0 flex-1 truncate">{item.label}</span>
        {item.shortcut && <DropdownMenuShortcut className="shrink-0 font-mono text-[10px]">{item.shortcut}</DropdownMenuShortcut>}
      </DropdownMenuItem>
    );
  });
}

/** CodeMirror and the file tree supply a pointer position instead of a DOM trigger. */
export function EditorContextMenu({ open, x, y, items, onClose }: {
  open: boolean;
  x: number;
  y: number;
  items: ContextMenuItem[];
  onClose: () => void;
}) {
  const previousFocus = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    if (open && document.activeElement instanceof HTMLElement) {
      previousFocus.current = document.activeElement;
    }
  }, [open]);

  return createPortal(
    <DropdownMenu key={`${x}:${y}`} open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DropdownMenuTrigger>
        <span
          tabIndex={-1}
          className="pointer-events-none fixed size-px overflow-hidden opacity-0"
          style={{ left: x, top: y }}
          onFocus={() => {
            if (!open && previousFocus.current?.isConnected) {
              previousFocus.current.focus({ preventScroll: true });
            }
          }}
        >
          Context menu
        </span>
      </DropdownMenuTrigger>
      <DropdownMenuContent sideOffset={0} className={`${PANEL_CLASS} z-[1200]`}>
        <MenuItems items={items} />
      </DropdownMenuContent>
    </DropdownMenu>,
    document.body,
  );
}
