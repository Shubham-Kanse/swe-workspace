import { Button } from '@/components/motion/button/base';
import type { ComponentProps } from 'react';

/** Use beUI's press and focus behavior with the workspace's existing density classes. */
export function WorkspaceButton({ className, ...props }: ComponentProps<typeof Button>) {
  return <Button variant="ghost" className={`h-auto min-h-0 justify-normal rounded-none bg-transparent p-0 text-[length:inherit] leading-[inherit] font-[weight:inherit] text-inherit hover:bg-transparent ${className ?? ''}`} {...props} />;
}
