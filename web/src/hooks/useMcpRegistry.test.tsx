import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as host from "@/lib/host";
import { authorizeRegistryService, registryRequest, type RegistryService } from "@/lib/mcpRegistry";
import { writeLastMcpServices } from "@/lib/mcpPreferences";
import {
  useMcpRegistryCatalog,
  useMcpRegistrySelection,
  useRegistrySignIn,
} from "./useMcpRegistry";

vi.mock("@/lib/mcpRegistry", () => ({
  registryRequest: vi.fn(),
  authorizeRegistryService: vi.fn(),
}));

const tracker: RegistryService = {
  id: "tracker",
  title: "Tracker",
  description: "",
  auth: "oauth",
  connected: false,
  tools: [],
  connect_provider: "mcp-tracker",
};
const wiki: RegistryService = {
  ...tracker,
  id: "wiki",
  title: "Wiki",
  connect_provider: "mcp-wiki",
};

/** A popup that resolves when the test says so and, like the real one, rejects on abort. */
function pendingPopup() {
  const signals: AbortSignal[] = [];
  let resolve!: () => void;
  vi.mocked(authorizeRegistryService).mockImplementation((_service, signal) => {
    signals.push(signal);
    return new Promise<void>((done, reject) => {
      resolve = done;
      signal.addEventListener("abort", () => reject(new Error("Sign-in cancelled.")), {
        once: true,
      });
    });
  });
  return { signals, finish: () => resolve() };
}

describe("useRegistrySignIn", () => {
  beforeEach(() => {
    vi.mocked(authorizeRegistryService).mockReset();
  });
  afterEach(cleanup);

  it("aborts the sign-in in flight when another starts", async () => {
    const popup = pendingPopup();
    const refresh = vi.fn().mockResolvedValue([{ ...wiki, connected: true }]);
    const { result } = renderHook(() => useRegistrySignIn(refresh));

    let first!: Promise<boolean>;
    act(() => {
      first = result.current.signIn(tracker);
    });
    expect(result.current.authorizing).toBe("tracker");
    let second!: Promise<boolean>;
    act(() => {
      second = result.current.signIn(wiki);
    });
    expect(popup.signals[0]!.aborted).toBe(true);
    expect(popup.signals[1]!.aborted).toBe(false);
    expect(result.current.authorizing).toBe("wiki");

    await act(async () => {
      popup.finish();
    });
    await expect(second).resolves.toBe(true);
    await expect(first).resolves.toBe(false);
    // The aborted attempt neither reports an error nor clears the newer state.
    expect(result.current.error).toBeNull();
    expect(result.current.authorizing).toBeNull();
  });

  it("cancels the sign-in in flight so its completion selects nothing", async () => {
    const popup = pendingPopup();
    const refresh = vi.fn().mockResolvedValue([{ ...tracker, connected: true }]);
    const { result } = renderHook(() => useRegistrySignIn(refresh));
    let pending!: Promise<boolean>;
    act(() => {
      pending = result.current.signIn(tracker);
    });
    act(() => result.current.cancel());
    expect(popup.signals[0]!.aborted).toBe(true);
    expect(result.current.authorizing).toBeNull();
    await expect(pending).resolves.toBe(false);
    expect(result.current.error).toBeNull();
  });

  it("aborts the sign-in when the owner unmounts", () => {
    const popup = pendingPopup();
    const { result, unmount } = renderHook(() => useRegistrySignIn(vi.fn()));
    act(() => {
      void result.current.signIn(tracker);
    });
    unmount();
    expect(popup.signals[0]!.aborted).toBe(true);
  });

  it("separates a catalog read that failed after the popup from a sign-in that did not take", async () => {
    vi.mocked(authorizeRegistryService).mockResolvedValue(undefined);
    const refresh = vi.fn().mockResolvedValue(undefined);
    const { result } = renderHook(() => useRegistrySignIn(refresh));

    let outcome!: Promise<boolean>;
    act(() => {
      outcome = result.current.signIn(tracker);
    });
    await expect(outcome).resolves.toBe(false);
    await waitFor(() =>
      expect(result.current.error).toEqual({
        id: "tracker",
        message: "Couldn’t confirm the connection. Please try again.",
      }),
    );
  });

  it("reports a service the popup finished for but the catalog still shows disconnected", async () => {
    vi.mocked(authorizeRegistryService).mockResolvedValue(undefined);
    const refresh = vi.fn().mockResolvedValue([tracker]);
    const { result } = renderHook(() => useRegistrySignIn(refresh));

    let outcome!: Promise<boolean>;
    act(() => {
      outcome = result.current.signIn(tracker);
    });
    await expect(outcome).resolves.toBe(false);
    await waitFor(() =>
      expect(result.current.error).toEqual({
        id: "tracker",
        message: "Account is not connected. Please try again.",
      }),
    );
    expect(result.current.authorizing).toBeNull();

    act(() => result.current.clearError());
    expect(result.current.error).toBeNull();
  });
});

