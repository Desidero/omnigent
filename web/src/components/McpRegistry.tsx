import { useEffect, useState } from "react";
import { PlugIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useMcpRegistryCatalog, useRegistrySignIn } from "@/hooks/useMcpRegistry";
import { withBasePath } from "@/lib/basePath";
import { registryRequest, type RegistryService } from "@/lib/mcpRegistry";
import {
  REGISTRY_STATUS_LABELS,
  RegistryRequestError,
  registryAccountStatus,
  registrySignInUrl,
  type RegistryAccountStatus,
} from "@/lib/mcpRegistrySignIn";
import { cn } from "@/lib/utils";
import { MCP_SERVICES_ENTRY } from "@/pages/settings/search/catalog/mcp";
import { SettingsDataRegion } from "@/pages/settings/search/settingsOwnership";

const STATUS_DOT: Record<RegistryAccountStatus, string> = {
  connected: "bg-success",
  sign_in_required: "bg-warning",
  not_needed: "bg-success",
  unavailable: "bg-muted-foreground",
  error: "bg-destructive",
};

/** What a connection test found, kept only while the server still reports `over`. */
interface TestedStatus {
  over: RegistryAccountStatus;
  status: RegistryAccountStatus;
  detail: string;
}

export function McpRegistryConnections() {
  const { services, error, loading, refresh } = useMcpRegistryCatalog();
  const callbackFailed = [...new URLSearchParams(window.location.search)].some(
    ([key, value]) =>
      (key.startsWith("mcp-") || key === "github" || key === "databricks") && value === "error",
  );
  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-sm font-medium">{MCP_SERVICES_ENTRY.label}</h3>
        <p className="text-sm text-muted-foreground">{MCP_SERVICES_ENTRY.description}</p>
      </div>
      {callbackFailed && (
        <p role="alert" className="text-sm text-destructive">
          Account connection failed. Try connecting again.
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <SettingsDataRegion entry={MCP_SERVICES_ENTRY} region="services" className="space-y-4">
        {services.map((service) => (
          <ServiceConnection
            key={service.id}
            service={service}
            onChanged={async () => {
              await refresh();
            }}
          />
        ))}
      </SettingsDataRegion>
      {loading && <p className="text-sm text-muted-foreground">Loading MCP services…</p>}
      {!loading && !services.length && !error && (
        <p className="text-sm text-muted-foreground">
          No managed services are available for your account.
        </p>
      )}
    </div>
  );
}

/** Connects an OAuth service's account in the server's flow, returning here. */
function connectAccount(service: RegistryService) {
  window.location.href = withBasePath(
    `/v1/connections/${service.connect_provider}/connect?return_to=${encodeURIComponent(window.location.pathname)}`,
  );
}

/** Operator-supplied connector icon; SVGs are masked so they follow the theme's text colour. */
function RegistryServiceIcon({ icon }: { icon?: string | null }) {
  if (icon?.startsWith("data:image/svg+xml;base64,")) {
    const mask = `url("${icon}") center / contain no-repeat`;
    return (
      <span
        aria-hidden="true"
        data-testid="mcp-service-icon"
        className="size-4 shrink-0 bg-muted-foreground"
        style={{ mask, WebkitMask: mask }}
      />
    );
  }
  if (icon?.startsWith("data:image/png;base64,")) {
    return (
      <img
        src={icon}
        alt=""
        data-testid="mcp-service-icon"
        className="size-4 shrink-0 object-contain"
      />
    );
  }
  return <PlugIcon className="size-4 shrink-0 text-muted-foreground" />;
}

function ServiceConnection({
  service,
  onChanged,
}: {
  service: RegistryService;
  onChanged: () => Promise<void>;
}) {
  const [token, setToken] = useState("");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tested, setTested] = useState<TestedStatus | null>(null);
  const [workspace, setWorkspace] = useState(service.workspace_host ?? "");
  const reported = registryAccountStatus(service);
  const local = tested?.over === reported ? tested : null;
  const status = local?.status ?? reported;
  const detail = local ? local.detail : service.status_detail;
  const signInNeeded = status === "sign_in_required";
  const detailClass = cn(
    "mt-1 text-sm",
    status === "error"
      ? "text-destructive"
      : signInNeeded
        ? "text-amber-600 dark:text-amber-500"
        : "text-muted-foreground",
  );
  const signIn = (workspaceUrl?: string) => {
    window.location.href = registrySignInUrl(service, window.location.pathname, workspaceUrl);
  };
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Request failed");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-2 rounded-md border border-border p-3">
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">{service.title}</p>
          <p className="text-sm text-muted-foreground">{service.description}</p>
          {/* A test's finding is announced; the state the page opened with is not. */}
          {detail && local && (
            <p role="alert" className={detailClass}>
              {detail}
            </p>
          )}
          {detail && !local && <p className={detailClass}>{detail}</p>}
        </div>
        <span
          data-testid="mcp-service-status"
          className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground"
        >
          <span aria-hidden="true" className={cn("size-2 rounded-full", STATUS_DOT[status])} />
          {REGISTRY_STATUS_LABELS[status]}
        </span>
      </div>
      <p className="text-xs text-muted-foreground">
        Available tools:{" "}
        {service.tools.length === 1 && service.tools[0] === "*"
          ? "every tool the service offers"
          : service.tools.join(", ")}
      </p>
      <div className="flex flex-wrap gap-2">
        {/* One button per row action, so each names its action as the Settings catalog does. */}
        {service.auth === "bearer" &&
          (service.connected ? (
            <Button
              data-settings-row-action="updateToken"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => setEditing(!editing)}
            >
              Update token
            </Button>
          ) : (
            <Button
              data-settings-row-action="connect"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => setEditing(!editing)}
            >
              Connect
            </Button>
          ))}
        {(service.auth === "oauth" || service.auth === "github") && signInNeeded && (
          <Button
            data-settings-row-action="signIn"
            size="sm"
            disabled={busy}
            onClick={() => signIn()}
          >
            Sign in
          </Button>
        )}
        {service.auth === "oauth" && !signInNeeded && service.connected && (
          <Button
            data-settings-row-action="reconnect"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => connectAccount(service)}
          >
            Reconnect
          </Button>
        )}
        {(service.auth === "github" || service.auth === "databricks") &&
          status !== "unavailable" && (
            <p className="text-sm text-muted-foreground">
              Uses your shared {service.auth === "github" ? "GitHub" : "Databricks"} connection.{" "}
              <a
                className="underline"
                data-settings-row-action="manageAccount"
                href={withBasePath("/settings/integrations")}
              >
                Manage account in Sandbox Integrations
              </a>
            </p>
          )}
        {(status === "connected" || status === "not_needed" || status === "error") && (
          <Button
            data-settings-row-action="test"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                try {
                  const result = await registryRequest<{ tools: string[] }>(`/${service.id}/test`, {
                    method: "POST",
                  });
                  setTested(null);
                  setNotice(
                    `Tool discovery succeeded. Tools: ${result.tools.join(", ") || "none"}. Individual calls may require additional permissions.`,
                  );
                } catch (e) {
                  const message = e instanceof Error ? e.message : "Request failed";
                  const fixedBySignIn =
                    e instanceof RegistryRequestError &&
                    e.signInRequired &&
                    service.auth !== "none";
                  setTested({
                    over: reported,
                    status: fixedBySignIn ? "sign_in_required" : "error",
                    detail: message,
                  });
                }
              })
            }
          >
            Test connection
          </Button>
        )}
        {service.connected && (service.auth === "bearer" || service.auth === "oauth") && (
          <Button
            data-settings-row-action="disconnect"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await registryRequest(`/${service.id}/connection`, { method: "DELETE" });
                setToken("");
                setEditing(false);
                await onChanged();
              })
            }
          >
            Disconnect
          </Button>
        )}
      </div>
      {service.auth === "databricks" && signInNeeded && (
        <form
          className="flex flex-col gap-2 sm:flex-row"
          onSubmit={(e) => {
            e.preventDefault();
            signIn(workspace);
          }}
        >
          <Input
            data-settings-row-field="workspace"
            aria-label={`Databricks workspace URL for ${service.title}`}
            autoComplete="url"
            value={workspace}
            onChange={(e) => setWorkspace(e.target.value)}
            placeholder="https://your-workspace.cloud.databricks.com"
          />
          <Button
            data-settings-row-action="signIn"
            size="sm"
            disabled={busy || !workspace.trim()}
            type="submit"
          >
            Sign in
          </Button>
        </form>
      )}
      {editing && (
        <form
          className="flex flex-col gap-2 sm:flex-row"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              await registryRequest(`/${service.id}/connection`, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ token }),
              });
              setToken("");
              setEditing(false);
              await onChanged();
            });
          }}
        >
          <Input
            data-settings-row-field="token"
            type="password"
            aria-label={`Token for ${service.title}`}
            autoComplete="off"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="Personal access token"
          />
          <Button
            data-settings-row-action="saveToken"
            size="sm"
            disabled={busy || !token.trim()}
            type="submit"
          >
            Save token
          </Button>
        </form>
      )}
      {notice && (
        <p role="status" className="text-sm">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

export function McpRegistryPicker({
  attached,
  reservedNames,
  onToggle,
  busy,
  onAuthorizingChange,
  catalog,
}: {
  attached: string[];
  reservedNames?: string[];
  onToggle: (id: string, enabled: boolean) => void;
  busy: boolean;
  onAuthorizingChange?: (pending: boolean) => void;
  catalog?: ReturnType<typeof useMcpRegistryCatalog>;
}) {
  const ownCatalog = useMcpRegistryCatalog(!catalog);
  const { services, error, loading, refresh } = catalog ?? ownCatalog;
  const { signIn, authorizing, error: connectionError, clearError } = useRegistrySignIn(refresh);
  const [workspaceService, setWorkspaceService] = useState<string | null>(null);
  const [workspace, setWorkspace] = useState("");
  useEffect(() => {
    onAuthorizingChange?.(authorizing !== null);
  }, [authorizing, onAuthorizingChange]);
  useEffect(() => () => onAuthorizingChange?.(false), [onAuthorizingChange]);

  async function enable(service: RegistryService, workspaceUrl?: string) {
    clearError();
    if (service.connected) {
      onToggle(service.id, true);
      return;
    }
    if (service.auth === "databricks" && !workspaceUrl) {
      setWorkspaceService(service.id);
      return;
    }
    if (!(await signIn(service, workspaceUrl))) return;
    setWorkspaceService(null);
    if (!attached.includes(service.id)) onToggle(service.id, true);
  }

  const unavailable = attached.filter((id) => !services.some((s) => s.id === id));
  return (
    <div className="flex min-h-0 flex-col">
      {error && (
        <div className="px-3 py-2 text-xs">
          <p role="alert" className="text-destructive">
            {error}
          </p>
          <Button size="sm" variant="link" onClick={() => void refresh()}>
            Retry
          </Button>
        </div>
      )}
      {loading && <p className="px-3 py-2 text-xs text-muted-foreground">Loading MCP services…</p>}
      {!loading && !error && !services.length && (
        <p className="px-3 py-2 text-xs text-muted-foreground">
          No managed services are available for your account.
        </p>
      )}
      <ul className="min-h-0 overflow-y-auto py-1 empty:hidden">
        {services.map((service) => {
          const selected = attached.includes(service.id);
          const tokenNeeded = service.auth === "bearer" && !service.connected;
          const status = registryAccountStatus(service);
          const signInUnavailable = status === "unavailable";
          const conflict = reservedNames?.includes(service.id);
          return (
            <li key={service.id} className="px-3 py-1.5">
              <label className="flex items-center gap-3" title={service.description}>
                <span className="flex min-w-0 flex-1 items-center gap-2">
                  <RegistryServiceIcon icon={service.icon} />
                  <span className="min-w-0">
                    <span className="block truncate text-sm text-foreground">{service.title}</span>
                    <span
                      className={cn(
                        "block text-xs",
                        selected && !service.connected && authorizing !== service.id && !conflict
                          ? "text-amber-600 dark:text-amber-500"
                          : "text-muted-foreground",
                      )}
                    >
                      {conflict
                        ? "A custom server already uses this name"
                        : authorizing === service.id
                          ? "Authorizing…"
                          : tokenNeeded
                            ? "Connect your account in settings"
                            : (status === "unavailable" || status === "error") &&
                                service.status_detail
                              ? service.status_detail
                              : REGISTRY_STATUS_LABELS[status]}
                    </span>
                  </span>
                </span>
                <Switch
                  aria-label={service.title}
                  checked={selected}
                  disabled={
                    busy ||
                    authorizing !== null ||
                    conflict ||
                    ((tokenNeeded || signInUnavailable) && !selected)
                  }
                  onCheckedChange={(next) =>
                    next ? void enable(service) : onToggle(service.id, false)
                  }
                />
              </label>
              {selected && !service.connected && !tokenNeeded && !signInUnavailable && (
                <Button
                  size="sm"
                  variant="link"
                  disabled={busy || authorizing !== null}
                  onClick={() => void enable(service)}
                >
                  Reconnect
                </Button>
              )}
              {workspaceService === service.id && (
                <div className="mt-3 space-y-2">
                  <Input
                    aria-label="Databricks workspace URL"
                    placeholder="https://your-workspace.cloud.databricks.com"
                    value={workspace}
                    onChange={(e) => setWorkspace(e.target.value)}
                    disabled={busy || authorizing !== null}
                  />
                  <Button
                    size="sm"
                    disabled={busy || authorizing !== null || !workspace.trim()}
                    onClick={() => void enable(service, workspace.trim())}
                  >
                    Connect workspace
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={authorizing !== null}
                    onClick={() => setWorkspaceService(null)}
                  >
                    Cancel
                  </Button>
                </div>
              )}
              {connectionError?.id === service.id && (
                <p role="alert" className="mt-2 text-sm text-destructive">
                  {connectionError.message}
                </p>
              )}
            </li>
          );
        })}
        {!loading &&
          unavailable.map((id) => (
            <li key={id} className="px-3 py-1.5">
              <label className="flex items-center justify-between gap-3 text-sm">
                <span className="min-w-0">
                  <span className="block truncate">{id}</span>
                  <span className="block text-xs text-muted-foreground">
                    {error ? "Could not load service" : "No longer available"} · turn off to remove
                  </span>
                </span>
                <Switch
                  aria-label={id}
                  checked
                  disabled={busy || authorizing !== null}
                  onCheckedChange={() => onToggle(id, false)}
                />
              </label>
            </li>
          ))}
      </ul>
      <a
        className="shrink-0 border-t border-border px-3 py-2.5 text-xs text-muted-foreground hover:text-foreground hover:underline"
        href={withBasePath("/settings/mcp")}
        target="_blank"
        rel="noopener noreferrer"
      >
        Manage MCP accounts
      </a>
    </div>
  );
}
