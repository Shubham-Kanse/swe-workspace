import Markdown from 'react-markdown';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';
import { MarkdownCodeBlock } from '@/components/ui/markdown-code-block';

const readmeSchema = {
  ...defaultSchema,
  tagNames: [...(defaultSchema.tagNames ?? []), 'picture', 'source'],
  attributes: {
    ...defaultSchema.attributes,
    div: [...(defaultSchema.attributes?.div ?? []), 'align'],
    p: [...(defaultSchema.attributes?.p ?? []), 'align'],
    h1: [...(defaultSchema.attributes?.h1 ?? []), 'align'],
    h2: [...(defaultSchema.attributes?.h2 ?? []), 'align'],
    h3: [...(defaultSchema.attributes?.h3 ?? []), 'align'],
    td: [...(defaultSchema.attributes?.td ?? []), 'align'],
    th: [...(defaultSchema.attributes?.th ?? []), 'align'],
    details: [...(defaultSchema.attributes?.details ?? []), 'open'],
    img: [...(defaultSchema.attributes?.img ?? []), 'width', 'height', 'align'],
    source: ['srcSet', 'srcset', 'media', 'type', 'sizes'],
  },
};

function resolveAssetUrl(root: string, raw?: string, basePath?: string) {
  if (!raw) return raw;
  const trimmed = raw.trim();
  if (!trimmed || /^(?:https?:|data:|blob:|mailto:|#)/i.test(trimmed)) return trimmed;
  let assetPath = trimmed;
  if (basePath && !trimmed.startsWith('/')) {
    const baseParts = basePath.split('/').filter(Boolean);
    for (const part of trimmed.split('/')) {
      if (!part || part === '.') continue;
      if (part === '..') baseParts.pop();
      else baseParts.push(part);
    }
    assetPath = baseParts.join('/');
  }
  const query = new URLSearchParams({ root, action: 'raw', path: assetPath });
  return `/api/repository?${query}`;
}

function resolveSrcSet(root: string, srcSet?: string, basePath?: string) {
  if (!srcSet) return srcSet;
  return srcSet
    .split(',')
    .map((entry) => {
      const parts = entry.trim().split(/\s+/);
      if (!parts[0]) return entry;
      parts[0] = resolveAssetUrl(root, parts[0], basePath) ?? parts[0];
      return parts.join(' ');
    })
    .join(', ');
}

export default function MarkdownView({ content, root, basePath }: { content: string; root: string; basePath?: string }) {
  return (
    <div className="markdown-body">
      <Markdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeRaw, [rehypeSanitize, readmeSchema]]}
        components={{
          pre: MarkdownCodeBlock,
          a: ({ node: _node, href, ...props }) =>
            href?.startsWith('#') ? (
              <a href={href} {...props} />
            ) : (
              <a href={href} {...props} target="_blank" rel="noopener noreferrer" />
            ),
          img: ({ node: _node, src, alt, ...props }) => (
            <img src={resolveAssetUrl(root, src, basePath)} alt={alt ?? ''} {...props} />
          ),
          source: ({ node: _node, srcSet, ...props }) => (
            <source srcSet={resolveSrcSet(root, srcSet, basePath)} {...props} />
          ),
        }}
      >
        {content}
      </Markdown>
    </div>
  );
}
