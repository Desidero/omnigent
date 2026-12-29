// Host end of one mount's MessagePort. Validates every frame message, enforces the
// per-mount budgets, translates the SDK's camelCase calls into the RPC route's snake_case
// shape, and maps results and errors back. The server stays the authorization boundary:
// this only refuses what it can refuse early and never widens what the server allows.

import { SpaceApiError } from "../api/spaceApi";
import type { SpaceWatchCache, SpaceWatchCacheContext } from "./spaceWatchCache";
import type {
  SpaceCapability,
  SpaceErrorCode,
  SpaceCachedRead,
  SpaceInitContext,
  SpaceMethod,
  SpaceNavigationDisplay,
  SpaceNavigationMethod,
  SpacePendingInputItem,
  SpaceRequestMessage,
  SpaceSessionListRequest,
  SpaceTicketMethod,
  SpaceViewerSession,
  SpaceResponseMessage,
  SpaceTheme,
  SpaceWireError,
  SpacePageState,
} from "../sdk/spaceProtocol";
import {
  SPACE_LIMITS,
  SPACE_MUTATING_METHODS,
  SPACE_METHOD_CAPABILITY,
  SPACE_NAVIGATION_DISPLAYS,
  SPACE_PROJECT_ID_PATTERN,
  SPACE_PROTOCOL_VERSION,
  SPACE_SESSION_METHODS,
  isJsonDocumentValue,
  isSpaceNavigationMethod,
  isSpaceTicketMethod,
  isWellFormedErrorCode,
  parseFrameMessage,
  serializedByteLength,
} from "../sdk/spaceProtocol";

export interface SpacePort {
  postMessage: (message: unknown) => void;
  addEventListener: (type: "message", listener: (event: MessageEvent) => void) => void;
  removeEventListener: (type: "message", listener: (event: MessageEvent) => void) => void;
  start?: () => void;
  close: () => void;
}

export type SpaceBridgeCloseReason = "disposed" | "protocol_violations" | "revision_changed";

/** An action of the space the viewer asks their space session to carry out. */
export interface SpaceActionRequest {
  action: string;
  params: Record<string, unknown>;
  /** The call's idempotency key: asking again with it answers from the first request. */
  operationId?: string;
}

/** An action the viewer asks several of their sessions to carry out, each with its own params. */
export interface SpaceEachRequest {
  action: string;
  requests: { sessionId: string; params: Record<string, unknown>; operationId: string }[];
}

/** An Omnigent page a navigation call asks the host to open. */
export type SpacePageRequest =
  | { kind: "newSession"; prompt: string; display: SpaceNavigationDisplay }
  | {
      kind: "openSession";
      sessionId: string;
      display: SpaceNavigationDisplay;
    }
  | {
      kind: "newAutomation";
      name: string;
      prompt: string;
      schedule?: string;
      display: "tab" | "page";
    }
  | {
      kind: "openUrl";
      url: string;
    };

export interface StartSpaceBridgeOptions {
  port: SpacePort;
  context: SpaceInitContext;
  /** Sends one call to the RPC route. `params` are already in the route's snake_case shape. */
  callRpc: (
    method: SpaceMethod,
    params: Record<string, unknown>,
    signal: AbortSignal,
  ) => Promise<unknown>;
  /**
   * Opens the page for a navigation call. Returns false when it did not, for example because
   * the viewer did not just click inside the app. Without it, navigation calls are refused.
   */
  openPage?: (request: SpacePageRequest) => boolean;
  /**
   * Hands an `agent.v1.request` to the viewer's space session and resolves with what the frame
   * receives. Throw a `BridgeError` to refuse it. Without it, action requests are refused.
   */
  /**
   * `signal` aborts when the frame cancels the call, so work not yet sent can stop. `expiresAt`
   * (epoch milliseconds) is the call's deadline.
   */
  requestAction?: (
    request: SpaceActionRequest,
    signal: AbortSignal,
    expiresAt: number,
  ) => Promise<Record<string, unknown>>;
  /** The same for `agent.v1.requestEach`; resolves with one result per request. */
  requestActionEach?: (
    request: SpaceEachRequest,
    signal: AbortSignal,
    expiresAt: number,
  ) => Promise<Record<string, unknown>[]>;
  /** Receives what the viewer selected in the space, or null once the selection is gone. */
  onSelection?: (selection: SpaceSelection | null) => void;
  /** The page is not shown yet: until `endStandby` it reads records, and anything else fails. */
  standby?: boolean;
  /** Receives what the page says about handing its state to a newer revision's page. */
  onPageState?: (report: SpacePageStateReport) => void;
  /** Reads action progress for `agent.v1.progress`: the given IDs, or the viewer's tracked actions. */
  actionProgress?: (actionIds: string[], signal: AbortSignal) => Promise<Record<string, unknown>[]>;
  /**
   * Lists the viewer's own sessions for `sessions.v1.list`, after asking the viewer; resolves
   * `null` when the viewer does not allow it. Without it, the call goes to the RPC route.
   */
  listSessions?: (
    request: SpaceSessionListRequest,
    signal: AbortSignal,
  ) => Promise<{
    items: SpaceViewerSession[];
    nextCursor: string | null;
  } | null>;
  /**
   * Reads a Factory project's tickets for `tickets.v1.*`, already in the SDK's shape. The request
   * names the project, or none for the space's Home project. Throw a `BridgeError` or a
   * `SpaceApiError` to refuse. Without it, ticket calls are refused.
   */
  tickets?: {
    read: (request: SpaceTicketRequest, signal: AbortSignal) => Promise<unknown>;
  };
  /**
   * Answers `sessions.v1.pendingInput` and `sessions.v1.showPendingInput`. `read` resolves `null`
   * when the viewer does not let the space see their sessions. `show` opens the session's own
   * answer UI beside `rect` and resolves a token that `pendingInputClosed` later names; throw a
   * `BridgeError` to refuse it. Without it, both calls are refused.
   */
  pendingInput?: {
    read: (signal: AbortSignal) => Promise<SpacePendingInputItem[] | null>;
    show: (
      request: SpacePendingInputShowRequest,
      signal: AbortSignal,
    ) => Promise<{ token: string }>;
  };
  /**
   * Keeps what the frame's watches read for a later frame, and forgets it when the frame writes
   * data or a fresh read fails. `context` names everything a later frame must match.
   */
  watchCache?: { cache: SpaceWatchCache; context: SpaceWatchCacheContext };
  /** Called with a watch's collection and list limit when the frame first reads it. */
  onWatchRead?: (collection: string, limit: number) => void;
  /**
   * Told once, when the server first refuses a call because a newer revision changed what it
   * uses. Later calls still go out: the viewer may be using the page, and only the server knows
   * which of its collections stayed the same.
   */
  onRevisionChanged?: () => void;
  /** Receives the wire code of a data call the server refused or failed (not a revision change). */
  onRpcFailed?: (code: string) => void;
  onClosed?: (reason: SpaceBridgeCloseReason) => void;
  now?: () => number;
}

