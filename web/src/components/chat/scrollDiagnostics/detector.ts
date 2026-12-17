// Scroll anomalies, from a stream of transcript events. Pure: the recorder
// feeds it what it samples and hears, and persists what it reports.
//
// The rule it checks: away from the end nothing moves; at the end, output
// follows; the reader leaves or returns only by their own input, by sending,
// or by Jump to latest.

/** Reader input, by type only. */
export type DiagnosticInput =
  "wheel" | "touch" | "key" | "pointer" | "scrollbar" | "focus" | "find";

/** Input that scrolls the pane itself; a click or focus alone does not. */
const SCROLLING_INPUTS: ReadonlySet<DiagnosticInput> = new Set([
  "wheel",
  "touch",
  "key",
  "scrollbar",
  "find",
]);

/** What the app asked the follow controller to do. */
export type DiagnosticRequest =
  "send" | "jumpToLatest" | "detach" | "suspend" | "release" | "pinNow";

/** A pin hold that closes the follow gate. */
export type DiagnosticHold = "select" | "suspend" | "loop";

/** A row's edges; with `inner`, the content at the top of the view inside a row taller than it. */
export interface RowEdges {
  key: string;
  offset: number;
  bottom: number;
  inner?: boolean;
}

/** One sampled frame. Offsets are in viewport pixels from the pane's top. */
export interface DiagnosticFrame {
  type: "frame";
  t: number;
  top: number;
  height: number;
  client: number;
  /** The pane's width and the device pixel ratio: a change reflows the rows (window, sidebar, zoom). */
  width: number;
  dpr: number;
  following: boolean;
  hold: DiagnosticHold | null;
  endPending: boolean;
  /** What the reader sees first: the row at the top of the view and the next whose top is in view, or inside a tall row its content at the top. */
  anchors: RowEdges[];
  /** The previous frame's anchors that are still mounted, measured in this frame. */
  tracked: RowEdges[];
  /** The mounted rows' extent, and the index of the first. */
  rows: { top: number; bottom: number; first: number | null } | null;
  /** Where rows belong: below the header, to the end of the row block. */
  list: { top: number; bottom: number } | null;
  /** The virtualizer: total size, rendered range, count and iOS hold offset. */
  total?: number;
  range?: [number, number];
  count?: number;
  holdOffset?: number;
  touching: boolean;
  /** A pointer pressed in the pane: a selection drag, the scrollbar, a middle-click autoscroll. */
  pointerHeld: boolean;
  /** Every row is mounted (native find was opened in this conversation). */
  unvirtualized: boolean;
  /** Native find has focus, and its matches move the pane. */
  find: boolean;
  moreHistory: boolean;
  loadingHistory: boolean;
}

export type DiagnosticEvent =
  | DiagnosticFrame
  | { type: "input"; t: number; input: DiagnosticInput }
  | { type: "app"; t: number; request: DiagnosticRequest }
  /** The controller started or stopped following; `cause` is the controller event that did it. */
  | { type: "follow"; t: number; following: boolean; cause: string; distance: number }
  | { type: "hold"; t: number; hold: DiagnosticHold; on: boolean }
  /** A pin, and what the controller handled just before it (a resize, a scroll). */
  | { type: "pin"; t: number; via: "end-command" | "write"; after: string | null }
  | { type: "resize"; t: number }
  /** A history page landed above; `count` rows after it, the pane at `top`. */
  | { type: "prepend"; t: number; count: number; top: number }
  /**
   * A row changed size. `adjusted`: the transcript's predicate asked the
   * virtualizer to keep the view, by `rule`; `start`: the row's start relative
   * to the scroll offset. Whether a write followed is a `write` event.
   */
  | {
      type: "adjust";
      t: number;
      key: string;
      delta: number;
      adjusted: boolean;
      rule: string;
      start: number;
    }
  /** The virtualizer wrote scrollTop: an end pin, a size correction (`adjustments`), a scroll to a row. */
  | { type: "write"; t: number; from: number; to: number; adjustments: number; smooth: boolean }
  /** A new conversation in the pane: earlier frames say nothing about this one. */
  | { type: "reset"; t: number; reason: string };

