"use client";

import type { ReactNode } from "react";
import {
  Select as MotionSelect,
  SelectContent as MotionSelectContent,
  SelectItem as MotionSelectItem,
  SelectTrigger as MotionSelectTrigger,
  SelectValue as MotionSelectValue,
} from "@/components/motion/select";

export interface CompatSelectProps {
  value?: string | null;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  disabled?: boolean;
  sound?: boolean;
  name?: string;
  required?: boolean;
  items?: { value: string; label: string }[];
  className?: string;
  children: ReactNode;
}

export function Select({ value, items: _items, ...props }: CompatSelectProps) {
  return <MotionSelect value={value ?? undefined} {...props} />;
}

export function SelectContent({
  container: _container,
  align: _align,
  ...props
}: {
  container?: unknown;
  align?: unknown;
  className?: string;
  children: ReactNode;
}) {
  return <MotionSelectContent {...props} />;
}

export const SelectItem = MotionSelectItem;
export const SelectTrigger = MotionSelectTrigger;
export const SelectValue = MotionSelectValue;
