import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SUBAGENT_ROUTING_LABEL_KEY } from "@/components/CostRoutingControl";
import { DropdownMenu, DropdownMenuContent } from "@/components/ui/dropdown-menu";
import { TooltipProvider } from "@/components/ui/tooltip";
import { CapabilitiesProvider } from "@/lib/CapabilitiesContext";
import { FALLBACK_SERVER_INFO } from "@/lib/capabilities";
import type { Session } from "@/lib/types";
import { useChatStore } from "@/store/chatStore";
import {
  SUBAGENT_ROUTING_UNAVAILABLE,
  SubagentRoutingItem,
  sessionSubagentRoutingState,
  useSessionSubagentRouting,
  withSubagentRoutingChip,
} from "./SubagentRoutingItem";
import { SessionHarnessPicker } from "./SessionHarnessPicker";

const sessionRead = vi.hoisted(() => ({ session: null as unknown }));
vi.mock("@/hooks/useSession", () => ({
  useSession: (conversationId: string | null) => ({
    session: conversationId === null ? null : sessionRead.session,
    isLoading: false,
    error: null,
  }),
}));

const initialState = useChatStore.getState();

afterEach(() => {
  cleanup();
  useChatStore.setState(initialState, true);
  sessionRead.session = null;
});

const ROUTING_SERVER = { ...FALLBACK_SERVER_INFO, smart_routing_enabled: true };

function nativeSession(
  labels: Record<string, string> = {},
  harness = "claude-native",
): Partial<Session> {
  return { agentName: "claude-native-ui", parentSessionId: null, harness, labels };
}

function SessionRow({ onChange }: { onChange: (mode: "on" | "off") => void }) {
  const state = useSessionSubagentRouting(undefined, "conv_1");
  return <SubagentRoutingItem state={state} disabled={false} onChange={onChange} />;
}

function renderItem({
  session,
  override = null,
  info = ROUTING_SERVER,
  onChange = () => {},
}: {
  session: Partial<Session> | null;
  override?: "on" | "off" | null;
  info?: typeof FALLBACK_SERVER_INFO;
  onChange?: (mode: "on" | "off") => void;
}) {
  sessionRead.session = session;
  useChatStore.setState({ conversationId: "conv_1" });
  const view = render(
    <CapabilitiesProvider info={info}>
      <DropdownMenu open>
        <DropdownMenuContent>
          <SessionRow onChange={onChange} />
        </DropdownMenuContent>
      </DropdownMenu>
    </CapabilitiesProvider>,
  );
  // After the bind, which hydrates the switch from the store's own snapshot.
  act(() => useChatStore.setState({ subagentRoutingOverride: override }));
  return view;
}

const item = () => screen.queryByTestId("composer-agent-subagent-routing");
const description = () =>
  screen.queryByTestId("composer-agent-subagent-routing-description")?.textContent;

it("toggles sub-agent routing on a native session created with it, with no line under the label", () => {
  const onChange = vi.fn();
  renderItem({
    session: nativeSession({ [SUBAGENT_ROUTING_LABEL_KEY]: "1" }),
    override: "on",
    onChange,
  });

  expect(screen.getByRole("menuitemcheckbox", { name: "Route sub-agents" })).toBe(item());
  expect(item()?.getAttribute("aria-checked")).toBe("true");
  expect(item()?.getAttribute("data-subagent-routing-reach")).toBe("spawns");
  expect(description()).toBeUndefined();
  expect(item()?.hasAttribute("aria-describedby")).toBe(false);
  fireEvent.click(item()!);
  expect(onChange).toHaveBeenCalledWith("off");
});