export interface SpaceBridge {
  dispose: () => void;
  /** Tells the frame whether the viewer's space session is being created now. */
  setAgentStarting: (starting: boolean) => void;
  /**
   * Tells a frame that subscribed which sessions wait for the viewer's answer, when that changed.
   * `answeredSessionIds` names the sessions, among those that just left `items`, that the viewer
   * answered; see `SpacePendingInputEventMessage`.
   */
  setPendingInput: (items: SpacePendingInputItem[], answeredSessionIds?: string[]) => void;
  /** Tells the frame that the answer UI `token` names closed. */
  pendingInputClosed: (token: string, answered: boolean) => void;
  /** Tells the frame whether push delivers its space's changes. */
  setPushLive: (live: boolean) => void;
  /**
   * Hands the frame the push snapshot: each subscribed collection's first records, by ID and
   * version. With `partial`, only the named collections are reconciled; the others are unchanged.
   */
  deliverSnapshot: (
    collections: Record<string, { id: string; version: string }[]>,
    partial?: boolean,
  ) => void;
  /**
   * Hands the frame changes the push stream delivered. `entries` names each changed collection's
   * records and versions when the frame can compare them with what it holds.
   */
  deliverChanges: (
    changed: string[],
    resync: boolean,
    entries?: Record<string, { id: string; version: string; deleted: boolean }[]>,
  ) => void;
  /** Asks the frame to return focus to the opener of `token` after its close redraw settles. */
  returnPendingInputFocus: (token: string) => void;
  /** Tells the frame the app's look changed, when it did. */
  setTheme: (theme: SpaceTheme) => void;
  /**
   * Whether the frame is off screen to the viewer. The frame is told so its polls wait; its calls
   * still go through, as they do for a frame on a surface that is not showing it.
   */
  setHidden: (hidden: boolean) => void;
  /** Asks the page to open the item a link named; a page that connects its listener later still gets it. */
  openItem: (item: string) => void;
  /**
   * Whether the frame is parked, kept running off screen by the frame cache. While it is, any call
   * the frame makes is refused: a parked space reads and writes nothing.
   */
  setParked: (parked: boolean) => void;
  /** The page is shown now: it may do all that a shown page may. */
  endStandby: () => void;
  /** Asks the page for what the viewer has in it, for a newer revision's page to take up. */
  askPageState: () => void;
  /** The page stays after all: it takes input again. */
  cancelPageState: () => void;
  /** Gives the page what an older revision's page handed over. */
  givePageState: (state: SpacePageState) => void;
  /**
   * A newer revision is published. The server judges the frame's record calls and actions by it,
   * but the host answers for the viewer's sessions and tickets, which that revision may no longer
   * ask for: the frame gets no more of those.
   */
  setSuperseded: () => void;
  /**
   * Whether the viewer's decision on letting the space see their sessions is open. While it is,
   * the deadlines of `sessions.v1.*` calls wait for it; the frame is told so it holds its own.
   */
  setConsentPending: (pending: boolean) => void;
}

const MAX_ERROR_MESSAGE_LENGTH = 500;

