import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CapabilitiesProvider } from "@/lib/CapabilitiesContext";
import { FALLBACK_SERVER_INFO, type ServerInfo } from "@/lib/capabilities";
import { CLAUDE_NATIVE_MODELS } from "@/lib/claudeNativeModels";
import { authenticatedFetch } from "@/lib/identity";
import { sandboxSessionCatalogKey, writeModelCatalogCache } from "@/lib/modelCatalogCache";
import { newSandboxModelOptions, useNewSandboxModelCatalog } from "./useNewSandboxModelCatalog";
import { launchSelectionResets } from "./useSandboxLaunchSelectionCheck";

vi.mock("@/lib/identity", () => ({ authenticatedFetch: vi.fn(), getCurrentUserId: () => "alice" }));
const fetchMock = vi.mocked(authenticatedFetch);

type ProviderCapabilities = NonNullable<ServerInfo["sandbox_provider_capabilities"]>[string];

const gatewayRows = [{ id: "gateway/opus", displayName: "Opus", isDefault: false }];
const savedRows = [{ id: "opus", displayName: "Opus" }];
const PREVIEW_URL =
  "/v1/sandbox-providers/modal/harnesses/claude-native/model-options?agent_id=ag_1";

function preview(overrides: Record<string, unknown> = {}) {
  return {
    configured: false,
    status: "ready",
    models: gatewayRows,
    configuration_revision: null,
    provider_label: "AI Gateway",
    default_model: null,
    ...overrides,
  };
}

function render(
  capabilities: ProviderCapabilities,
  sandboxSelected = true,
  harness = "claude-native",
) {
  const info: ServerInfo = {
    ...FALLBACK_SERVER_INFO,
    managed_sandboxes_enabled: true,
    sandbox_provider: "modal",
    sandbox_provider_capabilities: { modal: capabilities },
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderHook(
    () => useNewSandboxModelCatalog("modal", harness, "ag_1", "alice", sandboxSelected),
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>
          <CapabilitiesProvider info={info}>{children}</CapabilitiesProvider>
        </QueryClientProvider>
      ),
    },
  );
}

function saveSessionCatalog(rows: typeof savedRows = savedRows, harness = "claude-native") {
  writeModelCatalogCache(sandboxSessionCatalogKey("modal", harness, "ag_1"), rows, false);
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  fetchMock.mockReset();
});

describe("useNewSandboxModelCatalog", () => {
  it.each([
    {
      name: "a default catalog's gateway rows",
      capabilities: { default_models: true },
      body: preview(),
      expected: gatewayRows,
    },
    {
      name: "a bound profile's configured rows",
      capabilities: { inference_models: true },
      body: preview({ configured: true }),
      expected: gatewayRows,
    },
    {
      name: "no catalog for a harness the gateway cannot serve",
      capabilities: { default_models: true },
      body: preview({ models: [], status: "unconfigured" }),
      expected: undefined,
    },
  ])("lists $name", async ({ capabilities, body, expected }) => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify(body)));
    const { result } = render(capabilities);
    await waitFor(() => expect(result.current.preview.data).toEqual(body));
    expect(result.current.catalog).toEqual(expected);
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(PREVIEW_URL);
  });

  it.each([
    {
      name: "prefers it to a default catalog's gateway rows",
      capabilities: { default_models: true },
      body: preview(),
      expected: savedRows,
    },
    {
      name: "ignores it for a bound profile",
      capabilities: { inference_models: true },
      body: preview({ configured: true }),
      expected: gatewayRows,
    },
    {
      name: "ignores it when no model can serve the harness",
      capabilities: { default_models: true },
      body: preview({ models: [], status: "unsupported" }),
      expected: [],
    },
  ])("given the agent's saved session catalog, $name", async ({ capabilities, body, expected }) => {
    saveSessionCatalog();
    fetchMock.mockResolvedValue(new Response(JSON.stringify(body)));
    const { result } = render(capabilities);
    await waitFor(() => expect(result.current.preview.data).toEqual(body));
    expect(result.current.catalog).toEqual(expected);
  });

  const codexSaved = [
    { id: "gpt-5.6-sol", model: "gpt-5.6-sol", displayName: "GPT-5.6 Sol" },
    { id: "gpt-5.4-mini", model: "gpt-5.4-mini", displayName: "GPT-5.4 Mini" },
  ];
  const noCodexHere = {
    models: [],
    status: "unconfigured",
    provider_label: null,
    reason: "harness_catalog_unavailable",
    served_models: ["databricks-gpt-5-6-sol", "databricks-gpt-5-5"],
  };
  it.each([
    {
      name: "the saved rows the workspace still serves",
      saved: true,
      body: preview(noCodexHere),
      expected: [codexSaved[0]],
    },
    { name: "nothing without a saved catalog", saved: false, body: preview(noCodexHere) },
    {
      name: "nothing when the workspace serves none of the saved rows",
      saved: true,
      body: preview({ ...noCodexHere, served_models: ["databricks-gpt-5-5"] }),
    },
    {
      // An agent with its own credentials, or a harness the provider does not list.
      name: "nothing for an unconfigured preview without that reason",
      saved: true,
      body: preview({ models: [], status: "unconfigured", provider_label: null }),
    },
  ])("when the server cannot list Codex, offers $name", async ({ saved, body, expected }) => {
    if (saved) saveSessionCatalog(codexSaved, "codex-native");
    fetchMock.mockResolvedValue(new Response(JSON.stringify(body)));
    const { result } = render({ default_models: true }, true, "codex-native");
    await waitFor(() => expect(result.current.preview.data).toEqual(body));
    expect(result.current.catalog).toEqual(expected);
    expect(result.current.defaultModelsEnabled).toBe(expected !== undefined);
    expect(result.current.defaultCatalogError).toBeNull();
  });

  it.each([
    { name: "for a provider without a catalog", capabilities: {}, sandboxSelected: true },
    {
      name: "until a sandbox is chosen",
      capabilities: { default_models: true },
      sandboxSelected: false,
    },
  ])("requests nothing $name", async ({ capabilities, sandboxSelected }) => {
    const { result } = render(capabilities, sandboxSelected);
    await act(
      () =>
        new Promise<void>((resolve) => {
          setTimeout(resolve, 0);
        }),
    );
    expect(result.current.catalog).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports a pending preview without rows", () => {
    fetchMock.mockReturnValue(new Promise<Response>(() => {}));
    const { result } = render({ default_models: true });
    expect(result.current).toMatchObject({ pending: true, catalog: [], unsupported: false });
  });

  it.each([
    {
      name: "a failed default listing",
      capabilities: { default_models: true },
      response: () => new Response(JSON.stringify(preview({ models: [], status: "unavailable" }))),
      expected: { defaultCatalogError: "Could not load AI Gateway models.", catalog: [] },
    },
    {
      name: "a rejected preview request",
      capabilities: { default_models: true },
      response: () => new Response(JSON.stringify({ detail: "Gateway down" }), { status: 502 }),
      expected: { defaultCatalogError: "Gateway down", catalog: [] },
    },
    {
      name: "a bound profile without usable models",
      capabilities: { inference_models: true },
      response: () =>
        new Response(
          JSON.stringify(preview({ configured: true, models: [], status: "empty", error: "None" })),
        ),
      expected: { boundCatalogError: "None", defaultCatalogError: null },
    },
    {
      name: "a harness no model can serve",
      capabilities: { default_models: true },
      response: () => new Response(JSON.stringify(preview({ models: [], status: "unsupported" }))),
      expected: { unsupported: true, defaultCatalogError: null, catalog: [] },
    },
  ])("reports $name", async ({ capabilities, response, expected }) => {
    fetchMock.mockImplementation(async () => response());
    const { result } = render(capabilities);
    await waitFor(() => expect(result.current.pending).toBe(false));
    expect(result.current).toMatchObject(expected);
  });
});

