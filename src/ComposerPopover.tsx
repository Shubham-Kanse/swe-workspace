import { Popover } from '@base-ui/react/popover';
import type { ReactElement, ReactNode, RefObject } from 'react';

export default function ComposerPopover({ anchor, children, open, onOpenChange, trigger, label }: {
  anchor?: RefObject<HTMLDivElement | null>;
  children: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger?: ReactElement;
  label: string;
}) {
  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      {trigger && <Popover.Trigger render={trigger} />}
      <Popover.Portal>
        <Popover.Positioner anchor={anchor} side="top" align="end" sideOffset={8} collisionPadding={12} className="composer-positioner">
          <Popover.Popup className="surface-popover composer-popup" aria-label={label}>{children}</Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