/** A failure the frame sees with this code and message. */
export class BridgeError extends Error {
  readonly code: SpaceErrorCode;
  constructor(code: SpaceErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireKeys(
  params: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
): void {
  for (const key of Object.keys(params)) {
    if (!required.includes(key) && !optional.includes(key)) {
      throw new BridgeError("INVALID_ARGUMENT", `Unexpected parameter "${key.slice(0, 64)}"`);
    }
  }
  for (const key of required) {
    if (!(key in params)) {
      throw new BridgeError("INVALID_ARGUMENT", `Missing parameter "${key}"`);
    }
  }
}

function requireString(params: Record<string, unknown>, key: string, maxLength: number): string {
  const value = params[key];
  if (typeof value !== "string" || value.length === 0 || value.length > maxLength) {
    throw new BridgeError(
      "INVALID_ARGUMENT",
      `"${key}" must be a non-empty string of at most ${maxLength} characters`,
    );
  }
  return value;
}

function camelToSnake(key: string): string {
  return key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
}

function snakeToCamelKeys(value: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    result[key.replace(/_([a-z])/g, (_match, letter: string) => letter.toUpperCase())] = entry;
  }
  return result;
}

const SESSION_PARAM_KEY = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
const SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/;
// An RRULE as Automations stores it, such as `FREQ=DAILY;BYHOUR=9;BYMINUTE=0`.
const RRULE = /^[A-Z]+=[A-Za-z0-9,+-]+(;[A-Z]+=[A-Za-z0-9,+-]+)*$/;

/** Validates a `sessions.v1.list` call answered by the host. */
export function toSessionListRequest(params: Record<string, unknown>): SpaceSessionListRequest {
  requireKeys(params, [], ["limit", "after"]);
  const limit = params.limit ?? 50;
  if (
    typeof limit !== "number" ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > SPACE_LIMITS.maxListLimit
  ) {
    throw new BridgeError(
      "INVALID_ARGUMENT",
      `"limit" must be an integer from 1 to ${SPACE_LIMITS.maxListLimit}`,
    );
  }
  return params.after === undefined
    ? { limit }
    : { limit, after: requireString(params, "after", 128) };
}

/**
 * A validated `tickets.v1.*` call. `summary` has no parameters; `list` pages the stage's tickets.
 * `projectId` names the project; without it the host reads the project whose Home shows the space.
 */
export type SpaceTicketRequest = (
  { kind: "summary" } | { kind: "list"; limit: number; stageId?: string; cursor?: string }
) & { projectId?: string };

/** Validates a `tickets.v1.*` call; a `projectId` only names the project, the host decides access. */
export function toSpaceTicketRequest(
  method: SpaceTicketMethod,
  params: Record<string, unknown>,
): SpaceTicketRequest {
  const projectId = params.projectId === undefined ? undefined : requireProjectId(params.projectId);
  const project = projectId === undefined ? {} : { projectId };
  if (method === "tickets.v1.summary") {
    requireKeys(params, [], ["projectId"]);
    return { kind: "summary", ...project };
  }
  requireKeys(params, [], ["stageId", "limit", "cursor", "projectId"]);
  const limit = params.limit ?? SPACE_LIMITS.defaultTicketListLimit;
  if (
    typeof limit !== "number" ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > SPACE_LIMITS.maxTicketListLimit
  ) {
    throw new BridgeError(
      "INVALID_ARGUMENT",
      `"limit" must be an integer from 1 to ${SPACE_LIMITS.maxTicketListLimit}`,
    );
  }
  const stageId =
    params.stageId === undefined
      ? undefined
      : requireString(params, "stageId", SPACE_LIMITS.maxIdentifierLength);
  const cursor = params.cursor === undefined ? undefined : requireString(params, "cursor", 4096);
  return {
    kind: "list",
    limit,
    ...(stageId === undefined ? {} : { stageId }),
    ...(cursor === undefined ? {} : { cursor }),
    ...project,
  };
}

function requireProjectId(value: unknown): string {
  if (typeof value !== "string" || !SPACE_PROJECT_ID_PATTERN.test(value)) {
    throw new BridgeError("INVALID_ARGUMENT", '"projectId" must be a project ID');
  }
  return value;
}

/** What a frame was last told about pending input, compared to decide whether to tell it again. */
function pendingInputKey(items: SpacePendingInputItem[], answered: readonly string[]): string {
  return JSON.stringify([items, answered]);
}

/** Validates a `sessions.v1.pendingInput` call: `subscribe` keeps the frame told of changes. */
export function toPendingInputRequest(params: Record<string, unknown>): { subscribe: boolean } {
  requireKeys(params, [], ["subscribe"]);
  if (params.subscribe !== undefined && typeof params.subscribe !== "boolean") {
    throw new BridgeError("INVALID_ARGUMENT", '"subscribe" must be a boolean');
  }
  return { subscribe: params.subscribe === true };
}

/** A `sessions.v1.showPendingInput` call: whose answer UI, beside what (in the frame's viewport). */
export interface SpacePendingInputShowRequest {
  sessionId: string;
  rect: { x: number; y: number; width: number; height: number };
}

/** Validates a `sessions.v1.showPendingInput` call. */
export function toPendingInputShowRequest(
  params: Record<string, unknown>,
): SpacePendingInputShowRequest {
  requireKeys(params, ["sessionId", "rect"]);
  const sessionId = params.sessionId;
  if (typeof sessionId !== "string" || !SESSION_ID.test(sessionId)) {
    throw new BridgeError("INVALID_ARGUMENT", '"sessionId" must be a session ID');
  }
  const rect = params.rect;
  if (
    !isRecord(rect) ||
    Object.keys(rect).some((key) => !["x", "y", "width", "height"].includes(key)) ||
    !finiteNumber(rect.x) ||
    !finiteNumber(rect.y) ||
    !finiteNumber(rect.width) ||
    !finiteNumber(rect.height)
  ) {
    throw new BridgeError("INVALID_ARGUMENT", '"rect" must be the anchor element\'s box');
  }
  return {
    sessionId,
    rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
  };
}

function requireDisplay<T extends SpaceNavigationDisplay>(
  params: Record<string, unknown>,
  allowed: readonly T[],
): T {
  const display = params.display ?? "tab";
  if (!allowed.includes(display as T)) {
    throw new BridgeError("INVALID_ARGUMENT", `"display" must be one of ${allowed.join(", ")}`);
  }
  return display as T;
}

const ACTION_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;
// The server's operation ID pattern.
const OPERATION_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/;
const MAX_ACTION_PARAMS_BYTES = 8 * 1024;

/** Validates an `agent.v1.request` call; the server checks it against the space's declared actions. */
export function toActionRequest(params: Record<string, unknown>): SpaceActionRequest {
  requireKeys(params, ["action"], ["params", "operationId"]);
  const action = params.action;
  if (typeof action !== "string" || !ACTION_NAME.test(action)) {
    throw new BridgeError(
      "INVALID_ARGUMENT",
      '"action" must be the name of one of the space\'s actions',
    );
  }
  const actionParams = params.params ?? {};
  if (!isRecord(actionParams) || !isJsonDocumentValue(actionParams)) {
    throw new BridgeError("INVALID_ARGUMENT", '"params" must be a JSON object');
  }
  if ((serializedByteLength(actionParams) ?? Infinity) > MAX_ACTION_PARAMS_BYTES) {
    throw new BridgeError(
      "INVALID_ARGUMENT",
      `"params" must be at most ${MAX_ACTION_PARAMS_BYTES / 1024} KiB`,
    );
  }
  if (params.operationId === undefined) return { action, params: actionParams };
  const operationId = requireString(params, "operationId", SPACE_LIMITS.maxOperationIdLength);
  if (!OPERATION_ID.test(operationId)) {
    throw new BridgeError(
      "INVALID_ARGUMENT",
      '"operationId" must be letters, digits and _ . : - starting with a letter or digit',
    );
  }
  return { action, params: actionParams, operationId };
}

// Leaves room for the suffix a request gets when the space session takes it instead.
const MAX_EACH_OPERATION_ID_LENGTH = SPACE_LIMITS.maxOperationIdLength - 8;

/** Validates an `agent.v1.requestEach` call: one action, and each session once. */
export function toEachRequest(params: Record<string, unknown>): SpaceEachRequest {
  requireKeys(params, ["action", "requests"], []);
  const items = params.requests;
  if (
    !Array.isArray(items) ||
    items.length === 0 ||
    items.length > SPACE_LIMITS.maxTargetedRequests
  ) {
    throw new BridgeError(
      "INVALID_ARGUMENT",
      `"requests" must be 1 to ${SPACE_LIMITS.maxTargetedRequests} requests`,
    );
  }
  let action = "";
  const requests = items.map((item: unknown) => {
    if (!isRecord(item)) {
      throw new BridgeError("INVALID_ARGUMENT", "Each request must be an object");
    }
    requireKeys(item, ["sessionId", "operationId"], ["params"]);
    const { sessionId } = item;
    if (typeof sessionId !== "string" || !SESSION_ID.test(sessionId)) {
      throw new BridgeError("INVALID_ARGUMENT", '"sessionId" must be a session ID');
    }
    const checked = toActionRequest({
      action: params.action,
      params: item.params ?? {},
      operationId: item.operationId,
    });
    const operationId = checked.operationId ?? "";
    if (operationId.length > MAX_EACH_OPERATION_ID_LENGTH) {
      throw new BridgeError(
        "INVALID_ARGUMENT",
        `"idempotencyKey" must be at most ${MAX_EACH_OPERATION_ID_LENGTH} characters here`,
      );
    }
    action = checked.action;
    return { sessionId, params: checked.params, operationId };
  });
  if (
    new Set(requests.map(({ sessionId }) => sessionId)).size < requests.length ||
    new Set(requests.map(({ operationId }) => operationId)).size < requests.length
  ) {
    throw new BridgeError("INVALID_ARGUMENT", "Name each session, and each idempotencyKey, once");
  }
  return { action, requests };
}

/** The longest selected text a space reports; the frame cuts a longer selection to this. */
export const SELECTION_TEXT_LIMIT = 4000;

/** What the viewer selected in a space; `rect` is in the frame's viewport. */
export interface SpaceSelection {
  text: string;
  rect: { x: number; y: number; width: number; height: number };
  ref?: string;
  label?: string;
  occurrence: number;
}

function finiteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * What a page said with `ui.v1.pageState`: that it can hand over and take over, its state, that
 * it took another page's state up, or that one of these failed.
 */
export type SpacePageStateReport =
  | { kind: "ready" }
  | { kind: "state"; state: SpacePageState }
  | { kind: "restored" }
  | { kind: "failed" }
  /** The page ended its SDK client: it can't hand over anymore. */
  | { kind: "gone" };

/** Validates a `ui.v1.pageState` report. */
export function toPageStateReport(params: Record<string, unknown>): SpacePageStateReport {
  requireKeys(params, [], ["state", "attempt", "restored", "failed", "gone"]);
  if (params.gone !== undefined) return { kind: "gone" };
  if (params.failed !== undefined) return { kind: "failed" };
  if (params.restored !== undefined) return { kind: "restored" };
  if (params.state === undefined) return { kind: "ready" };
  const state = params.state;
  if (!isRecord(state) || !finiteNumber(state.scrollX) || !finiteNumber(state.scrollY)) {
    throw new BridgeError("INVALID_ARGUMENT", "Invalid page state");
  }
  const { value, scrollX, scrollY } = state;
  return {
    kind: "state",
    state: { value: value ?? null, scrollX: scrollX as number, scrollY: scrollY as number },
  };
}

/** Validates a `ui.v1.selection` report. */
export function toSelection(params: Record<string, unknown>): SpaceSelection | null {
  requireKeys(params, ["selection"], []);
  const selection = params.selection;
  if (selection === null) {
    return null;
  }
  if (!isRecord(selection)) {
    throw new BridgeError("INVALID_ARGUMENT", '"selection" must be an object or null');
  }
  requireKeys(selection, ["text", "rect", "occurrence"], ["ref", "label"]);
  const { text, rect, occurrence, ref, label } = selection;
  const validText =
    typeof text === "string" && text.trim() !== "" && text.length <= SELECTION_TEXT_LIMIT;
  const validRect =
    isRecord(rect) &&
    finiteNumber(rect.x) &&
    finiteNumber(rect.y) &&
    finiteNumber(rect.width) &&
    finiteNumber(rect.height);
  const validOccurrence =
    Number.isInteger(occurrence) &&
    (occurrence as number) >= 1 &&
    (occurrence as number) <= 100_000;
  const validRef = ref === undefined || (typeof ref === "string" && ref.length <= 200);
  const validLabel = label === undefined || (typeof label === "string" && label.length <= 200);
  if (!validText || !validRect || !validOccurrence || !validRef || !validLabel) {
    throw new BridgeError("INVALID_ARGUMENT", "Invalid selection");
  }
  return {
    text: text as string,
    rect: {
      x: rect.x as number,
      y: rect.y as number,
      width: rect.width as number,
      height: rect.height as number,
    },
    occurrence: occurrence as number,
    ...(ref === undefined ? {} : { ref: ref as string }),
    ...(label === undefined ? {} : { label: label as string }),
  };
}

const MAX_PROGRESS_IDS = 20;
const ACTION_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** Validates an `agent.v1.progress` call: up to 20 action IDs, or none for the viewer's tracked actions. */
export function toActionProgressRequest(params: Record<string, unknown>): string[] {
  requireKeys(params, [], ["actionIds"]);
  const ids = params.actionIds ?? [];
  if (
    !Array.isArray(ids) ||
    ids.length > MAX_PROGRESS_IDS ||
    !ids.every((id) => typeof id === "string" && ACTION_ID.test(id))
  ) {
    throw new BridgeError(
      "INVALID_ARGUMENT",
      `"actionIds" must be at most ${MAX_PROGRESS_IDS} action IDs`,
    );
  }
  return ids as string[];
}

/** Validates a navigation call's parameters. */
export function toPageRequest(
  method: SpaceNavigationMethod,
  params: Record<string, unknown>,
): SpacePageRequest {
  if (method === "navigation.v1.newSession") {
    requireKeys(params, [], ["prompt", "display"]);
    const prompt =
      params.prompt === undefined || params.prompt === ""
        ? ""
        : requireString(params, "prompt", SPACE_LIMITS.maxSessionPromptLength);
    return {
      kind: "newSession",
      prompt: prompt.trim(),
      display: requireDisplay(params, SPACE_NAVIGATION_DISPLAYS),
    };
  }
  if (method === "navigation.v1.newAutomation") {
    requireKeys(params, ["name", "prompt"], ["schedule", "display"]);
    const display = requireDisplay(params, ["tab", "page"] as const);
    const name = requireString(params, "name", 200).trim();
    const prompt = requireString(params, "prompt", SPACE_LIMITS.maxSessionPromptLength).trim();
    if (name === "" || prompt === "") {
      throw new BridgeError("INVALID_ARGUMENT", "An automation needs a name and a prompt");
    }
    if (params.schedule === undefined) {
      return { kind: "newAutomation", name, prompt, display };
    }
    const schedule = requireString(params, "schedule", 200).trim();
    if (!RRULE.test(schedule)) {
      throw new BridgeError(
        "INVALID_ARGUMENT",
        "schedule must be an RRULE such as FREQ=DAILY;BYHOUR=9;BYMINUTE=0",
      );
    }
    return { kind: "newAutomation", name, prompt, schedule, display };
  }
  if (method === "navigation.v1.openUrl") {
    requireKeys(params, ["url"]);
    const input = requireString(params, "url", SPACE_LIMITS.maxExternalUrlLength);
    const hasControl = Array.from(input).some((ch) => {
      const code = ch.charCodeAt(0);
      return code < 0x20 || code === 0x7f;
    });
    const raw = input.trim();
    if (raw === "" || hasControl) {
      throw new BridgeError("INVALID_ARGUMENT", "url must be a valid https URL");
    }
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      throw new BridgeError("INVALID_ARGUMENT", "url must be a valid absolute https URL");
    }
    if (parsed.protocol !== "https:") {
      throw new BridgeError("INVALID_ARGUMENT", "Only https URLs can be opened");
    }
    if (parsed.username !== "" || parsed.password !== "") {
      throw new BridgeError("INVALID_ARGUMENT", "URLs with embedded credentials are not allowed");
    }
    return { kind: "openUrl", url: parsed.href };
  }
  requireKeys(params, ["sessionId"], ["display"]);
  const sessionId = requireString(params, "sessionId", 128);
  if (!SESSION_ID.test(sessionId)) {
    throw new BridgeError("INVALID_ARGUMENT", "Invalid session ID");
  }
  return {
    kind: "openSession",
    sessionId,
    display: requireDisplay(params, SPACE_NAVIGATION_DISPLAYS),
  };
}

