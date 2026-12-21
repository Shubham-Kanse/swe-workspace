import type { ReactNode } from 'react';
import { useId } from 'react';
import { X } from '@/components/icons';
import { Button, StatefulButton } from '@/components/motion/button';
import { WorkspaceDialog } from '@/components/ui/workspace-dialog';

export function ConfirmDialog({
  title,
  description,
  icon,
  confirmLabel = 'Delete',
  loadingText = 'Deleting…',
  pending = false,
  error = '',
  onConfirm,
  onClose,
}: {
  title: string;
  description: string;
  icon?: ReactNode;
  confirmLabel?: string;
  loadingText?: string;
  pending?: boolean;
  error?: string;
  onConfirm: () => void | Promise<void>;
  onClose: () => void;
}) {
  const titleId = useId();
  return (
    <WorkspaceDialog
      className="session-confirm-dialog"
      aria-labelledby={titleId}
      dismissible={!pending}
      onClose={() => { if (!pending) onClose(); }}
    >
      <div className="folder-dialog-content">
        <header className="folder-dialog-header">
          <div className="folder-dialog-title">
            {icon}
            <h2 id={titleId}>{title}</h2>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            title="Close"
            aria-label="Close confirmation"
            disabled={pending}
            onClick={onClose}
          >
            <X size={17} />
          </Button>
        </header>
        <p className="session-confirm-body">{description}</p>
        {error && <p className="session-error" role="alert">{error}</p>}
        <footer className="folder-dialog-footer session-launcher-footer">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-9 px-3 text-[13px]"
            disabled={pending}
            onClick={onClose}
          >
            Cancel
          </Button>
          <StatefulButton
            type="button"
            size="sm"
            className="session-confirm-remove h-9 px-3.5 text-[13px]"
            state={pending ? 'loading' : 'idle'}
            loadingText={loadingText}
            onClick={() => void onConfirm()}
          >
            {confirmLabel}
          </StatefulButton>
        </footer>
      </div>
    </WorkspaceDialog>
  );
}
