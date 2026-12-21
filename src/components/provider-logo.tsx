import claudeCodeLogo from '@lobehub/icons-static-svg/icons/claudecode.svg';
import codexLogo from '@lobehub/icons-static-svg/icons/codex.svg';
import cursorLogo from '@lobehub/icons-static-svg/icons/cursor.svg';
import kiroLogo from '@lobehub/icons-static-svg/icons/kiro.svg';
import openCodeLogo from '@lobehub/icons-static-svg/icons/opencode.svg';
import { Terminal } from '@/components/icons';

const providerLogos: Record<string, string> = {
  claude: claudeCodeLogo,
  codex: codexLogo,
  cursor: cursorLogo,
  kiro: kiroLogo,
  opencode: openCodeLogo,
};

export function ProviderLogo({ provider, size = 16 }: { provider: string; size?: number }) {
  const src = providerLogos[provider];
  if (!src) return <Terminal size={size} aria-hidden />;
  return (
    <span
      aria-hidden
      style={{
        display: 'inline-block',
        flexShrink: 0,
        width: size,
        height: size,
        backgroundColor: 'currentColor',
        WebkitMaskImage: `url("${src}")`,
        maskImage: `url("${src}")`,
        WebkitMaskRepeat: 'no-repeat',
        maskRepeat: 'no-repeat',
        WebkitMaskPosition: 'center',
        maskPosition: 'center',
        WebkitMaskSize: 'contain',
        maskSize: 'contain',
      }}
    />
  );
}
