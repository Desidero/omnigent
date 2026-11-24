import { useId } from "react";
import { NetworkIcon } from "lucide-react";
import {
  isCostRoutingSession,
  isSubagentRoutingHarness,
  subagentRoutingReach,
  type SubagentRoutingReach,
} from "@/components/CostRoutingControl";
import { useSessionField } from "@/components/composer/sessionPickerInputs";
import { DropdownMenuCheckboxItem } from "@/components/ui/dropdown-menu";
import { useSession } from "@/hooks/useSession";
import { SUBAGENT_ROUTING_LABEL } from "@/lib/agentLabels";
import { useServerInfo } from "@/lib/CapabilitiesContext";
import { isNativeTerminalSession } from "@/lib/nativeCodingAgents";
import type { Session } from "@/lib/types";

/** The row's one-line explanation. */
export const SUBAGENT_ROUTING_DESCRIPTION =
  "The session keeps the picked model; Smart Routing picks each sub-agent's.";

/** Shown after the model on the model menu's trigger while sub-agents are routed. */
export const SUBAGENT_ROUTING_CHIP = "sub-agents routed";

/** Tooltip row for the model menu's trigger while sub-agents are routed. */
export const SUBAGENT_ROUTING_SUMMARY_ROW = {
  label: "Sub-agents",
  value: "Routed by Smart Routing",
} as const;

/** Why the row is disabled where the server offers Smart Routing. */
export const SUBAGENT_ROUTING_UNAVAILABLE = {
  inferenceProfile: "Not available with a bound inference profile.",
  harness: "This harness can't route its sub-agents.",
  newChatHarness: "Only Claude Code and Codex route their sub-agents.",
  host: "Smart Routing can't route this harness on the selected host.",
  routed: "Smart Routing already picks every model here, sub-agents included.",
  launch:
    "This session started without it. Turn it on when you start a session to route its sub-agents.",
} as const;

const CHILD_SESSIONS_NOTE =
  "Child sessions only. This session started without sub-agent routing, so its built-in sub-agents keep their own model.";

/** The trigger's secondary text with the routed note after it, e.g. "High · sub-agents routed". */
export function withSubagentRoutingChip(secondary: string | null | undefined): string {
  return secondary ? `${secondary} · ${SUBAGENT_ROUTING_CHIP}` : `· ${SUBAGENT_ROUTING_CHIP}`;
}

/** What a session's model menu shows for sub-agent routing. */
export type SubagentRoutingState =
  | { kind: "hidden" }
  | { kind: "available"; reach: SubagentRoutingReach; checked: boolean }
  | { kind: "unavailable"; reason: string };

/** Whether the session's sub-agents are routed now, for its trigger. */
export function subagentRoutingShown(state: SubagentRoutingState): boolean {
  return state.kind === "available" && state.checked;
}

/**
 * The sub-agent routing row of a running session's model menu: available,
 * disabled with the reason, or hidden (no agent, a sub-agent itself, or a
 * server without Smart Routing).
 */
export function sessionSubagentRoutingState(
  session:
    | (NonNullable<Parameters<typeof subagentRoutingReach>[0]> &
        Pick<Session, "inferenceConfigured">)
    | null
    | undefined,
  override: "on" | "off" | null | undefined,
  smartRoutingEnabled: boolean,
): SubagentRoutingState {
  if (!session || !isCostRoutingSession(session) || !smartRoutingEnabled) return { kind: "hidden" };
  if (isNativeTerminalSession(session) && !isSubagentRoutingHarness(session.harness))
    return { kind: "unavailable", reason: SUBAGENT_ROUTING_UNAVAILABLE.harness };
  if (session.inferenceConfigured)
    return { kind: "unavailable", reason: SUBAGENT_ROUTING_UNAVAILABLE.inferenceProfile };
  const reach = subagentRoutingReach(session, override);
  if (reach === null) return { kind: "unavailable", reason: SUBAGENT_ROUTING_UNAVAILABLE.launch };
  return { kind: "available", reach, checked: override === "on" };
}

