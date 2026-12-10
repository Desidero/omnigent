import { authenticatedFetch } from "./identity";
import { withBasePath } from "./basePath";
import {
  RegistryRequestError,
  registrySignInUrl,
  type RegistryAccountStatus,
} from "./mcpRegistrySignIn";

export interface RegistryService {
  id: string;
  title: string;
  description: string;
  /** Base64 `data:image/svg+xml` or `data:image/png` URI; absent falls back to the plug. */
  icon?: string | null;
  auth: "none" | "bearer" | "oauth" | "github" | "databricks";
  connected: boolean;
  tools: string[];
  connect_provider: string;
  /** The caller's sign-in state, read from the stored account; older servers omit it. */
  status?: RegistryAccountStatus;
  /** A short reason for `status`, when the server has one. */
  status_detail?: string | null;
  /** The connected Databricks workspace, for signing in to it again. */
  workspace_host?: string | null;
}

/** A little above the server's 25-second connection-test budget. */
export const REGISTRY_TEST_TIMEOUT_MS = 30_000;
export const REGISTRY_TEST_UNKNOWN =
  "Test timed out before the server answered; the result is unknown.";

export async function registryRequest<T>(path = "", init?: RequestInit): Promise<T> {
  const response = await authenticatedFetch(`/v1/mcp-registry/services${path}`, init);
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new RegistryRequestError(
      typeof body.detail === "string" ? body.detail : "MCP registry request failed",
      body.sign_in_required === true,
    );
  }
  return response.json() as Promise<T>;
}

/** List a service's tools; a gateway timeout or a stalled request has an unknown result. */
export async function testRegistryService(serviceId: string): Promise<{ tools: string[] }> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), REGISTRY_TEST_TIMEOUT_MS);
  try {
    const response = await authenticatedFetch(
      `/v1/mcp-registry/services/${encodeURIComponent(serviceId)}/test`,
      { method: "POST", signal: controller.signal },
    );
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      if (typeof body?.detail === "string") {
        throw new RegistryRequestError(body.detail, body.sign_in_required === true);
      }
      // A gateway in front of the server answers a non-JSON 504 when it stops waiting.
      throw new Error(
        response.status === 504 ? REGISTRY_TEST_UNKNOWN : "MCP registry request failed",
      );
    }
    return (await response.json()) as { tools: string[] };
  } catch (error) {
    if (controller.signal.aborted) throw new Error(REGISTRY_TEST_UNKNOWN, { cause: error });
    throw error;
  } finally {
    window.clearTimeout(timer);
  }
}

export function authorizeRegistryService(
  service: RegistryService,
  signal: AbortSignal,
  workspace?: string,
) {
  if (service.auth === "databricks" && !workspace?.trim()) {
    return Promise.reject(new Error("Enter your Databricks workspace URL."));
  }
  const returnTo = withBasePath("/settings/mcp");
  const url = registrySignInUrl(service, returnTo, workspace);
  const popup = window.open("about:blank", "_blank", "popup,width=600,height=720");
  if (!popup) return Promise.reject(new Error("Allow pop-ups to connect this account."));
  // The provider page must not be able to navigate the session window.
  popup.opener = null;
  popup.location.href = url;
  return new Promise<void>((resolve, reject) => {
    const finish = (error?: string) => {
      window.clearInterval(interval);
      window.clearTimeout(timeout);
      signal.removeEventListener("abort", cancel);
      popup.close();
      if (error) reject(new Error(error));
      else resolve();
    };
    const cancel = () => finish("Sign-in cancelled. Try again when ready.");
    const interval = window.setInterval(() => {
      if (popup.closed) {
        cancel();
        return;
      }
      try {
        const location = new URL(popup.location.href);
        if (location.origin !== window.location.origin || location.pathname !== returnTo) return;
        const status = location.searchParams.get(service.connect_provider);
        if (status === "connected") finish();
        else if (status === "error") finish("Sign-in failed. Please try again.");
      } catch {
        // The provider's cross-origin page is unreadable until it redirects back.
      }
    }, 500);
    const timeout = window.setTimeout(
      () => finish("Sign-in timed out. Please try again."),
      300_000,
    );
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
  });
}
