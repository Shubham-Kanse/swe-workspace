import { Children, isValidElement, lazy, Suspense, type ReactElement } from 'react';
import type { Components } from 'react-markdown';
import type { AgentCodeLanguage } from '@/components/agents/agent-code';

const CodeBlock = lazy(() => import('@/components/agents/code-block').then((module) => ({ default: module.CodeBlock })));

const LANGUAGE_ALIASES: Record<string, AgentCodeLanguage> = {
  bash: 'bash', sh: 'bash', shell: 'bash', zsh: 'bash',
  diff: 'diff', patch: 'diff', json: 'json', tsx: 'tsx', jsx: 'tsx',
  ts: 'typescript', typescript: 'typescript', js: 'typescript', javascript: 'typescript',
};

/** Render Markdown code fences with the same beUI code surface used by agents. */
export const MarkdownCodeBlock: NonNullable<Components['pre']> = ({ node: _node, children, ...props }) => {
  const elements = Children.toArray(children);
  const child = elements.length === 1 && isValidElement(elements[0]) ? elements[0] as ReactElement<{ className?: string; children?: unknown }> : null;
  if (child?.type !== 'code' || typeof child.props.children !== 'string') {
    return <pre {...props}>{children}</pre>;
  }
  const language = /\blanguage-([\w+-]+)/.exec(child.props.className ?? '')?.[1]?.toLowerCase();
  const code = child.props.children.replace(/\n$/, '');
  return (
    <Suspense fallback={<pre {...props}>{children}</pre>}>
      <CodeBlock
        code={code}
        language={language ? LANGUAGE_ALIASES[language] ?? 'text' : 'text'}
        filename={language && !LANGUAGE_ALIASES[language] ? language : undefined}
        status="complete"
        showLineNumbers={false} showStatus={false}
        className="workspace-markdown-code my-2"
      />
    </Suspense>
  );
};