/** Converts the SDK's parameters into the RPC route's shape, rejecting anything unexpected. */
export function toRpcParams(
  method: SpaceMethod,
  params: Record<string, unknown>,
): Record<string, unknown> {
  const id = SPACE_LIMITS.maxIdentifierLength;
  const op = SPACE_LIMITS.maxOperationIdLength;
  switch (method) {
    case "data.v1.get":
      requireKeys(params, ["collection", "id"]);
      return {
        collection: requireString(params, "collection", id),
        id: requireString(params, "id", id),
      };
    case "data.v1.changes": {
      requireKeys(params, [], ["since"]);
      const result: { since?: string } = {};
      if (params.since !== undefined) {
        // The cursor is an opaque server token.
        result.since = requireString(params, "since", 256);
      }
      return result;
    }
    case "data.v1.list": {
      requireKeys(params, ["collection"], ["limit", "cursor"]);
      const result: { collection: string; limit?: number; cursor?: string } = {
        collection: requireString(params, "collection", id),
      };
      if (params.limit !== undefined) {
        const limit = params.limit;
        if (
          typeof limit !== "number" ||
          !Number.isInteger(limit) ||
          limit < 1 ||
          limit > SPACE_LIMITS.maxListLimit
        ) {
          throw new BridgeError(
            "INVALID_ARGUMENT",
            `"limit" must be an integer from 1 to ${SPACE_LIMITS.maxListLimit}`,
          );
        }
        result.limit = limit;
      }
      if (params.cursor !== undefined) {
        // Cursors are opaque server tokens and can be longer than identifiers.
        result.cursor = requireString(params, "cursor", 4096);
      }
      return result;
    }
    case "data.v1.create": {
      requireKeys(params, ["collection", "value", "operationId"], ["id"]);
      const result: {
        collection: string;
        value: unknown;
        operation_id: string;
        id?: string;
      } = {
        collection: requireString(params, "collection", id),
        value: params.value,
        operation_id: requireString(params, "operationId", op),
      };
      if (params.id !== undefined) {
        result.id = requireString(params, "id", id);
      }
      return result;
    }
    case "data.v1.replace":
      requireKeys(params, ["collection", "id", "value", "ifVersion", "operationId"]);
      return {
        collection: requireString(params, "collection", id),
        id: requireString(params, "id", id),
        value: params.value,
        if_version: requireString(params, "ifVersion", 4096),
        operation_id: requireString(params, "operationId", op),
      };
    case "data.v1.delete":
      requireKeys(params, ["collection", "id", "ifVersion", "operationId"]);
      return {
        collection: requireString(params, "collection", id),
        id: requireString(params, "id", id),
        if_version: requireString(params, "ifVersion", 4096),
        operation_id: requireString(params, "operationId", op),
      };
    case "sessions.v1.list": {
      const result: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(params)) {
        if (!SESSION_PARAM_KEY.test(key)) {
          throw new BridgeError("INVALID_ARGUMENT", "Session parameter names must be alphanumeric");
        }
        result[camelToSnake(key)] = value;
      }
      return result;
    }
    case "sessions.v1.pendingInput":
    case "sessions.v1.showPendingInput":
    case "tickets.v1.summary":
    case "tickets.v1.list":
    case "navigation.v1.newSession":
    case "navigation.v1.openSession":
    case "navigation.v1.newAutomation":
    case "navigation.v1.openUrl":
    case "agent.v1.request":
    case "agent.v1.requestEach":
    case "agent.v1.progress":
    case "ui.v1.selection":
    case "ui.v1.pageState":
      throw new BridgeError("INTERNAL", "Navigation and action calls are handled by the host");
  }
}

