import { Code2, Eye } from 'lucide-react';
import { Tabs, TabsList, TabsTrigger } from '@/components/motion/tabs';

export function CodeViewTabs({ preview, onPreviewChange, label }: {
  preview: boolean;
  onPreviewChange: (preview: boolean) => void;
  label: string;
}) {
  return (
    <Tabs<'code' | 'preview'>
      value={preview ? 'preview' : 'code'}
      onValueChange={(value) => onPreviewChange(value === 'preview')}
      variant="segment"
      className="shrink-0"
    >
      <TabsList aria-label={label} className="bg-muted/70 p-0.5">
        <TabsTrigger value="code" aria-label="Code" title="Code" className="size-6 p-0">
          <Code2 size={13} strokeWidth={1.75} />
        </TabsTrigger>
        <TabsTrigger value="preview" aria-label="Preview" title="Preview" className="size-6 p-0">
          <Eye size={13} strokeWidth={1.75} />
        </TabsTrigger>
      </TabsList>
    </Tabs>
  );
}