/** {@link sessionSubagentRoutingState} for the session a picker shows. */
export function useSessionSubagentRouting(
  sessionId: string | undefined,
  conversationId: string | null,
): SubagentRoutingState {
  const serverInfo = useServerInfo();
  const known = serverInfo !== "loading";
  const { session } = useSession(known ? conversationId : null);
  const override = useSessionField(sessionId, (state) => state.subagentRoutingOverride);
  // The store holds the live switch; the snapshot's can trail a toggle.
  const costControlModeOverride = useSessionField(
    sessionId,
    (state) => state.costControlModeOverride,
  );
  if (!known || conversationId === null || session === null) return { kind: "hidden" };
  return sessionSubagentRoutingState(
    { ...session, costControlModeOverride },
    override,
    serverInfo.smart_routing_enabled,
  );
}

/**
 * "Route sub-agents" as a checkbox row with its explanation, or with the reason
 * it is disabled. The model menus show it at their top level, beside Smart Routing.
 */
export function SubagentRoutingRow({
  checked,
  disabled = false,
  unavailableReason = null,
  note = null,
  onCheckedChange,
  testId,
  reach,
}: {
  checked: boolean;
  disabled?: boolean;
  /** Shown in place of the explanation; also disables the row. */
  unavailableReason?: string | null;
  /** Shown in place of the explanation, e.g. what the switch reaches on this session. */
  note?: string | null;
  onCheckedChange: (checked: boolean) => void;
  testId: string;
  reach?: SubagentRoutingReach;
}) {
  const descriptionId = useId();
  const unavailable = unavailableReason !== null;
  return (
    <DropdownMenuCheckboxItem
      checked={checked && !unavailable}
      disabled={disabled || unavailable}
      onCheckedChange={onCheckedChange}
      onSelect={(event) => event.preventDefault()}
      className="items-start"
      aria-label={SUBAGENT_ROUTING_LABEL}
      aria-describedby={descriptionId}
      data-testid={testId}
      data-subagent-routing-reach={reach}
      data-unavailable={unavailable ? "true" : undefined}
    >
      <NetworkIcon className="mt-0.5 size-4" aria-hidden="true" />
      <span className="flex min-w-0 flex-col">
        <span>{SUBAGENT_ROUTING_LABEL}</span>
        <span
          id={descriptionId}
          className="text-xs whitespace-normal text-muted-foreground"
          data-testid={`${testId}-description`}
        >
          {unavailableReason ?? note ?? SUBAGENT_ROUTING_DESCRIPTION}
        </span>
      </span>
    </DropdownMenuCheckboxItem>
  );
}

/** Marks a model menu trigger whose session routes its sub-agents, where it shows no text. */
export function SubagentRoutingBadge({ testId }: { testId: string }) {
  return (
    <NetworkIcon
      className="size-3 shrink-0 text-muted-foreground"
      aria-hidden="true"
      data-testid={testId}
    />
  );
}

/** A running session's row, from {@link useSessionSubagentRouting}; nothing when hidden. */
export function SubagentRoutingItem({
  state,
  disabled,
  onChange,
}: {
  state: SubagentRoutingState;
  disabled: boolean;
  /** Persist the switch; the picker runs it under its busy guard. */
  onChange: (mode: "on" | "off") => void;
}) {
  if (state.kind === "hidden") return null;
  return (
    <SubagentRoutingRow
      checked={state.kind === "available" && state.checked}
      disabled={disabled}
      unavailableReason={state.kind === "unavailable" ? state.reason : null}
      note={
        state.kind === "available" && state.reach === "child-sessions" ? CHILD_SESSIONS_NOTE : null
      }
      onCheckedChange={(checked) => onChange(checked ? "on" : "off")}
      testId="composer-agent-subagent-routing"
      reach={state.kind === "available" ? state.reach : undefined}
    />
  );
}