describe("a Databricks sandbox's preview", () => {
  // Preview rows as the Databricks provider lists them, and the rows each
  // harness's own picker reports once the session runs in the sandbox.
  const cases = [
    {
      harness: "claude-native",
      preview: [
        { id: "system.ai.claude-opus-5-5[1m]", displayName: "Claude Opus 5.5 (1M context)" },
        { id: "system.ai.claude-haiku-4-5", displayName: "Claude Haiku 4.5" },
      ],
      session: [
        { id: "opus", model: "system.ai.claude-opus-5-5[1m]", isDefault: true },
        { id: "haiku", model: "system.ai.claude-haiku-4-5" },
      ],
    },
    {
      harness: "codex-native",
      preview: [{ id: "gpt-5.6-sol", model: "gpt-5.6-sol", displayName: "GPT-5.6 Sol" }],
      session: [{ id: "gpt-5.6-sol", model: "gpt-5.6-sol", isDefault: true }],
    },
    {
      harness: "pi-native",
      preview: [
        { id: "omnigent/system.ai.claude-opus-5-5", displayName: "Claude Opus 5.5" },
        { id: "omnigent-mlflow/system.ai.gemma-3-12b", displayName: "Gemma 3 12B" },
        { id: "omnigent-completions/team-endpoint", displayName: "team-endpoint" },
      ],
      session: [
        { id: "omnigent/system.ai.claude-opus-5-5", isDefault: true },
        { id: "omnigent-mlflow/system.ai.gemma-3-12b" },
        { id: "omnigent-completions/team-endpoint" },
      ],
    },
  ];

  it.each(cases)("offers $harness picks the launched session keeps", async (example) => {
    const rows = example.preview.map((row) => ({ ...row, model: row.id, isDefault: false }));
    fetchMock.mockResolvedValue(new Response(JSON.stringify(preview({ models: rows }))));
    const info: ServerInfo = {
      ...FALLBACK_SERVER_INFO,
      managed_sandboxes_enabled: true,
      sandbox_provider: "databricks",
      sandbox_provider_capabilities: { databricks: { default_models: true } },
    };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = renderHook(
      () => useNewSandboxModelCatalog("databricks", example.harness, "ag_1", "alice", true),
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <QueryClientProvider client={client}>
            <CapabilitiesProvider info={info}>{children}</CapabilitiesProvider>
          </QueryClientProvider>
        ),
      },
    );
    await waitFor(() => expect(result.current.catalog).toEqual(rows));
    const offered = newSandboxModelOptions(example.harness, result.current.catalog, false);
    expect(offered.map((row) => row.id)).toEqual(example.preview.map((row) => row.id));
    for (const pick of offered) {
      expect(launchSelectionResets(example.harness, example.session, pick.id, null)).toEqual({
        model: false,
        effort: false,
      });
    }
  });
});

describe("newSandboxModelOptions", () => {
  it("offers the sandbox catalog to any harness", () => {
    expect(newSandboxModelOptions("codex-native", gatewayRows, false)).toBe(gatewayRows);
  });

  it.each([
    {
      harness: "claude-native",
      unavailable: false,
      expected: CLAUDE_NATIVE_MODELS.map((m) => m.id),
    },
    { harness: "claude-native", unavailable: true, expected: [] },
    { harness: "codex-native", unavailable: false, expected: [] },
  ])(
    "without a catalog offers $harness (unavailable: $unavailable) $expected",
    ({ harness, unavailable, expected }) => {
      expect(newSandboxModelOptions(harness, undefined, unavailable).map((row) => row.id)).toEqual(
        expected,
      );
    },
  );
});
