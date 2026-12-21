import { Loader } from '@/components/motion/loader';
import { useRef } from 'react';
import { KeyRound, RefreshCw } from 'lucide-react';
import { useAgentAuth } from './agent-auth-api';
import { AgentAuthCard } from '@/components/agents/agent-auth-panel';
import { Button } from '@/components/motion/button';
import { useScrollMemory } from '@/lib/hooks/use-scroll-memory';

export default function AccountsSetup() {
  const { providers, loading, refresh } = useAgentAuth();
  const scrollRef = useRef<HTMLDivElement>(null);
  useScrollMemory(scrollRef, 'swe-accounts-scroll', providers.length > 0);

  return (
    <div className="content-view">
      <header className="content-heading">
        <div>
          <h2>Accounts</h2>
          <p>Sign in, switch methods, or sign out of installed agent CLIs</p>
        </div>
        <div className="setup-header-actions">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8 rounded-full"
            title="Refresh account status"
            aria-label="Refresh account status"
            disabled={loading}
            onClick={() => void refresh()}
          >
            <RefreshCw size={14} className={loading ? 'folder-loading' : ''} />
          </Button>
        </div>
      </header>

      <div ref={scrollRef} className="setup-skills-scroll">
        <section className="setup-subsection">
          <h3 className="setup-subsection-title">Installed agents</h3>
          {loading && !providers.length ? (
            <div className="view-empty">
              <Loader variant="spinner" size={20} />
              <p>Checking installed agent accounts…</p>
            </div>
          ) : providers.length > 0 ? (
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
              {providers.map((auth) => (
                <AgentAuthCard key={auth.provider} auth={auth} compact onChanged={refresh} />
              ))}
            </div>
          ) : (
            <div className="view-empty">
              <KeyRound size={24} strokeWidth={1.5} />
              <p>No supported agent CLIs detected on this machine.</p>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
