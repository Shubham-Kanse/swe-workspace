import { Dialog } from '@base-ui/react/dialog';
import type { ComponentProps } from 'react';

export function WorkspaceDialog({ children, className = '', onClose, dismissible = true, stacked = false, ...popup }: ComponentProps<typeof Dialog.Popup> & {
  onClose: () => void;
  dismissible?: boolean;
  stacked?: boolean;
}) {
  return (
    <Dialog.Root open onOpenChange={(open, details) => {
      if (open) return;
      if (dismissible) onClose();
      else details.cancel();
    }}>
      <Dialog.Portal>
        <Dialog.Backdrop className={`workspace-dialog-backdrop${stacked ? ' stacked' : ''}`} />
        <Dialog.Popup {...popup} className={`surface-panel folder-dialog${stacked ? ' stacked' : ''} ${className}`}>{children}</Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