export type AnomalyKind =
  | "escaped-shift"
  | "scroll-jump"
  | "lost-follow"
  | "follow-flicker"
  | "escape-without-input"
  | "relock-away-from-end"
  | "blank-band"
  | "false-top"
  | "manual";

export const ANOMALY_KINDS: readonly AnomalyKind[] = [
  "escaped-shift",
  "scroll-jump",
  "lost-follow",
  "follow-flicker",
  "escape-without-input",
  "relock-away-from-end",
  "blank-band",
  "false-top",
  "manual",
];

export interface Anomaly {
  kind: AnomalyKind;
  t: number;
  details: Record<string, number | string | boolean | null>;
  /** Anomalies of this kind dropped by the debounce since the last one reported. */
  repeats: number;
}

export const DIAGNOSTIC_THRESHOLDS = {
  /** An anchor move larger than this, with nothing to explain it, is a jump. */
  shiftPx: 2,
  /** Input this recent explains a move (a scroll in a fling keeps it fresh). */
  inputQuietMs: 250,
  /** An app move (restore, navigation, Jump to top, a reflow) lasts until the pane is this quiet. */
  appSettleMs: 1000,
  /** And at most this long. */
  appMoveMaxMs: 30_000,
  /** A held shift waits this long at most for the frame that confirms it. */
  confirmMs: 1000,
  /** Following, the pane rests further than this from the end. */
  lostFollowPx: 2,
  /** Frames without a size change before a rest short of the end counts. */
  settleFrames: 2,
  /** Consecutive settled frames short of the end. */
  lostFollowFrames: 3,
  /** Uncovered list wider than this is a blank band (two row gaps). */
  blankPx: 32,
  /** Consecutive frames: one frame of blank is a render catching up. */
  blankFrames: 2,
  falseTopFrames: 2,
  /** One record per kind per this long; repeats are counted into the next. */
  debounceMs: 10_000,
} as const;

export type DiagnosticThresholds = typeof DIAGNOSTIC_THRESHOLDS;

export interface DetectorState {
  lastInputAt: number;
  /** The last input that scrolls the pane (not a click or focus). */
  lastScrollInputAt: number;
  /** The reader moved the pane themselves since the conversation opened. */
  readerScrolled: boolean;
  appMove: { since: number; lastActivity: number } | null;
  prev: DiagnosticFrame | null;
  /** The reader's rows when the view was last explained (input, an app move, following). */
  baseline: RowEdges[] | null;
  /** The reader's points the frame before the previous one: a shift back to them is a correction. */
  earlier: RowEdges[] | null;
  /** A shift seen in one frame, reported unless the next frame shows the view back. */
  pendingShift: { t: number; details: Anomaly["details"]; before: RowEdges[] } | null;
  /** Shifts in a row that came straight back: a view flipping between two places. */
  flips: number;
  framesSinceSizeChange: number;
  lostFrames: number;
  /** A run of frames short of the end while following with the gate open, and how it started. */
  shortRun: { frames: number; fromEnd: boolean; sizeStable: boolean; distance: number } | null;
  /** Rests short of the end under the loop hold: by design, counted into the next record. */
  loopRests: number;
  blankFrames: number;
  falseTopFrames: number;
  lastReportAt: Partial<Record<AnomalyKind, number>>;
  suppressed: Partial<Record<AnomalyKind, number>>;
}

export const INITIAL_DETECTOR_STATE: DetectorState = {
  lastInputAt: Number.NEGATIVE_INFINITY,
  lastScrollInputAt: Number.NEGATIVE_INFINITY,
  readerScrolled: false,
  appMove: null,
  prev: null,
  baseline: null,
  earlier: null,
  pendingShift: null,
  flips: 0,
  framesSinceSizeChange: 0,
  lostFrames: 0,
  shortRun: null,
  loopRests: 0,
  blankFrames: 0,
  falseTopFrames: 0,
  lastReportAt: {},
  suppressed: {},
};

const round = (value: number) => Math.round(value * 10) / 10;