describe("useMcpRegistryCatalog focus refresh", () => {
  afterEach(() => {
    host.setOmnigentHostConfig({});
  });

  it("refreshes the catalog on window focus as a focus_refresh host task", async () => {
    const kinds: string[] = [];
    host.setOmnigentHostConfig({
      runBackgroundTask: (kind, task) => {
        kinds.push(kind);
        task();
      },
    });
    vi.mocked(registryRequest).mockResolvedValue({ data: [tracker] });

    const { result } = renderHook(() => useMcpRegistryCatalog());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(registryRequest).toHaveBeenCalledTimes(1);
    expect(kinds).toEqual([]);

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    await waitFor(() => expect(registryRequest).toHaveBeenCalledTimes(2));
    expect(kinds).toEqual(["focus_refresh"]);
  });
});

describe("useMcpRegistrySelection", () => {
  beforeEach(() => {
    window.localStorage.clear();
    writeLastMcpServices(["wiki"]);
    vi.mocked(registryRequest).mockResolvedValue({ data: [tracker, wiki] });
  });
  afterEach(cleanup);

  type Default = readonly string[] | null | undefined;
  const render = (draft: string[] | undefined, projectDefault: Default) =>
    renderHook(({ value, project }) => useMcpRegistrySelection(draft, true, value, project), {
      initialProps: { value: projectDefault, project: "Alpha" },
    });

  it.each([
    ["a restored draft", ["tracker"], ["wiki"], ["tracker"]],
    ["the project's services", undefined, ["tracker"], ["tracker"]],
    ["the last picks without project services", undefined, null, ["wiki"]],
    ["the last picks when the project saves none", undefined, [], ["wiki"]],
  ] as const)("starts from %s", async (_case, draft, projectDefault, expected) => {
    const { result } = render(draft ? [...draft] : undefined, projectDefault);
    expect(result.current.selected).toEqual(expected);
    await waitFor(() => expect(result.current.servicesForLaunch).toEqual(expected));
  });

  it("waits for the project's services before launching", async () => {
    const { result, rerender } = render(undefined, undefined);
    expect(result.current.selectionError).toBe("Loading project defaults…");
    rerender({ value: ["tracker"], project: "Alpha" });
    expect(result.current.selected).toEqual(["tracker"]);
    await waitFor(() => expect(result.current.selectionError).toBeNull());
  });

  it("follows another project's services until the user toggles one", async () => {
    const { result, rerender } = render(undefined, ["tracker"]);
    rerender({ value: null, project: "Beta" });
    expect(result.current.selected).toEqual(["wiki"]);
    rerender({ value: ["tracker"], project: "Alpha" });
    expect(result.current.selected).toEqual(["tracker"]);
    act(() => result.current.toggle("wiki", true));
    rerender({ value: undefined, project: "Beta" });
    expect(result.current.selectionError).not.toBe("Loading project defaults…");
    rerender({ value: ["wiki"], project: "Beta" });
    expect(result.current.selected).toEqual(["tracker", "wiki"]);
  });

  it("keeps a restored draft for its own project only", () => {
    const { result, rerender } = render(["tracker", "wiki"], undefined);
    rerender({ value: ["tracker"], project: "Alpha" });
    expect(result.current.selected).toEqual(["tracker", "wiki"]);
    rerender({ value: undefined, project: "Beta" });
    rerender({ value: ["tracker"], project: "Beta" });
    expect(result.current.selected).toEqual(["tracker"]);
    rerender({ value: null, project: "Alpha" });
    expect(result.current.selected).toEqual(["wiki"]);
  });

  it("reseeds the draft's project after a switch away that never loaded", () => {
    const { result, rerender } = render(["wiki"], ["tracker"]);
    rerender({ value: undefined, project: "Beta" });
    rerender({ value: ["tracker"], project: "Alpha" });
    expect(result.current.selected).toEqual(["tracker"]);
  });

  it("launches only the saved services the catalog still offers", async () => {
    const { result } = render(undefined, ["tracker", "retired"]);
    expect(result.current.selected).toEqual(["tracker", "retired"]);
    await waitFor(() => expect(result.current.servicesForLaunch).toEqual(["tracker"]));
  });
});