function toSdkDocument(value: unknown): Record<string, unknown> {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.version !== "string") {
    throw new BridgeError("INTERNAL", "The server returned a malformed document");
  }
  return {
    id: value.id,
    value: value.value,
    version: value.version,
    createdAt: value.created_at,
    updatedAt: value.updated_at,
    createdBy: value.created_by,
    updatedBy: value.updated_by,
  };
}

/** Converts an RPC result into the SDK's camelCase shape. */
export function toSdkResult(method: SpaceMethod, result: unknown): unknown {
  switch (method) {
    case "data.v1.get":
      return result === null || result === undefined ? null : toSdkDocument(result);
    case "data.v1.changes": {
      if (
        !isRecord(result) ||
        typeof result.cursor !== "string" ||
        !Array.isArray(result.changed) ||
        !result.changed.every((name) => typeof name === "string") ||
        typeof result.resync !== "boolean" ||
        typeof result.more !== "boolean"
      ) {
        throw new BridgeError("INTERNAL", "The server returned a malformed change check");
      }
      return {
        cursor: result.cursor,
        changed: result.changed as string[],
        resync: result.resync,
        more: result.more,
      };
    }
    case "data.v1.list": {
      if (!isRecord(result) || !Array.isArray(result.items)) {
        throw new BridgeError("INTERNAL", "The server returned a malformed page");
      }
      const nextCursor = result.next_cursor;
      return {
        items: result.items.map(toSdkDocument),
        nextCursor: typeof nextCursor === "string" && nextCursor !== "" ? nextCursor : null,
      };
    }
    case "data.v1.create":
    case "data.v1.replace":
      return toSdkDocument(result);
    case "data.v1.delete":
      if (
        !isRecord(result) ||
        typeof result.id !== "string" ||
        typeof result.version !== "string"
      ) {
        throw new BridgeError("INTERNAL", "The server returned a malformed deletion");
      }
      return { id: result.id, version: result.version, deleted: true };
    case "sessions.v1.list":
      return isRecord(result) ? snakeToCamelKeys(result) : result;
    case "sessions.v1.pendingInput":
    case "sessions.v1.showPendingInput":
    case "tickets.v1.summary":
    case "tickets.v1.list":
    case "navigation.v1.newSession":
    case "navigation.v1.openSession":
    case "navigation.v1.newAutomation":
    case "navigation.v1.openUrl":
    case "agent.v1.request":
    case "agent.v1.requestEach":
    case "agent.v1.progress":
    case "ui.v1.selection":
    case "ui.v1.pageState":
      return result;
  }
}

const REQUEST_ID = /^[A-Za-z0-9_.:-]{1,128}$/;

const STATUS_CODES: Record<number, SpaceErrorCode> = {
  400: "INVALID_ARGUMENT",
  401: "UNAUTHENTICATED",
  403: "PERMISSION_DENIED",
  404: "NOT_FOUND",
  409: "CONFLICT",
  413: "INVALID_ARGUMENT",
  429: "RESOURCE_EXHAUSTED",
  501: "UNSUPPORTED",
  502: "UNAVAILABLE",
  503: "UNAVAILABLE",
  504: "UNAVAILABLE",
};

function isRevisionChange(error: SpaceApiError): boolean {
  if (!isRecord(error.details)) {
    return false;
  }
  const reason = error.details.reason;
  return (
    (typeof reason === "string" && reason.toUpperCase() === "REVISION_CHANGED") ||
    typeof error.details.published_revision === "string"
  );
}

/** A delivery that failed after the message may have reached its session (`notSent` is false). */
function isDeliveryUncertain(error: unknown): boolean {
  return error instanceof BridgeError && (error as { notSent?: unknown }).notSent === false;
}

/** The server answers 503 with reason "busy" when a change was refused before it wrote anything. */
function isRefusedBeforeWrite(error: SpaceApiError): boolean {
  return isRecord(error.details) && error.details.reason === "busy";
}

/**
 * Maps a failed call to the code and message the frame sees. For a change, a failure with no
 * answer or a server failure leaves its outcome open, so the frame is told it may have applied.
 */
export function toWireError(error: unknown, options: { mutating?: boolean } = {}): SpaceWireError {
  const outcomeUnknown =
    options.mutating === true &&
    (error instanceof TypeError ||
      (error instanceof SpaceApiError && error.status >= 500 && !isRefusedBeforeWrite(error)) ||
      isDeliveryUncertain(error));
  if (error instanceof BridgeError) {
    return {
      code: error.code,
      message: error.message,
      ...(outcomeUnknown ? { mayHaveApplied: true } : {}),
    };
  }
  if (error instanceof SpaceApiError) {
    let code: SpaceWireError["code"];
    if (error.status === 409 && isRevisionChange(error)) {
      code = "REVISION_CHANGED";
    } else if (
      isWellFormedErrorCode(error.code) &&
      error.code !== "REVISION_CHANGED" &&
      error.code !== "DISPOSED"
    ) {
      // Includes codes this web app does not know (for example a future one); the status is
      // only a fallback, because a 409 is not always a version conflict.
      code = error.code;
    } else {
      code = STATUS_CODES[error.status] ?? (error.status >= 500 ? "UNAVAILABLE" : "INTERNAL");
    }
    // The request ID is for support and logs, so it travels beside the message, not in it.
    return {
      code,
      message: error.message.slice(0, MAX_ERROR_MESSAGE_LENGTH),
      ...(error.requestId && REQUEST_ID.test(error.requestId)
        ? { requestId: error.requestId }
        : {}),
      ...(outcomeUnknown ? { mayHaveApplied: true } : {}),
    };
  }
  if (error instanceof TypeError) {
    return {
      code: "UNAVAILABLE",
      message: "Omnigent could not reach the server.",
      ...(outcomeUnknown ? { mayHaveApplied: true } : {}),
    };
  }
  return { code: "INTERNAL", message: "The request failed." };
}

