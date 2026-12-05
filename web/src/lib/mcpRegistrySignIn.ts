/**
 * A managed MCP service's sign-in state and the way to sign in, apart from the
 * registry client so a component can read them while tests stub the client.
 */
import { withBasePath } from "./basePath";
import { databricksConnectUrl } from "./databricksIntegration";
import type { RegistryService } from "./mcpRegistry";

export type RegistryAccountStatus =
  "connected" | "sign_in_required" | "not_needed" | "unavailable" | "error";

export const REGISTRY_STATUS_LABELS: Record<RegistryAccountStatus, string> = {
  connected: "Connected",
  sign_in_required: "Sign in needed",
  not_needed: "No sign-in needed",
  unavailable: "Unavailable",
  error: "Error",
};

/** The service's sign-in state; a server without `status` only says whether an account is stored. */
export function registryAccountStatus(service: RegistryService): RegistryAccountStatus {
  return service.status ?? (service.connected ? "connected" : "sign_in_required");
}

/** A failed registry request; `signInRequired` when signing in again can fix it. */
export class RegistryRequestError extends Error {
  readonly signInRequired: boolean;

  constructor(message: string, signInRequired: boolean) {
    super(message);
    this.name = "RegistryRequestError";
    this.signInRequired = signInRequired;
  }
}

/** The server's sign-in flow for a service's account, returning to `returnTo`. */
export function registrySignInUrl(service: RegistryService, returnTo: string, workspace?: string) {
  return service.auth === "databricks"
    ? databricksConnectUrl(workspace!.trim(), returnTo)
    : withBasePath(
        `/v1/connections/${encodeURIComponent(service.connect_provider)}/connect?return_to=${encodeURIComponent(returnTo)}`,
      );
}