/** The reader drives the pane now: a finger or pointer down, a selection drag, find, or recent input. */
function readerActive(
  state: DetectorState,
  t: number,
  frame: DiagnosticFrame | null,
  thresholds: DiagnosticThresholds,
): boolean {
  if (frame && (frame.touching || frame.pointerHeld || frame.find || frame.hold === "select"))
    return true;
  return t - state.lastInputAt <= thresholds.inputQuietMs;
}

/**
 * Until when a frame that looks settled can still change a verdict: input
 * explains moves until then, lost-follow waits for it, and a held shift waits
 * for its confirming frame. The recorder keeps sampling until this has passed.
 */
export function detectorDeadline(
  state: DetectorState,
  thresholds: DiagnosticThresholds = DIAGNOSTIC_THRESHOLDS,
): number {
  const input = state.lastInputAt + thresholds.inputQuietMs;
  return state.pendingShift ? Math.max(input, state.pendingShift.t + thresholds.confirmMs) : input;
}

function appMoving(state: DetectorState, t: number, thresholds: DiagnosticThresholds): boolean {
  const move = state.appMove;
  if (!move) return false;
  return (
    t - move.lastActivity <= thresholds.appSettleMs && t - move.since <= thresholds.appMoveMaxMs
  );
}

/**
 * How far a row moved in view, or null. A row that changed size with one edge
 * held (a renamed row held by its bottom, growth above the reading point
 * inside a tall row, streaming below it) did not move the reader: both edges
 * must move the same way, and the smaller move is the reader's.
 */
function rowShift(
  before: RowEdges,
  after: RowEdges,
  thresholds: DiagnosticThresholds,
): number | null {
  const top = after.offset - before.offset;
  const bottom = after.bottom - before.bottom;
  if (Math.abs(top) <= thresholds.shiftPx || Math.abs(bottom) <= thresholds.shiftPx) return null;
  if (Math.sign(top) !== Math.sign(bottom)) return null;
  return Math.abs(top) <= Math.abs(bottom) ? top : bottom;
}

/**
 * The reader's view moved: every point of `after` found in `before` moved the
 * same way. Inside a tall row only the content at the top of the view counts,
 * since the row's edges are off screen. Null when nothing matched or a point stayed.
 */
function viewShift(
  before: readonly RowEdges[],
  after: readonly RowEdges[],
  thresholds: DiagnosticThresholds,
): { key: string; shift: number; inner: boolean } | null {
  const inner = after.some((point) => point.inner);
  const moves = after.flatMap((point) => {
    if (inner && !point.inner) return [];
    const was = before.find((each) => each.key === point.key);
    return was ? [{ key: point.key, shift: rowShift(was, point, thresholds) }] : [];
  });
  if (moves.length === 0 || moves.some((move) => move.shift === null)) return null;
  const least = moves.reduce((a, b) => (Math.abs(b.shift!) < Math.abs(a.shift!) ? b : a));
  return { key: least.key, shift: least.shift!, inner };
}

/**
 * Whether the reader's points in `before` are back where they were, in
 * `frame` (inside a tall row, only its content counts). With `some`, the
 * points `frame` still has at their old size are enough, within `some` pixels.
 */
function viewCameBack(
  before: readonly RowEdges[],
  frame: DiagnosticFrame,
  thresholds: DiagnosticThresholds,
  some?: number,
): boolean {
  const inner = before.some((point) => point.inner);
  const points = before.filter((point) => !inner || point.inner);
  let matched = 0;
  const back = points.every((was) => {
    const now =
      frame.tracked.find((point) => point.key === was.key) ??
      frame.anchors.find((point) => point.key === was.key);
    if (now === undefined) return some !== undefined;
    // A row that changed size since is not where to look for the reader's place.
    if (some !== undefined && Math.abs(now.bottom - now.offset - (was.bottom - was.offset)) > 0.5)
      return true;
    matched += 1;
    return Math.abs(now.offset - was.offset) <= (some ?? thresholds.shiftPx);
  });
  return back && matched > 0;
}

/** A correction restores the position to the pixel; a drift moves by about that much per frame. */
const RETURN_PX = 0.5;

