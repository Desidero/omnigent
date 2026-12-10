import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authenticatedFetch } from "./identity";
import {
  authorizeRegistryService,
  REGISTRY_TEST_TIMEOUT_MS,
  REGISTRY_TEST_UNKNOWN,
  testRegistryService,
  type RegistryService,
} from "./mcpRegistry";

vi.mock("./identity", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  authenticatedFetch: vi.fn(),
}));

const service: RegistryService = {
  id: "tracker",
  title: "Tracker",
  description: "",
  auth: "oauth",
  connected: false,
  tools: [],
  connect_provider: "mcp-tracker",
};
let popup: {
  closed: boolean;
  opener: unknown;
  location: { href: string };
  close: ReturnType<typeof vi.fn>;
};
beforeEach(() => {
  vi.useFakeTimers();
  popup = { closed: false, opener: window, location: { href: "about:blank" }, close: vi.fn() };
  vi.spyOn(window, "open").mockReturnValue(popup as unknown as Window);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete window.__OMNIGENT_BASE_PATH__;
});

it("waits for the server callback, honors a base path, and isolates the opener", async () => {
  window.__OMNIGENT_BASE_PATH__ = "/omni";
  const result = authorizeRegistryService(service, new AbortController().signal);
  expect(popup.opener).toBeNull();
  expect(popup.location.href).toContain(
    "/omni/v1/connections/mcp-tracker/connect?return_to=%2Fomni%2Fsettings%2Fmcp",
  );
  popup.location.href = "https://provider.example/authorize?mcp-tracker=connected";
  await vi.advanceTimersByTimeAsync(500);
  expect(popup.close).not.toHaveBeenCalled();
  popup.location.href = `${window.location.origin}/omni/settings/mcp?mcp-tracker=connected`;
  await vi.advanceTimersByTimeAsync(500);
  await expect(result).resolves.toBeUndefined();
  expect(popup.close).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("reports the server's OAuth rejection", async () => {
  const result = authorizeRegistryService(service, new AbortController().signal);
  const assertion = expect(result).rejects.toThrow("Sign-in failed");
  popup.location.href = `${window.location.origin}/settings/mcp?mcp-tracker=error`;
  await vi.advanceTimersByTimeAsync(500);
  await assertion;
});

it("handles a closed or blocked popup without enabling a service", async () => {
  const result = authorizeRegistryService(service, new AbortController().signal);
  const assertion = expect(result).rejects.toThrow("Sign-in cancelled");
  popup.closed = true;
  await vi.advanceTimersByTimeAsync(500);
  await assertion;
  vi.mocked(window.open).mockReturnValue(null);
  await expect(authorizeRegistryService(service, new AbortController().signal)).rejects.toThrow(
    "Allow pop-ups",
  );
});

it("closes the popup and cancels polling when the picker unmounts", async () => {
  const controller = new AbortController();
  const result = authorizeRegistryService(service, controller.signal);
  const assertion = expect(result).rejects.toThrow("Sign-in cancelled");
  controller.abort();
  await assertion;
  expect(popup.close).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("closes the popup and clears timers when authorization times out", async () => {
  const result = authorizeRegistryService(service, new AbortController().signal);
  const assertion = expect(result).rejects.toThrow("Sign-in timed out");
  await vi.advanceTimersByTimeAsync(299_999);
  expect(popup.close).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await assertion;
  expect(popup.close).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("requires a Databricks workspace and includes it in the existing provider flow", async () => {
  const databricks = { ...service, auth: "databricks" as const, connect_provider: "databricks" };
  const controller = new AbortController();
  await expect(authorizeRegistryService(databricks, controller.signal)).rejects.toThrow(
    "workspace URL",
  );
  expect(window.open).not.toHaveBeenCalled();
  const result = authorizeRegistryService(
    databricks,
    controller.signal,
    "https://workspace.example.test",
  );
  const url = new URL(popup.location.href, window.location.origin);
  expect(url.pathname).toBe("/v1/connections/databricks/connect");
  expect(url.searchParams.get("workspace")).toBe("https://workspace.example.test");
  const assertion = expect(result).rejects.toThrow("cancelled");
  controller.abort();
  await assertion;
});

describe("connection test", () => {
  it("reports a gateway timeout or a stalled request as an unknown result", async () => {
    vi.mocked(authenticatedFetch)
      .mockResolvedValueOnce(new Response("<html>Gateway Timeout</html>", { status: 504 }))
      .mockResolvedValueOnce(new Response("<html>Bad Gateway</html>", { status: 502 }));
    await expect(testRegistryService("tracker")).rejects.toThrow(REGISTRY_TEST_UNKNOWN);
    await expect(testRegistryService("tracker")).rejects.toThrow("MCP registry request failed");

    vi.mocked(authenticatedFetch).mockImplementationOnce(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("", "AbortError")));
        }),
    );
    const stalled = expect(testRegistryService("tracker")).rejects.toThrow(REGISTRY_TEST_UNKNOWN);
    await vi.advanceTimersByTimeAsync(REGISTRY_TEST_TIMEOUT_MS);
    await stalled;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("shows the server's own diagnosis and returns discovered tools", async () => {
    vi.mocked(authenticatedFetch)
      .mockResolvedValueOnce(
        Response.json({ detail: "MCP service denied access (HTTP 403)." }, { status: 502 }),
      )
      .mockResolvedValueOnce(Response.json({ tools: ["read_ticket"] }));
    await expect(testRegistryService("tracker")).rejects.toThrow("HTTP 403");
    await expect(testRegistryService("tracker")).resolves.toEqual({ tools: ["read_ticket"] });
    expect(authenticatedFetch).toHaveBeenLastCalledWith(
      "/v1/mcp-registry/services/tracker/test",
      expect.objectContaining({ method: "POST", signal: expect.any(AbortSignal) }),
    );
    expect(vi.getTimerCount()).toBe(0);
  });
});
