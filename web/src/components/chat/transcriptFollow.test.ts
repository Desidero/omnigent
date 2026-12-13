import { describe, expect, it } from "vitest";
import {
  type FollowEvent,
  type FollowIntent,
  type FollowState,
  INITIAL_FOLLOW_STATE,
  gateOpen,
  nextFollow,
} from "./transcriptFollow";

const following: FollowState = { ...INITIAL_FOLLOW_STATE, lastTop: 1_000 };
const escaped: FollowState = { ...following, following: false };

const scroll = (
  top: number,
  distance: number,
  { clampTo = null, direct = false }: { clampTo?: number | null; direct?: boolean } = {},
): FollowEvent => ({ type: "scroll", top, distance, clampTo, direct });
const input = (intent: FollowIntent, distance = 300, canScrollUp = true): FollowEvent => ({
  type: "input",
  intent,
  distance,
  canScrollUp,
});

describe("nextFollow", () => {
  it.each<[string, FollowState, FollowEvent, Partial<FollowState>]>([
    // Escape is positional: a move away from the end.
    ["a scroll up away from the end escapes", following, scroll(900, 100), { following: false }],
    ["a scroll up that stays at the end keeps following", following, scroll(990, 0), {}],
    ["a scroll down keeps following", following, scroll(1_100, 0), { following: true }],
    [
      "a scroll up with upward input behind it escapes, even at a clamp",
      { ...following, intent: "up" },
      scroll(900, 100, { clampTo: 900 }),
      { following: false },
    ],
    [
      "a move up without input onto an end the range shrank to is a clamp",
      following,
      scroll(900, 100, { clampTo: 900 }),
      { following: true, lastTop: 900 },
    ],
    [
      "a move up past the shrunk end is the reader, not the clamp",
      following,
      scroll(700, 300, { clampTo: 900 }),
      { following: false },
    ],
    [
      "a shrink whose end stays below the pane cannot have moved it",
      following,
      scroll(900, 100, { clampTo: 1_200 }),
      { following: false },
    ],
    [
      "a tap or Tab behind a move up escapes",
      { ...following, intent: "other" },
      scroll(900, 100),
      { following: false },
    ],
    [
      "a tap behind a clamp does not",
      { ...following, intent: "other" },
      scroll(900, 100, { clampTo: 900 }),
      { following: true },
    ],
    [
      "a move without input while our end command is on its way is the command's",
      { ...following, endPending: true },
      scroll(900, 10_000),
      { following: true },
    ],
    [
      "reader input escapes even while our end command is on its way",
      { ...following, endPending: true, intent: "up" },
      scroll(900, 10_000),
      { following: false },
    ],
    [
      "a move up after downward input is not the reader's gesture, so it escapes",
      { ...following, intent: "down" },
      scroll(900, 100),
      { following: false },
    ],
    // A direct gesture's direction is the pane's movement under it.
    [
      "a finger moving the pane up escapes and is upward intent",
      following,
      scroll(900, 100, { direct: true }),
      { following: false, intent: "up" },
    ],
    [
      "a clamp under a resting finger is not upward intent",
      following,
      scroll(900, 100, { direct: true, clampTo: 900 }),
      { following: true, intent: null },
    ],
    [
      "a finger moving the pane down to the end follows",
      escaped,
      scroll(1_300, 0, { direct: true }),
      { following: true, intent: "down" },
    ],
    // Escaped readers stay put until they come back with downward input.
    [
      "reaching the end with downward input follows",
      { ...escaped, intent: "down" },
      scroll(1_300, 0),
      { following: true },
    ],
    [
      "reaching the end without downward input does not",
      { ...escaped, intent: "up" },
      scroll(1_300, 0),
      { following: false },
    ],
    ["reaching the end with no input does not", escaped, scroll(1_300, 0), { following: false }],
    [
      "a shrink that clamps a reader to the end does not follow",
      { ...escaped, intent: "down", lastTop: 900 },
      scroll(1_100, 0, { clampTo: 1_100 }),
      { following: false },
    ],
    [
      "a partial scroll back down does not follow",
      { ...escaped, intent: "down" },
      scroll(1_100, 50),
      { following: false },
    ],
    // Input.
    ["upward input escapes before its scroll event", following, input("up"), { following: false }],
    [
      "upward input on a pane at its top does not escape",
      following,
      input("up", 0, false),
      { following: true },
    ],
    [
      "downward input at an end the pane already sits on follows",
      escaped,
      input("down", 0),
      { following: true, intent: "down" },
    ],
    [
      "downward input short of the end only arms the intent",
      escaped,
      input("down"),
      { following: false, intent: "down" },
    ],
    [
      "a tap keeps the direction of the gesture it lands in",
      { ...escaped, intent: "down" },
      input("other"),
      { intent: "down" },
    ],
    ["a tap starts an undirected gesture", escaped, input("other"), { intent: "other" }],
    ["quiet ends the gesture", { ...escaped, intent: "down" }, { type: "quiet" }, { intent: null }],
    // Explicit moves.
    ["detach escapes", following, { type: "detach" }, { following: false }],
    [
      "follow resumes and forgets the gesture",
      { ...escaped, intent: "up" },
      { type: "follow" },
      { following: true, intent: null },
    ],
    [
      "our own write moves the baseline for the next scroll",
      following,
      { type: "wrote", top: 1_400 },
      { lastTop: 1_400 },
    ],
    // Holds.
    [
      "a selection drag holds",
      following,
      { type: "hold", hold: "select", on: true },
      { selecting: true },
    ],
    [
      "suspends nest",
      { ...following, suspended: 1 },
      { type: "hold", hold: "suspend", on: true },
      { suspended: 2 },
    ],
    [
      "while suspended a move is not the reader's",
      { ...following, suspended: 1 },
      scroll(500, 600),
      { following: true, lastTop: 500 },
    ],
    [
      "while suspended input is ignored",
      { ...following, suspended: 1 },
      input("up"),
      { following: true, intent: null },
    ],
    [
      "an end command is tracked",
      following,
      { type: "endPending", pending: true },
      { endPending: true },
    ],
  ])("%s", (_name, state, event, expected) => {
    expect(nextFollow(state, event)).toMatchObject(expected);
  });

  it("measures the next scroll from our write whose own scroll event has not arrived", () => {
    // A pin moved the pane to 1,100; the reader drags up to 1,050 before its event.
    const pinned = nextFollow(following, { type: "wrote", top: 1_100 });
    expect(nextFollow(pinned, scroll(1_050, 50))).toMatchObject({ following: false });
  });

  it.each<[string, Partial<FollowState>, boolean]>([
    ["following with no hold", {}, true],
    ["escaped", { following: false }, false],
    ["selecting", { selecting: true }, false],
    ["suspended", { suspended: 1 }, false],
    ["held by a pin loop", { looping: true }, false],
  ])("the gate is open when %s: %s", (_name, patch, open) => {
    expect(gateOpen({ ...following, ...patch })).toBe(open);
  });
});