const rowsOnly = (points: readonly RowEdges[]) => points.filter((point) => !point.inner);

/** Report `anomaly` unless one of its kind was reported within the debounce. */
function report(
  state: DetectorState,
  out: Anomaly[],
  kind: AnomalyKind,
  t: number,
  details: Anomaly["details"],
  thresholds: DiagnosticThresholds,
): DetectorState {
  const last = state.lastReportAt[kind];
  if (last !== undefined && t - last < thresholds.debounceMs) {
    return {
      ...state,
      suppressed: { ...state.suppressed, [kind]: (state.suppressed[kind] ?? 0) + 1 },
    };
  }
  const counted: Anomaly["details"] =
    state.loopRests > 0 ? { ...details, loopHeldRests: state.loopRests } : details;
  out.push({ kind, t, details: counted, repeats: state.suppressed[kind] ?? 0 });
  return {
    ...state,
    loopRests: 0,
    lastReportAt: { ...state.lastReportAt, [kind]: t },
    suppressed: { ...state.suppressed, [kind]: 0 },
  };
}

function onFrame(
  state: DetectorState,
  frame: DiagnosticFrame,
  out: Anomaly[],
  thresholds: DiagnosticThresholds,
): DetectorState {
  const t = frame.t;
  const prev = state.prev;
  let next: DetectorState = { ...state, prev: frame, earlier: prev?.anchors ?? null };
  if (frame.client <= 0)
    return { ...next, prev: null, baseline: null, pendingShift: null, shortRun: null };
  const sizeChanged =
    prev !== null &&
    (Math.abs(frame.height - prev.height) > 0.5 || Math.abs(frame.client - prev.client) > 0.5);
  const reflowed =
    prev !== null && (Math.abs(frame.width - prev.width) > 0.5 || frame.dpr !== prev.dpr);
  next.framesSinceSizeChange = sizeChanged ? 0 : state.framesSinceSizeChange + 1;
  const moved = prev !== null && Math.abs(frame.top - prev.top) > 0.5;
  const active = readerActive(state, t, frame, thresholds);
  const scrolling =
    frame.touching ||
    frame.pointerHeld ||
    frame.find ||
    t - state.lastScrollInputAt <= thresholds.inputQuietMs;
  if (moved && scrolling) next.readerScrolled = true;
  // A fling: the pane keeps moving after the last input, and so stays the reader's.
  if (active && moved && !frame.following) {
    next.lastInputAt = Math.max(next.lastInputAt, t);
    if (scrolling) next.lastScrollInputAt = Math.max(next.lastScrollInputAt, t);
  }
  // An app move that settled before this frame is over: a move now is not part of it.
  if (next.appMove && !appMoving(next, t, thresholds)) next.appMove = null;
  // A new width or zoom reflows every row: the app's move, not a jump.
  if (reflowed) next.appMove = { since: next.appMove?.since ?? t, lastActivity: t };
  if (next.appMove && (moved || sizeChanged)) {
    next.appMove = { ...next.appMove, lastActivity: t };
  }
  if (frame.hold === "suspend") {
    next.appMove = { since: next.appMove?.since ?? t, lastActivity: t };
  }
  const appMove = appMoving(next, t, thresholds);

  // 1a. A shift held from the previous frame: reported unless the view came back
  // (a size change sampled before the virtualizer corrected it).
  const explained = active || appMove || frame.following || (prev?.following ?? true);
  const pending = state.pendingShift;
  const back = pending !== null && viewCameBack(pending.before, frame, thresholds);
  if (pending) {
    next.pendingShift = null;
    if (!back) next = report(next, out, "escaped-shift", pending.t, pending.details, thresholds);
  }
  // Or back to where the reader was two samples ago: a change sampled between
  // rows before its correction, and now the correction.
  const viewMoved =
    prev !== null && !back && !explained
      ? viewShift(prev.anchors, frame.tracked, thresholds)
      : null;
  const returned =
    viewMoved !== null &&
    state.earlier !== null &&
    viewCameBack(state.earlier, frame, thresholds, RETURN_PX);
  // Back once is a correction sampled early; back and forth is a view seen flipping.
  if (back || returned) {
    next.flips = state.flips + 1;
    if (next.flips >= 2 && prev)
      next = report(
        next,
        out,
        "escaped-shift",
        t,
        { ...pending?.details, flips: next.flips, dTop: round(frame.top - prev.top) },
        thresholds,
      );
  }

  // 1b. Escaped, and something other than the reader or the app moved the view.
  if (prev && !explained && !back && !returned) {
    const dTop = frame.top - prev.top;
    const details = {
      dTop: round(dTop),
      dHeight: round(frame.height - prev.height),
      top: round(frame.top),
      holdOffset: frame.holdOffset ?? null,
    };
    const shift = viewMoved;
    // A slow drift, under the threshold each frame, since the view was last
    // explained or still: the same rows, all moved the same way.
    const rows = rowsOnly(frame.anchors);
    const sameRows =
      state.baseline !== null &&
      state.baseline.length === rows.length &&
      state.baseline.every((point, index) => point.key === rows[index]!.key);
    const drift = shift === null && sameRows ? viewShift(state.baseline!, rows, thresholds) : null;
    const found = shift ?? drift;
    if (found) {
      next.pendingShift = {
        t,
        details: {
          key: found.key,
          shift: round(found.shift),
          inner: found.inner,
          drift: drift !== null,
          ...details,
        },
        before: shift ? prev.anchors : state.baseline!,
      };
      next.baseline = rows;
    } else if (frame.tracked.length === 0 && Math.abs(dTop) >= frame.client / 4) {
      next = report(next, out, "scroll-jump", t, details, thresholds);
    }
    const still = frame.tracked.every((point) => {
      const was = prev.anchors.find((each) => each.key === point.key);
      return was !== undefined && Math.abs(point.offset - was.offset) <= 0.5;
    });
    if (!found && (still || !sameRows)) next.baseline = rows;
  } else {
    next.baseline = rowsOnly(frame.anchors);
  }
  if (!back && !returned && !next.pendingShift) next.flips = 0;

  // 2. Following, but resting short of the end once the content has settled.
  const distance = Math.max(0, frame.height - frame.client - frame.top);
  const short =
    frame.following &&
    frame.hold !== "select" &&
    frame.hold !== "suspend" &&
    !frame.endPending &&
    !active &&
    distance > thresholds.lostFollowPx;
  const lost = short && next.framesSinceSizeChange >= thresholds.settleFrames;
  next.lostFrames = lost ? state.lostFrames + 1 : 0;
  if (next.lostFrames === thresholds.lostFollowFrames) {
    // A rest under the loop hold is the controller's designed safety valve.
    if (frame.hold === "loop") next.loopRests += 1;
    else
      next = report(
        next,
        out,
        "lost-follow",
        t,
        { distance: round(distance), hold: frame.hold, top: round(frame.top) },
        thresholds,
      );
  }

  // 2b. Following with the gate open, frames painted short of the end and then
  // back at it: a pin that landed a frame late, or jitter at the end.
  const prevDistance = prev ? Math.max(0, prev.height - prev.client - prev.top) : 0;
  const run = state.shortRun;
  if (short && frame.hold === null) {
    next.shortRun = {
      frames: (run?.frames ?? 0) + 1,
      fromEnd: run
        ? run.fromEnd
        : prev !== null && prev.following && prevDistance <= thresholds.lostFollowPx,
      sizeStable: (run?.sizeStable ?? true) && !sizeChanged,
      distance: Math.max(run?.distance ?? 0, distance),
    };
  } else {
    next.shortRun = null;
    const backAtEnd = frame.following && distance <= thresholds.lostFollowPx;
    // A single short frame right after growth can be a sample taken before the pin's own layout.
    if (run && backAtEnd && run.fromEnd && (run.frames >= 2 || run.sizeStable))
      next = report(
        next,
        out,
        "follow-flicker",
        t,
        { frames: run.frames, distance: round(run.distance), sizeStable: run.sizeStable },
        thresholds,
      );
  }

  // 4a. Rows that do not cover the part of the list in view.
  let blank = 0;
  if (frame.list) {
    const from = Math.max(0, frame.list.top);
    const to = Math.min(frame.client, frame.list.bottom);
    if (to - from > thresholds.blankPx) {
      blank = frame.rows ? Math.max(0, frame.rows.top - from, to - frame.rows.bottom) : to - from;
    }
  }
  next.blankFrames = blank > thresholds.blankPx ? state.blankFrames + 1 : 0;
  if (next.blankFrames === thresholds.blankFrames) {
    next = report(
      next,
      out,
      "blank-band",
      t,
      {
        blank: round(blank),
        rowsTop: frame.rows ? round(frame.rows.top) : null,
        rowsBottom: frame.rows ? round(frame.rows.bottom) : null,
        listTop: frame.list ? round(frame.list.top) : null,
        listBottom: frame.list ? round(frame.list.bottom) : null,
        rangeStart: frame.range?.[0] ?? null,
        rangeEnd: frame.range?.[1] ?? null,
        count: frame.count ?? null,
      },
      thresholds,
    );
  }

  // 4b. The first row's top in view while older history exists, after the reader scrolled.
  const falseTop =
    frame.moreHistory &&
    next.readerScrolled &&
    frame.rows !== null &&
    frame.rows.first === 0 &&
    frame.rows.top > 0 &&
    frame.rows.top < frame.client;
  next.falseTopFrames = falseTop ? state.falseTopFrames + 1 : 0;
  if (next.falseTopFrames === thresholds.falseTopFrames) {
    next = report(
      next,
      out,
      "false-top",
      t,
      { rowsTop: round(frame.rows!.top), top: round(frame.top), loading: frame.loadingHistory },
      thresholds,
    );
  }
  return next;
}