/** Whether a response may be sent; the cache keeps only pages the frame receives. */
function fitsMessageBudget(message: SpaceResponseMessage): boolean {
  const size = serializedByteLength(message);
  return size !== undefined && size <= SPACE_LIMITS.maxMessageBytes;
}

function isKeptWatchRead(
  message: SpaceRequestMessage,
  rpcParams: Record<string, unknown>,
): boolean {
  return (
    message.method === "data.v1.list" && message.watch === true && rpcParams.cursor === undefined
  );
}

function keptParams(rpcParams: Record<string, unknown>): SpaceCachedRead["params"] {
  return {
    collection: rpcParams.collection as string,
    ...(rpcParams.limit === undefined ? {} : { limit: rpcParams.limit as number }),
  };
}

/** A hand-over takes a handful of reports; a page that sends more isn't handed over. */
const MAX_PAGE_STATES_PER_MINUTE = 60;

/** What a page not shown yet may call besides reading records: none of it asks or changes anything. */
const STANDBY_METHODS: ReadonlySet<SpaceMethod> = new Set<SpaceMethod>([
  "agent.v1.progress",
  "ui.v1.pageState",
]);

/** One call's deadline: held while the viewer decides, then running again from a fresh full deadline. */
interface CallDeadline {
  hold: () => void;
  release: () => void;
  stop: () => void;
}

