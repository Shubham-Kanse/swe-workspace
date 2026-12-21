import { forwardRef, type TextareaHTMLAttributes } from 'react';
import { Input, type InputProps } from '@/components/motion/input';
import { cn } from '@/lib/utils';

/** Compact beUI fields for tool panels and workspace forms. */
export const WorkspaceInput = forwardRef<HTMLInputElement, InputProps>(function WorkspaceInput(
  { classNames, ...props }, ref,
) {
  return (
    <Input
      {...props}
      ref={ref}
      classNames={{
        ...classNames,
        label: cn('text-xs', classNames?.label),
        field: cn('h-9 bg-background', classNames?.field),
        input: cn('text-[13px] leading-5', classNames?.input),
      }}
    />
  );
});

/** Multiline counterpart to beUI Input, using the same focus and surface tokens. */
export const WorkspaceTextarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(
  function WorkspaceTextarea({ className, ...props }, ref) {
    return (
      <textarea
        {...props}
        ref={ref}
        className={cn(
          'w-full min-w-0 resize-y rounded-[var(--radius)] border border-border bg-background px-3 py-2.5 text-[13px] leading-5 text-foreground caret-foreground outline-none transition-colors duration-200 placeholder:text-muted-foreground/60 focus:border-foreground/40 focus:ring-2 focus:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-60',
          className,
        )}
      />
    );
  },
);
