"use client";
import { WorkspaceButton } from '@/components/ui/workspace-button';

import { Check, Copy, ExternalLink, Loader2, LogIn, LogOut, X } from "lucide-react";
import { useEffect, useState } from "react";
import {
  cancelAgentLogin,
  logoutAgent,
  startAgentLogin,
  type AgentAuthStatus,
} from "@/agent-auth-api";
import { ThinkingShimmer } from "@/components/agents/loading-states/thinking-shimmer";
import { AnimatedBadge } from "@/components/motion/animated-badge";
import { Button } from "@/components/motion/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/motion/card";
import { Input } from "@/components/motion/input";
import { ProviderLogo } from "@/components/provider-logo";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { cn } from "@/lib/utils";

function providerSubtitle(auth: AgentAuthStatus): string {
  if (auth.loggedIn) {
    return [auth.account, auth.method, auth.plan].filter(Boolean).join(" · ") || "Connected";
  }
  if (auth.provider === "kiro") return "Builder ID, GitHub, Google, or Pro SSO";
  if (auth.provider === "claude") return "Claude account, Console, or SSO";
  if (auth.provider === "codex") return "ChatGPT or OpenAI API key";
  return `Sign in to start using ${auth.label}`;
}

export function AgentAuthControls({
  auth,
  compact = false,
  centered = false,
  hideAccountSummary = false,
  onChanged,
  onSignedIn,
}: {
  auth: AgentAuthStatus;
  compact?: boolean;
  centered?: boolean;
  hideAccountSummary?: boolean;
  onChanged?: () => void | Promise<void>;
  onSignedIn?: () => void | Promise<void>;
}) {
  const defaultMode = auth.modes[0]?.id ?? "";
  const [mode, setMode] = useState(defaultMode);
  const [showModes, setShowModes] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [identityProvider, setIdentityProvider] = useState("");
  const [region, setRegion] = useState("");
  const [email, setEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [copiedCode, setCopiedCode] = useState(false);
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState("");

  useEffect(() => {
    if (!auth.modes.some((item) => item.id === mode)) {
      setMode(auth.modes[0]?.id ?? "");
    }
  }, [auth.modes, mode]);

  const flow = auth.flow;
  const isRunning = flow?.state === "running";

  useEffect(() => {
    if (auth.loggedIn && flow?.state === "success") {
      setApiKey("");
      void onSignedIn?.();
    }
  }, [auth.loggedIn, flow?.state, onSignedIn]);

  if (!auth.supportsAuth) {
    return (
      <p className="text-[11px] text-muted-foreground">
        Managed directly through the {auth.label} CLI.
      </p>
    );
  }

  async function handleSignIn(selectedMode = mode || defaultMode) {
    setError("");
    setSubmitting(true);
    try {
      const next = await startAgentLogin({
        provider: auth.provider,
        mode: selectedMode,
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        ...(identityProvider.trim() ? { identityProvider: identityProvider.trim() } : {}),
        ...(region.trim() ? { region: region.trim() } : {}),
        ...(email.trim() ? { email: email.trim() } : {}),
      });
      await onChanged?.();
      if (next.loggedIn) {
        setApiKey("");
        await onSignedIn?.();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : `Could not sign in to ${auth.label}.`);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCancel() {
    setError("");
    try {
      await cancelAgentLogin(auth.provider);
      await onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not cancel sign-in.");
    }
  }

  async function handleSignOut() {
    setSignOutError("");
    setSigningOut(true);
    try {
      await logoutAgent(auth.provider);
      setConfirmSignOut(false);
      await onChanged?.();
    } catch (err) {
      setSignOutError(err instanceof Error ? err.message : `Could not sign out of ${auth.label}.`);
    } finally {
      setSigningOut(false);
    }
  }

  async function copyCode(code: string) {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 1600);
    } catch {
      // Clipboard may be unavailable.
    }
  }

  const activeError = error || (flow?.state === "error" ? flow.message : "");
  const modesExpanded = showModes || !compact;
  const activeModeObj = auth.modes.find((item) => item.id === mode);

  return (
    <div className={cn("w-full space-y-2.5", compact && "space-y-2", centered && "max-w-xs text-center")}>
      {isRunning ? (
        <div className="space-y-2.5 rounded-xl bg-foreground/[0.045] p-3 text-left">
          <div className="flex items-center justify-between gap-2">
            <ThinkingShimmer className="text-xs">
              {flow.code ? "Confirm the code in your browser…" : "Waiting for browser sign-in…"}
            </ThinkingShimmer>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-6 rounded-full px-2 text-[11px] text-muted-foreground"
              onClick={() => void handleCancel()}
            >
              <X className="size-3" />
              <span>Cancel</span>
            </Button>
          </div>

          {flow.code && (
            <div className="flex items-center justify-between gap-2 rounded-lg bg-background/60 px-2.5 py-1.5">
              <span className="font-mono text-xs font-medium tracking-wider text-foreground">
                {flow.code}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 rounded-full px-2 text-[11px]"
                onClick={() => void copyCode(flow.code!)}
              >
                {copiedCode ? (
                  <>
                    <Check className="size-3 text-emerald-500" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="size-3" />
                    <span>Copy</span>
                  </>
                )}
              </Button>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {flow.url && (
              <a
                href={flow.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-7 items-center gap-1.5 rounded-full bg-foreground px-3 text-[11px] font-medium text-background transition-opacity hover:opacity-85"
              >
                <span>Open browser</span>
                <ExternalLink className="size-3" />
              </a>
            )}
            {flow.message && !flow.code && (
              <span className="min-w-0 truncate text-[11px] text-muted-foreground">
                {flow.message}
              </span>
            )}
          </div>
        </div>
      ) : auth.loggedIn ? (
        <div className={cn("flex items-center gap-2", hideAccountSummary ? "justify-end" : "flex-wrap justify-between")}>
          {!hideAccountSummary && (
            <div className="min-w-0 truncate text-[12px] text-muted-foreground">
              {providerSubtitle(auth)}
            </div>
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 rounded-full px-2.5 text-[11px] text-muted-foreground hover:text-foreground"
            onClick={() => {
              setSignOutError("");
              setConfirmSignOut(true);
            }}
          >
            <LogOut className="size-3" />
            <span>Sign out</span>
          </Button>
        </div>
      ) : (
        <div className={cn("space-y-2.5", centered && "flex flex-col items-center")}>
          {auth.modes.length > 1 && modesExpanded && (
            <div
              className={cn("flex flex-wrap gap-1", centered && "justify-center")}
              role="radiogroup"
              aria-label={`${auth.label} sign-in method`}
            >
              {auth.modes.map((option) => {
                const selected = option.id === mode;
                return (
                  <WorkspaceButton
                    key={option.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    title={option.description}
                    onClick={() => {
                      setMode(option.id);
                      setError("");
                    }}
                    className={cn(
                      "rounded-full px-2.5 py-1 text-[11px] transition-colors",
                      selected
                        ? "bg-foreground text-background font-medium"
                        : "bg-foreground/[0.06] text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {option.label}
                  </WorkspaceButton>
                );
              })}
            </div>
          )}

          {auth.provider === "codex" && mode === "apiKey" && modesExpanded && (
            <Input
              type="password"
              value={apiKey}
              onChange={setApiKey}
              placeholder="sk-..."
              aria-label="OpenAI API key"
              autoComplete="off"
              classNames={{
                root: "w-full text-left",
                field: "h-8 rounded-xl border-0 bg-foreground/[0.06] text-xs",
                input: "font-mono text-xs",
              }}
            />
          )}

          {auth.provider === "kiro" && mode === "pro" && modesExpanded && (
            <div className="grid w-full gap-1.5 text-left sm:grid-cols-2">
              <Input
                value={identityProvider}
                onChange={setIdentityProvider}
                placeholder="Start URL (optional)"
                aria-label="Identity Center start URL"
                classNames={{
                  field: "h-8 rounded-xl border-0 bg-foreground/[0.06] text-xs",
                  input: "text-xs",
                }}
              />
              <Input
                value={region}
                onChange={setRegion}
                placeholder="Region (optional)"
                aria-label="AWS region"
                classNames={{
                  field: "h-8 rounded-xl border-0 bg-foreground/[0.06] text-xs",
                  input: "text-xs",
                }}
              />
            </div>
          )}

          {auth.provider === "claude" && mode === "sso" && modesExpanded && (
            <Input
              type="email"
              value={email}
              onChange={setEmail}
              placeholder="Work email (optional)"
              aria-label="Work email"
              classNames={{
                root: "w-full text-left",
                field: "h-8 rounded-xl border-0 bg-foreground/[0.06] text-xs",
                input: "text-xs",
              }}
            />
          )}

          <div className={cn("flex flex-wrap items-center gap-2", centered && "justify-center")}>
            <Button
              type="button"
              size="sm"
              disabled={submitting}
              className="h-8 rounded-full px-3.5 text-xs font-medium"
              onClick={() => void handleSignIn()}
            >
              {submitting ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <LogIn className="size-3.5" />
              )}
              <span>
                {submitting
                  ? "Connecting…"
                  : modesExpanded && activeModeObj && mode !== defaultMode
                    ? `Sign in (${activeModeObj.label})`
                    : "Sign in"}
              </span>
            </Button>

            {compact && auth.modes.length > 1 && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 rounded-full px-2.5 text-[11px] font-normal text-muted-foreground hover:text-foreground"
                onClick={() => setShowModes((prev) => !prev)}
              >
                {showModes ? "Hide methods" : "Other methods"}
              </Button>
            )}
          </div>
        </div>
      )}

      {activeError && (
        <p className="text-[11px] leading-snug text-rose-500" role="alert">
          {activeError}
        </p>
      )}

      {confirmSignOut && (
        <ConfirmDialog
          title={`Sign out of ${auth.label}?`}
          description={
            auth.account
              ? `Remove stored credentials for ${auth.account}. Active sessions using ${auth.label} may require signing in again.`
              : `Remove stored local credentials for ${auth.label}.`
          }
          icon={<ProviderLogo provider={auth.provider} size={18} />}
          confirmLabel="Sign out"
          loadingText="Signing out…"
          pending={signingOut}
          error={signOutError}
          onConfirm={handleSignOut}
          onClose={() => setConfirmSignOut(false)}
        />
      )}
    </div>
  );
}

export function AgentAuthEmpty({
  auth,
  onChanged,
  onSignedIn,
}: {
  auth: AgentAuthStatus;
  onChanged?: () => void | Promise<void>;
  onSignedIn?: () => void | Promise<void>;
}) {
  return (
    <div className="flex w-full max-w-xs flex-col items-center gap-3 text-center">
      <ProviderLogo provider={auth.provider} size={26} />
      <div className="space-y-1">
        <p className="m-0 text-[13px] font-medium text-foreground">
          Connect {auth.label}
        </p>
        <p className="m-0 text-[12px] leading-relaxed text-muted-foreground">
          {providerSubtitle(auth)}
        </p>
      </div>
      <AgentAuthControls
        auth={auth}
        compact
        centered
        onChanged={onChanged}
        onSignedIn={onSignedIn}
      />
    </div>
  );
}

export function AgentAuthCard({
  auth,
  compact = false,
  title,
  description,
  onChanged,
  onSignedIn,
  className,
}: {
  auth: AgentAuthStatus;
  compact?: boolean;
  title?: string;
  description?: string;
  onChanged?: () => void | Promise<void>;
  onSignedIn?: () => void | Promise<void>;
  className?: string;
}) {
  return (
    <Card
      variant="muted"
      size="compact"
      className={cn("w-full justify-between gap-2.5 py-3", className)}
    >
      <CardHeader className="gap-x-3 gap-y-1">
        <div className="flex min-w-0 items-center gap-2">
          <ProviderLogo provider={auth.provider} size={15} />
          <CardTitle as="h3" className="truncate text-[13px] font-medium">
            {title ?? auth.label}
          </CardTitle>
        </div>
        <CardDescription className="line-clamp-1 text-xs leading-snug">
          {description ?? providerSubtitle(auth)}
        </CardDescription>
        <CardAction>
          <AnimatedBadge
            status={auth.loggedIn ? "success" : "neutral"}
            size="sm"
            showIcon={false}
            className="shrink-0 whitespace-nowrap border-0 bg-foreground/[0.06] text-foreground/85"
          >
            {auth.loggedIn ? "Signed in" : "Not signed in"}
          </AnimatedBadge>
        </CardAction>
      </CardHeader>
      <CardContent>
        <AgentAuthControls
          auth={auth}
          compact={compact}
          hideAccountSummary
          onChanged={onChanged}
          onSignedIn={onSignedIn}
        />
      </CardContent>
    </Card>
  );
}
