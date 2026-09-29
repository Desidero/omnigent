import type { HostProvider } from "@/hooks/useHostProviders";

export interface SessionProviderChoice {
  /** `provider_override` to send; `null` runs on the host's default. */
  override: string | null;
  /** Why the session runs on another account than the user or project chose, shown under
   * the composer. */
  fallback: string | null;
}

/**
 * Resolve the account a new session runs on. The user's pick wins over the
 * project's account. Either stays a named choice, even when it is the host
 * default today, and gives way to the host default only with a visible reason.
 */
export function resolveSessionProvider({
  userPick,
  pickedElsewhere = false,
  projectProvider,
  agentPinsCredential = false,
  providers,
  accountsApply,
}: {
  /** `undefined` = no pick yet; `null` = the user picked the host default. */
  userPick: string | null | undefined;
  /** The user picked an account, but for a host or harness family left since. */
  pickedElsewhere?: boolean;
  /** The project's stored `provider`, if any. */
  projectProvider: string | undefined;
  /** The agent brings its own credential, so the server refuses any named account. */
  agentPinsCredential?: boolean;
  /** The host's providers for the harness; `undefined` until listed. */
  providers: HostProvider[] | undefined;
  /** False for a sandbox or a routed harness, where host accounts don't apply. */
  accountsApply: boolean;
}): SessionProviderChoice {
  const picked = userPick !== undefined;
  const name = picked ? userPick : projectProvider?.trim() || null;
  const runOn = (override: string | null): SessionProviderChoice => ({
    override,
    fallback: pickedElsewhere
      ? `The account you picked was for another host or harness; using ${
          override === null ? "the default account" : `the project's account "${override}"`
        }.`
      : null,
  });
  if (name === null) return runOn(null);
  const fallBack = (reason: string): SessionProviderChoice => ({
    override: null,
    fallback: `${picked ? "Account" : "Project account"} "${name}" ${reason}; using the default account.`,
  });
  if (!accountsApply) return fallBack("doesn't apply to sandbox or routed sessions");
  if (agentPinsCredential && !picked) {
    return {
      override: null,
      fallback: `Project account "${name}" isn't used: this agent has its own credential.`,
    };
  }
  // Loading or unavailable: send the name and let the host reject it loudly.
  if (providers === undefined) return runOn(name);
  const match = providers.find((p) => p.name === name);
  if (!match) return fallBack("isn't available for this harness on this host");
  if (!match.ready && !picked) {
    return fallBack("isn't signed in on this host, or the host's settings replace it");
  }
  return runOn(name);
}