it("keeps the control after the switch is turned off, so it can come back on", () => {
  const onChange = vi.fn();
  renderItem({
    session: nativeSession({ [SUBAGENT_ROUTING_LABEL_KEY]: "1" }),
    override: "off",
    onChange,
  });

  expect(item()?.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(item()!);
  expect(onChange).toHaveBeenCalledWith("on");
});

it("says so when only child sessions are routed", () => {
  // A plain native launch has no spawn gate; the switch was turned on later.
  expect(sessionSubagentRoutingState(nativeSession() as Session, "on", true)).toEqual({
    kind: "available",
    reach: "child-sessions",
    checked: true,
  });
  render(
    <DropdownMenu open>
      <DropdownMenuContent>
        <SubagentRoutingItem
          state={{ kind: "available", reach: "child-sessions", checked: true }}
          disabled={false}
          onChange={() => {}}
        />
      </DropdownMenuContent>
    </DropdownMenu>,
  );

  expect(item()?.getAttribute("data-subagent-routing-reach")).toBe("child-sessions");
  expect(description()).toContain("Child sessions only");
});

it("disables the row with the reason on a plain native session", () => {
  const onChange = vi.fn();
  renderItem({ session: nativeSession(), override: null, onChange });

  expect(item()?.getAttribute("aria-disabled")).toBe("true");
  expect(item()?.getAttribute("aria-checked")).toBe("false");
  expect(description()).toBe(SUBAGENT_ROUTING_UNAVAILABLE.launch);
  fireEvent.click(item()!);
  expect(onChange).not.toHaveBeenCalled();
});

it("shows no row on a server without Smart Routing", () => {
  renderItem({
    session: nativeSession({ [SUBAGENT_ROUTING_LABEL_KEY]: "1" }),
    override: "on",
    info: FALLBACK_SERVER_INFO,
  });

  expect(item()).toBeNull();
});

describe("sessionSubagentRoutingState", () => {
  const routed = { [SUBAGENT_ROUTING_LABEL_KEY]: "1" };

  it("is available where the switch reaches sub-agents", () => {
    expect(sessionSubagentRoutingState(nativeSession(routed) as Session, "on", true)).toEqual({
      kind: "available",
      reach: "spawns",
      checked: true,
    });
    // An SDK session routes the child sessions it creates.
    expect(
      sessionSubagentRoutingState(nativeSession({}, "pi") as Session, null, true),
    ).toMatchObject({ kind: "available", reach: "spawns", checked: false });
  });

  it("gives the reason it is not", () => {
    const reason = (session: Partial<Session>, enabled = true) => {
      const state = sessionSubagentRoutingState(session as Session, null, enabled);
      return state.kind === "unavailable" ? state.reason : state.kind;
    };
    expect(reason({ ...nativeSession(routed), inferenceConfigured: true })).toBe(
      SUBAGENT_ROUTING_UNAVAILABLE.inferenceProfile,
    );
    expect(reason(nativeSession({}, "cursor-native"))).toBe(SUBAGENT_ROUTING_UNAVAILABLE.harness);
    expect(reason(nativeSession())).toBe(SUBAGENT_ROUTING_UNAVAILABLE.launch);
  });

  it("is hidden where there is nothing to explain", () => {
    // A server without Smart Routing, whatever the harness or the switch.
    expect(sessionSubagentRoutingState(nativeSession(routed) as Session, "on", false)).toEqual({
      kind: "hidden",
    });
    expect(
      sessionSubagentRoutingState(nativeSession({}, "cursor-native") as Session, null, false),
    ).toEqual({ kind: "hidden" });
    // A sub-agent session: its parent's switch governs it.
    expect(
      sessionSubagentRoutingState(
        { ...nativeSession(routed), parentSessionId: "conv_parent" } as Session,
        "on",
        true,
      ),
    ).toEqual({ kind: "hidden" });
    expect(sessionSubagentRoutingState(null, "on", true)).toEqual({ kind: "hidden" });
  });
});

it("appends the routed note to the trigger's secondary text", () => {
  expect(withSubagentRoutingChip("High")).toBe("High · sub-agents routed");
  expect(withSubagentRoutingChip("")).toBe("· sub-agents routed");
});

it("sits at the top level of a session's model menu and shows on its trigger when on", async () => {
  sessionRead.session = nativeSession({ [SUBAGENT_ROUTING_LABEL_KEY]: "1" });
  useChatStore.setState({ conversationId: "conv_1", llmModel: "opus" });
  const setSubagentRouting = vi
    .spyOn(useChatStore.getState(), "setSubagentRouting")
    .mockResolvedValue();
  const options = [{ id: "opus", displayName: "Opus" }];
  render(
    <CapabilitiesProvider info={ROUTING_SERVER}>
      <QueryClientProvider client={new QueryClient()}>
        <TooltipProvider>
          <SessionHarnessPicker
            busy={false}
            busyRef={{ current: false }}
            setBusy={() => {}}
            agentName={null}
            harnessLabel="Claude Code"
            showModels
            showEffort={false}
            effortLevels={[]}
            modelPickerKind="claude"
            supportsModelReset={false}
            codexModelOptions={options}
            modelLabelOptions={options}
            modelLabelHostId={null}
            costRoutingEligible
            modelPickWakesSession={false}
            disabled={false}
          />
        </TooltipProvider>
      </QueryClientProvider>
    </CapabilitiesProvider>,
  );
  // Set after the bind, which hydrates the switch from the session snapshot.
  act(() => useChatStore.setState({ subagentRoutingOverride: "on" }));

  expect(screen.getByTestId("composer-config-gear")).toHaveTextContent("Opus· sub-agents routed");
  fireEvent.keyDown(screen.getByTestId("composer-config-gear"), { key: "ArrowDown" });
  expect(item()?.getAttribute("aria-checked")).toBe("true");
  // Not inside the harness row's submenu, which stays closed.
  expect(screen.queryByTestId("composer-agent-config-menu")).toBeNull();
  fireEvent.click(item()!);
  await waitFor(() => expect(setSubagentRouting).toHaveBeenCalledWith("off"));
});