/** Feed one event; returns the next state and any anomalies it reveals. */
export function stepDetector(
  state: DetectorState,
  event: DiagnosticEvent,
  thresholds: DiagnosticThresholds = DIAGNOSTIC_THRESHOLDS,
): { state: DetectorState; anomalies: Anomaly[] } {
  const anomalies: Anomaly[] = [];
  switch (event.type) {
    case "frame":
      return { state: onFrame(state, event, anomalies, thresholds), anomalies };
    case "input":
      return {
        state: {
          ...state,
          lastInputAt: event.t,
          lastScrollInputAt: SCROLLING_INPUTS.has(event.input) ? event.t : state.lastScrollInputAt,
          appMove: null,
        },
        anomalies,
      };
    case "app":
      // The app moves the reader (restore, navigation, Jump to top) or holds the pane (a drawer).
      if (event.request === "detach" || event.request === "suspend")
        return {
          state: { ...state, appMove: { since: event.t, lastActivity: event.t } },
          anomalies,
        };
      if (event.request === "release" && state.appMove)
        return {
          state: { ...state, appMove: { ...state.appMove, lastActivity: event.t } },
          anomalies,
        };
      return { state, anomalies };
    case "follow": {
      const active = readerActive(state, event.t, state.prev, thresholds);
      let next = state;
      if (!event.following && event.cause !== "detach" && !active) {
        next = report(
          next,
          anomalies,
          "escape-without-input",
          event.t,
          { cause: event.cause, distance: round(event.distance) },
          thresholds,
        );
      } else if (
        event.following &&
        event.cause !== "follow" &&
        (event.distance > thresholds.lostFollowPx || !active)
      ) {
        next = report(
          next,
          anomalies,
          "relock-away-from-end",
          event.t,
          { cause: event.cause, distance: round(event.distance) },
          thresholds,
        );
      }
      return { state: next, anomalies };
    }
    case "prepend":
      // The page is anchored by the virtualizer; its own size change is not a rest.
      return { state: { ...state, framesSinceSizeChange: 0 }, anomalies };
    case "resize":
      return { state: { ...state, framesSinceSizeChange: 0 }, anomalies };
    case "reset":
      // The once-per-kind limit too: the old conversation's records are already written.
      return { state: INITIAL_DETECTOR_STATE, anomalies };
    default:
      return { state, anomalies };
  }
}