export function startSpaceBridge(options: StartSpaceBridgeOptions): SpaceBridge {
  const {
    port,
    context,
    callRpc,
    openPage,
    requestAction,
    requestActionEach,
    actionProgress,
    onSelection,
    onPageState,
    listSessions,
    tickets,
    pendingInput,
    watchCache,
    onWatchRead,
    onRevisionChanged,
    onRpcFailed,
    onClosed,
  } = options;
  const now = options.now ?? Date.now;
  const granted = new Set<SpaceCapability>(context.capabilities);
  const inFlight = new Map<string, AbortController>();
  const recentRequests: number[] = [];
  const recentPageStates: number[] = [];
  let violations = 0;
  let closed = false;
  let revisionChanged = false;
  let superseded = false;
  // Whether the frame asked to be told of pending input changes, and what it was last told.
  let pendingInputSubscribed = false;
  let pendingInputSent = "";
  // The look the frame was last sent: its init context, then each change.
  let themeSent = context.theme ? JSON.stringify(context.theme) : "";
  // Whether the viewer's decision on letting the space see their sessions is open, and the
  // deadlines of the calls it holds.
  let consentPending = false;
  const sessionDeadlines = new Set<CallDeadline>();

  function respond(message: SpaceResponseMessage): void {
    if (closed) {
      return;
    }
    if (message.ok && !fitsMessageBudget(message)) {
      respond({
        v: SPACE_PROTOCOL_VERSION,
        kind: "response",
        id: message.id,
        ok: false,
        error: {
          code: "RESOURCE_EXHAUSTED",
          message: "The result exceeds the message size budget.",
        },
      });
      return;
    }
    port.postMessage(message);
  }

  function fail(id: string, error: SpaceWireError): void {
    respond({
      v: SPACE_PROTOCOL_VERSION,
      kind: "response",
      id,
      ok: false,
      error,
    });
  }

  function close(reason: SpaceBridgeCloseReason): void {
    if (closed) {
      return;
    }
    for (const [id, controller] of inFlight) {
      controller.abort();
      fail(id, { code: "DISPOSED", message: "The app frame was closed." });
    }
    inFlight.clear();
    closed = true;
    port.removeEventListener("message", handleMessage);
    port.close();
    onClosed?.(reason);
  }

  // Whether the frame is off screen to the viewer, so its polls wait.
  let frameHidden = false;
  // Whether the frame is parked, where its calls are refused.
  let frameParked = false;
  let standby = options.standby === true;
  let handOverAttempts = 0;
  /** The request for the page's state that still stands. */
  let openHandOver: number | undefined;

  function recordViolation(): void {
    violations += 1;
    if (violations > SPACE_LIMITS.maxProtocolViolations) {
      close("protocol_violations");
    }
  }

  function withinRateBudget(recent: number[], limit: number): boolean {
    const windowStart = now() - 60_000;
    while (recent.length > 0 && recent[0] <= windowStart) {
      recent.shift();
    }
    if (recent.length >= limit) {
      return false;
    }
    recent.push(now());
    return true;
  }

  // A call's deadline. A session or ticket call's deadline does not run while the viewer decides
  // whether the space may see their sessions or tickets, or send to them: it waits for that.
  function startDeadline(message: SpaceRequestMessage, controller: AbortController): CallDeadline {
    const consentCall =
      (SPACE_SESSION_METHODS as readonly string[]).includes(message.method) ||
      isSpaceTicketMethod(message.method) ||
      message.method === "agent.v1.requestEach";
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const disarm = () => {
      clearTimeout(timer);
      timer = undefined;
    };
    const deadline: CallDeadline = {
      hold: disarm,
      release: () => {
        if (timer === undefined && !stopped && !controller.signal.aborted) {
          timer = setTimeout(() => controller.abort(), message.deadlineMs);
        }
      },
      stop: () => {
        stopped = true;
        disarm();
        sessionDeadlines.delete(deadline);
      },
    };
    if (consentCall) sessionDeadlines.add(deadline);
    if (!(consentCall && consentPending)) deadline.release();
    return deadline;
  }

  async function run(message: SpaceRequestMessage, controller: AbortController): Promise<void> {
    const receivedAt = Date.now();
    const deadline = startDeadline(message, controller);
    let mutated = false;
    // Whether the server returned a result for this call, before the bridge converted it.
    let answered = false;
    let keptRead: Pick<SpaceCachedRead, "method" | "params"> | null = null;
    let keptToken = "";
    // A kept watch read that ends without storing leaves no page behind, whatever the cause: a
    // failure or a cancel by the frame. Closing the bridge keeps the page for the next frame.
    const forgetKeptRead = () => {
      if (keptRead && !closed) watchCache?.cache.drop(watchCache.context, keptRead, keptToken);
    };
    // Whether this call still owns its ID: cancelling it frees the ID for a new call.
    const stillCurrent = () => inFlight.get(message.id) === controller;
    try {
      if (isSpaceNavigationMethod(message.method)) {
        const request = toPageRequest(message.method, message.params);
        if (!openPage?.(request)) {
          throw new BridgeError(
            "PERMISSION_DENIED",
            "Omnigent opens a page only right after a click in the app.",
          );
        }
        respond({
          v: SPACE_PROTOCOL_VERSION,
          kind: "response",
          id: message.id,
          ok: true,
          result: { opened: true },
        });
        return;
      }
      if (message.method === "agent.v1.request") {
        const actionRequest = toActionRequest(message.params);
        if (!requestAction) {
          throw new BridgeError("UNSUPPORTED", "This host cannot run space actions.");
        }
        const outcome = await requestAction(
          actionRequest,
          controller.signal,
          receivedAt + message.deadlineMs,
        );
        if (stillCurrent()) {
          respond({
            v: SPACE_PROTOCOL_VERSION,
            kind: "response",
            id: message.id,
            ok: true,
            result: outcome,
          });
        }
        return;
      }
      if (message.method === "agent.v1.requestEach") {
        const eachRequest = toEachRequest(message.params);
        if (!requestActionEach) {
          throw new BridgeError("UNSUPPORTED", "This host cannot run space actions.");
        }
        const items = await requestActionEach(
          eachRequest,
          controller.signal,
          receivedAt + message.deadlineMs,
        );
        if (stillCurrent()) {
          respond({
            v: SPACE_PROTOCOL_VERSION,
            kind: "response",
            id: message.id,
            ok: true,
            result: { items },
          });
        }
        return;
      }
      if (message.method === "ui.v1.selection") {
        const selection = toSelection(message.params);
        onSelection?.(selection);
        respond({
          v: SPACE_PROTOCOL_VERSION,
          kind: "response",
          id: message.id,
          ok: true,
          result: { shown: Boolean(onSelection) },
        });
        return;
      }
      if (message.method === "ui.v1.pageState") {
        const report = toPageStateReport(message.params);
        // Answered first: the report can end this page.
        respond({
          v: SPACE_PROTOCOL_VERSION,
          kind: "response",
          id: message.id,
          ok: true,
          result: null,
        });
        // The page went on after this state was taken: it would miss what they typed since.
        if (report.kind === "state" && message.params.attempt !== openHandOver) return;
        onPageState?.(report);
        return;
      }
      if (message.method === "agent.v1.progress") {
        const actionIds = toActionProgressRequest(message.params);
        if (!actionProgress) {
          throw new BridgeError("UNSUPPORTED", "This host cannot read space action progress.");
        }
        const items = await actionProgress(actionIds, controller.signal);
        if (stillCurrent()) {
          respond({
            v: SPACE_PROTOCOL_VERSION,
            kind: "response",
            id: message.id,
            ok: true,
            result: { items },
          });
        }
        return;
      }
      if (message.method === "sessions.v1.pendingInput") {
        const { subscribe } = toPendingInputRequest(message.params);
        if (!pendingInput) {
          throw new BridgeError("UNSUPPORTED", "This host cannot say which sessions need input.");
        }
        const items = await pendingInput.read(controller.signal);
        if (items === null) {
          throw new BridgeError(
            "PERMISSION_DENIED",
            "The viewer did not allow this space to see their sessions.",
          );
        }
        if (stillCurrent()) {
          if (subscribe) {
            pendingInputSubscribed = true;
            pendingInputSent = pendingInputKey(items, []);
          }
          respond({
            v: SPACE_PROTOCOL_VERSION,
            kind: "response",
            id: message.id,
            ok: true,
            result: { items },
          });
        }
        return;
      }
      if (message.method === "sessions.v1.showPendingInput") {
        const request = toPendingInputShowRequest(message.params);
        if (!pendingInput) {
          throw new BridgeError("UNSUPPORTED", "This host cannot show a session's input.");
        }
        const shown = await pendingInput.show(request, controller.signal);
        if (stillCurrent()) {
          respond({
            v: SPACE_PROTOCOL_VERSION,
            kind: "response",
            id: message.id,
            ok: true,
            result: { token: shown.token },
          });
        }
        return;
      }
      if (isSpaceTicketMethod(message.method)) {
        // Only the host can say which project a call may read; without a handler, refuse.
        if (!tickets) {
          throw new BridgeError("UNSUPPORTED", "Tickets are not available in this space.");
        }
        const request = toSpaceTicketRequest(message.method, message.params);
        const result = await tickets.read(request, controller.signal);
        if (stillCurrent()) {
          respond({
            v: SPACE_PROTOCOL_VERSION,
            kind: "response",
            id: message.id,
            ok: true,
            result,
          });
        }
        return;
      }
      if (message.method === "sessions.v1.list" && listSessions) {
        const page = await listSessions(toSessionListRequest(message.params), controller.signal);
        if (page === null) {
          throw new BridgeError(
            "PERMISSION_DENIED",
            "The viewer did not allow this space to see their sessions.",
          );
        }
        if (stillCurrent()) {
          respond({
            v: SPACE_PROTOCOL_VERSION,
            kind: "response",
            id: message.id,
            ok: true,
            result: page,
          });
        }
        return;
      }
      const rpcParams = toRpcParams(message.method, message.params);
      if (isKeptWatchRead(message, rpcParams) && typeof rpcParams.limit === "number") {
        onWatchRead?.(String(rpcParams.collection), rpcParams.limit);
      }
      if (controller.signal.aborted) {
        throw new BridgeError("CANCELLED", "The call was cancelled.");
      }
      // Only a watch's first page is kept; any write may change what the kept pages hold.
      const keeping = watchCache && isKeptWatchRead(message, rpcParams) ? watchCache : null;
      mutated = watchCache !== undefined && SPACE_MUTATING_METHODS.has(message.method);
      if (mutated) watchCache?.cache.invalidateSpace(watchCache.context);
      const token = keeping ? keeping.cache.begin(keeping.context) : "";
      keptToken = token;
      keptRead = keeping ? { method: "data.v1.list", params: keptParams(rpcParams) } : null;
      const result = await callRpc(message.method, rpcParams, controller.signal).catch(
        (error: unknown) => {
          // A failed call, whether the server refused it or the request never got an answer. A
          // call the frame cancelled or the deadline ended is not a failure to report.
          if (!controller.signal.aborted) {
            const code = toWireError(error).code;
            if (code !== "REVISION_CHANGED") onRpcFailed?.(code);
          }
          throw error;
        },
      );
      answered = true;
      if (!stillCurrent()) {
        forgetKeptRead();
        return;
      }
      const sdkResult = toSdkResult(message.method, result);
      if (keeping && keptRead) {
        const page = sdkResult as SpaceCachedRead["result"];
        // Keep it only when the frame will receive it: an oversized page is refused below.
        const response: SpaceResponseMessage = {
          v: SPACE_PROTOCOL_VERSION,
          kind: "response",
          id: message.id,
          ok: true,
          result: sdkResult,
        };
        if (fitsMessageBudget(response)) {
          keeping.cache.store(keeping.context, { ...keptRead, result: page }, token);
        } else {
          forgetKeptRead();
        }
      }
      respond({
        v: SPACE_PROTOCOL_VERSION,
        kind: "response",
        id: message.id,
        ok: true,
        result: sdkResult,
      });
    } catch (error) {
      forgetKeptRead();
      if (!stillCurrent()) {
        return;
      }
      const mutating = SPACE_MUTATING_METHODS.has(message.method);
      const failure =
        controller.signal.aborted && !(error instanceof BridgeError)
          ? {
              code: "DEADLINE_EXCEEDED" as const,
              message: "The call did not finish in time.",
              ...(mutating ? { mayHaveApplied: true } : {}),
            }
          : toWireError(error, { mutating });
      // The server answered the change, so it was applied even when its result cannot be read.
      const wireError: SpaceWireError =
        mutating && answered ? { ...failure, mayHaveApplied: true } : failure;
      fail(message.id, wireError);
      if (wireError.code === "REVISION_CHANGED" && !revisionChanged) {
        revisionChanged = true;
        onRevisionChanged?.();
      }
    } finally {
      deadline.stop();
      // A write may have been applied even when it failed or timed out.
      if (mutated) watchCache?.cache.invalidateSpace(watchCache.context);
      // A cancelled call's ID can be reused by a new one: leave that one's entry alone.
      if (stillCurrent()) inFlight.delete(message.id);
    }
  }

  function handleMessage(event: MessageEvent): void {
    if (closed) {
      return;
    }
    const parsed = parseFrameMessage(event.data);
    if (!parsed.ok) {
      recordViolation();
      if (parsed.requestId !== undefined && !inFlight.has(parsed.requestId)) {
        fail(parsed.requestId, {
          code: "INVALID_ARGUMENT",
          message: parsed.reason,
        });
      }
      return;
    }
    const message = parsed.message;
    if (message.kind === "cancel") {
      const controller = inFlight.get(message.id);
      if (controller) {
        inFlight.delete(message.id);
        controller.abort();
      }
      return;
    }
    if (inFlight.has(message.id)) {
      recordViolation();
      return;
    }
    const endsHandOver = message.method === "ui.v1.pageState" && message.params.gone !== undefined;
    if (frameParked && !endsHandOver) {
      // A parked frame acts for no one: it reaches the server again once it shows.
      fail(message.id, { code: "UNAVAILABLE", message: "This space is not on screen." });
      return;
    }
    const required = SPACE_METHOD_CAPABILITY[message.method];
    if (required !== null && !granted.has(required)) {
      fail(message.id, {
        code: "UNSUPPORTED",
        message: `This app revision does not have the ${required} capability.`,
      });
      return;
    }
    if (standby && required !== "data.read" && !STANDBY_METHODS.has(message.method)) {
      // Never kept for later: this page may be thrown away, and a change it makes on load would
      // be made without the viewer, and again by the page that is shown in the end.
      fail(message.id, { code: "UNAVAILABLE", message: "This page is not shown yet." });
      return;
    }
    if (superseded && (required === "sessions.read" || required === "tickets.read")) {
      fail(message.id, {
        code: "REVISION_CHANGED",
        message: "A newer version of this space was published. Reload it to see this again.",
      });
      return;
    }
    // Whether a page may be replaced must not wait for its reads: it has a budget of its own.
    const handingOver = message.method === "ui.v1.pageState";
    const allowed = handingOver
      ? withinRateBudget(recentPageStates, MAX_PAGE_STATES_PER_MINUTE)
      : inFlight.size < SPACE_LIMITS.maxInFlightRequests &&
        withinRateBudget(recentRequests, SPACE_LIMITS.maxRequestsPerMinute);
    if (!allowed) {
      fail(message.id, {
        code: "RESOURCE_EXHAUSTED",
        message: "Too many calls from this app.",
      });
      // The page may be waiting for this one without taking input: it goes on instead.
      if (handingOver) onPageState?.({ kind: "failed" });
      return;
    }
    const controller = new AbortController();
    inFlight.set(message.id, controller);
    void run(message, controller);
  }

  port.addEventListener("message", handleMessage);
  port.start?.();
  port.postMessage({ v: SPACE_PROTOCOL_VERSION, kind: "init", context });

  let agentStarting = false;
  let pushLive = false;
  return {
    dispose: () => close("disposed"),
    setAgentStarting: (starting) => {
      if (closed || starting === agentStarting) return;
      agentStarting = starting;
      port.postMessage({
        v: SPACE_PROTOCOL_VERSION,
        kind: "event",
        event: "agent.starting",
        starting,
      });
    },
    setPendingInput: (items, answeredSessionIds = []) => {
      if (closed || superseded || !pendingInputSubscribed) return;
      const key = pendingInputKey(items, answeredSessionIds);
      if (key === pendingInputSent) return;
      pendingInputSent = key;
      port.postMessage({
        v: SPACE_PROTOCOL_VERSION,
        kind: "event",
        event: "sessions.pendingInput",
        items,
        answered: answeredSessionIds,
      });
    },
    setConsentPending: (pending) => {
      if (closed || pending === consentPending) return;
      consentPending = pending;
      for (const deadline of sessionDeadlines) {
        if (pending) deadline.hold();
        else deadline.release();
      }
      port.postMessage({
        v: SPACE_PROTOCOL_VERSION,
        kind: "event",
        event: "sessions.consent",
        pending,
      });
    },
    setTheme: (theme) => {
      if (closed) return;
      const key = JSON.stringify(theme);
      if (key === themeSent) return;
      themeSent = key;
      port.postMessage({
        v: SPACE_PROTOCOL_VERSION,
        kind: "event",
        event: "ui.theme",
        theme,
      });
    },
    setHidden: (hidden) => {
      if (closed || hidden === frameHidden) return;
      frameHidden = hidden;
      port.postMessage({
        v: SPACE_PROTOCOL_VERSION,
        kind: "event",
        event: "ui.visibility",
        hidden,
      });
    },
    openItem: (item) => {
      if (closed) return;
      port.postMessage({
        v: SPACE_PROTOCOL_VERSION,
        kind: "event",
        event: "navigation.openItem",
        item,
      });
    },
    setSuperseded: () => {
      superseded = true;
    },
    endStandby: () => {
      if (closed || !standby) return;
      standby = false;
      port.postMessage({ v: SPACE_PROTOCOL_VERSION, kind: "event", event: "ui.shown" });
    },
    askPageState: () => {
      if (closed) return;
      handOverAttempts += 1;
      openHandOver = handOverAttempts;
      port.postMessage({
        v: SPACE_PROTOCOL_VERSION,
        kind: "event",
        event: "ui.handOver",
        attempt: openHandOver,
      });
    },
    cancelPageState: () => {
      openHandOver = undefined;
      if (closed) return;
      port.postMessage({
        v: SPACE_PROTOCOL_VERSION,
        kind: "event",
        event: "ui.handOver",
        cancelled: true,
      });
    },
    givePageState: (state) => {
      if (closed) return;
      port.postMessage({ v: SPACE_PROTOCOL_VERSION, kind: "event", event: "ui.takeOver", state });
    },
    setParked: (parked) => {
      if (closed) return;
      frameParked = parked;
    },
    deliverSnapshot: (collections, partial = false) => {
      if (closed) return;
      port.postMessage({
        v: SPACE_PROTOCOL_VERSION,
        kind: "event",
        event: "space.snapshot",
        collections,
        partial,
      });
    },
    setPushLive: (live) => {
      if (closed || live === pushLive) return;
      pushLive = live;
      port.postMessage({
        v: SPACE_PROTOCOL_VERSION,
        kind: "event",
        event: "space.push",
        live,
      });
    },
    deliverChanges: (changed, resync, entries) => {
      if (closed) return;
      port.postMessage({
        v: SPACE_PROTOCOL_VERSION,
        kind: "event",
        event: "space.changes",
        changed,
        resync,
        ...(entries !== undefined ? { entries } : {}),
      });
    },
    pendingInputClosed: (token, answered) => {
      if (closed) return;
      port.postMessage({
        v: SPACE_PROTOCOL_VERSION,
        kind: "event",
        event: "sessions.pendingInputClosed",
        token,
        answered,
      });
    },
    returnPendingInputFocus: (token) => {
      if (closed) return;
      port.postMessage({
        v: SPACE_PROTOCOL_VERSION,
        kind: "event",
        event: "sessions.pendingInputFocus",
        token,
      });
    },
  };
}
