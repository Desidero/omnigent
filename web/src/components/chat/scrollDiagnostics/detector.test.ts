import { describe, expect, it } from "vitest";
import {
  type AnomalyKind,
  DIAGNOSTIC_THRESHOLDS,
  type DiagnosticEvent,
  type DiagnosticFrame,
  type DiagnosticInput,
  INITIAL_DETECTOR_STATE,
  detectorDeadline,
  stepDetector,
} from "./detector";

const VIEW = 600;

/** Row "a" (or `key`) at `offset` in the view, `height` tall. */
const row = (offset: number, height = 200, key = "assistant:a") => ({
  key,
  offset,
  bottom: offset + height,
});

/** An escaped reader mid-transcript: row "a" at the top of the view, rows covering it. */
function frame(t: number, overrides: Partial<DiagnosticFrame> = {}): DiagnosticFrame {
  return {
    type: "frame",
    t,
    top: 2000,
    height: 5000,
    client: VIEW,
    width: 400,
    dpr: 1,
    following: false,
    hold: null,
    endPending: false,
    anchors: [row(-40)],
    tracked: [row(-40)],
    rows: { top: -300, bottom: 900, first: 10 },
    list: { top: -1900, bottom: 3000 },
    touching: false,
    pointerHeld: false,
    unvirtualized: false,
    find: false,
    moreHistory: false,
    loadingHistory: false,
    ...overrides,
  };
}

/** Following at the end: distance 0. */
function atEnd(t: number, overrides: Partial<DiagnosticFrame> = {}): DiagnosticFrame {
  return frame(t, { following: true, top: 5000 - VIEW, ...overrides });
}

/** The anomalies `events` reveal, with one more frame like the last, which confirms a held shift. */
function run(events: DiagnosticEvent[]): AnomalyKind[] {
  let state = INITIAL_DETECTOR_STATE;
  const kinds: AnomalyKind[] = [];
  const last = events.at(-1);
  const confirm: DiagnosticEvent[] =
    last?.type === "frame" ? [{ ...last, t: last.t + 16, tracked: last.anchors }] : [];
  for (const event of [...events, ...confirm]) {
    const step = stepDetector(state, event);
    state = step.state;
    kinds.push(...step.anomalies.map((anomaly) => anomaly.kind));
  }
  return kinds;
}

/** `count` frames 16ms apart from `start`, each from `make`. */
function frames(
  start: number,
  count: number,
  make: (t: number) => DiagnosticFrame,
): DiagnosticFrame[] {
  return Array.from({ length: count }, (_, index) => make(start + index * 16));
}

/** The content at the top of the view inside a tall row "a". */
const inner = (offset: number, bottom: number) => ({
  key: "assistant:a#inner",
  offset,
  bottom,
  inner: true,
});

const shifted = (t: number) => frame(t, { tracked: [row(-30)], anchors: [row(-30)] });

describe("stepDetector", () => {
  it.each<[string, DiagnosticEvent[], AnomalyKind[]]>([
    ["a still frame", [frame(0), frame(16)], []],
    ["the anchor shifts while escaped, with no input", [frame(0), shifted(16)], ["escaped-shift"]],
    ["a shift within the 2px threshold", [frame(0), frame(16, { tracked: [row(-38.5)] })], []],
    [
      "a row held by its bottom edge grows at its top (a renamed row, the in-row anchor)",
      [frame(0), frame(16, { tracked: [row(-340, 500)], anchors: [row(-340, 500)] })],
      [],
    ],
    [
      "a row grows below the reading point (streaming)",
      [frame(0), frame(16, { tracked: [row(-40, 600)], anchors: [row(-40, 600)] })],
      [],
    ],
    [
      "both edges move: something above grew uncorrected",
      [frame(0), frame(16, { tracked: [row(-20, 220)], anchors: [row(-20, 220)] })],
      ["escaped-shift"],
    ],
    [
      "a page lands between the top row and the next (the top row stays)",
      [
        frame(0, { anchors: [row(-60, 300), row(256, 200, "user:b")] }),
        frame(16, {
          anchors: [row(-60, 300), row(256, 180, "user:older")],
          tracked: [row(-60, 300), row(452, 200, "user:b")],
        }),
      ],
      [],
    ],
    [
      "both rows in view move together",
      [
        frame(0, { anchors: [row(-60, 300), row(256, 200, "user:b")] }),
        frame(16, { tracked: [row(-50, 300), row(266, 200, "user:b")] }),
      ],
      ["escaped-shift"],
    ],
    [
      "a wheel scroll moves the anchor",
      [frame(0), { type: "input", t: 10, input: "wheel" }, shifted(16)],
      [],
    ],
    [
      "a fling keeps moving after the finger lifts",
      [
        frame(0),
        { type: "input", t: 10, input: "touch" },
        frame(200, { top: 1900, tracked: [row(60)] }),
        frame(400, { top: 1800, tracked: [row(160)] }),
        frame(600, { top: 1700, tracked: [row(260)] }),
      ],
      [],
    ],
    ["a finger resting on the pane", [frame(0), { ...shifted(16), touching: true }], []],
    [
      "a selection drag autoscrolls (the select hold)",
      [frame(0), { ...shifted(16), hold: "select" }],
      [],
    ],
    ["a new pane width reflows the rows", [frame(0), { ...shifted(16), width: 320 }], []],
    ["a zoom change (pixel ratio)", [frame(0), { ...shifted(16), dpr: 1.25 }], []],
    [
      "a slow drift, under the threshold each frame",
      [
        frame(0),
        frame(16, { tracked: [row(-39)], anchors: [row(-39)] }),
        frame(32, { tracked: [row(-38)], anchors: [row(-38)] }),
        frame(48, { tracked: [row(-37)], anchors: [row(-37)] }),
      ],
      ["escaped-shift"],
    ],
    [
      "inside a tall row, the content read moves and the row's top stays",
      [
        frame(0, { anchors: [row(-400, 2000), inner(-300, 1600)] }),
        frame(16, {
          anchors: [row(-400, 2060), inner(-240, 1660)],
          tracked: [row(-400, 2060), inner(-240, 1660)],
        }),
      ],
      ["escaped-shift"],
    ],
    [
      "inside a tall row, streaming below the reading point",
      [
        frame(0, { anchors: [row(-400, 2000), inner(-300, 1600)] }),
        frame(16, {
          anchors: [row(-400, 2060), inner(-300, 1660)],
          tracked: [row(-400, 2060), inner(-300, 1660)],
        }),
      ],
      [],
    ],
    ["the scrollbar held", [frame(0), { ...shifted(16), pointerHeld: true }], []],
    ["native find moves the pane", [frame(0), { ...shifted(16), find: true }], []],
    [
      "find next from the page (Cmd+G)",
      [frame(0), { type: "input", t: 10, input: "find" }, shifted(16)],
      [],
    ],
    [
      "unvirtualized after find closed, the page focused again",
      [frame(0, { unvirtualized: true }), { ...shifted(16), unvirtualized: true }],
      ["escaped-shift"],
    ],
    [
      "a restore or navigation (detach) moves the reader",
      [frame(0), { type: "app", t: 5, request: "detach" }, shifted(16), frame(500, { top: 0 })],
      [],
    ],
    [
      "a jump long after the app's move settled",
      [
        frame(0),
        { type: "app", t: 5, request: "detach" },
        frame(16),
        frame(16 + DIAGNOSTIC_THRESHOLDS.appSettleMs + 100),
        shifted(16 + DIAGNOSTIC_THRESHOLDS.appSettleMs + 116),
      ],
      ["escaped-shift"],
    ],
    [
      "a jump on the first frame sampled after an app move went quiet",
      [
        frame(0),
        { type: "app", t: 5, request: "detach" },
        frame(16, { top: 0 }),
        frame(32, { top: 0 }),
        // Sampling stopped; seconds later something moves the pane 10px.
        frame(5032, { top: 10, tracked: [row(-30)], anchors: [row(-30)] }),
      ],
      ["escaped-shift"],
    ],
    [
      "a prepend the virtualizer anchors (scrollTop grows, the row stays)",
      [
        frame(0),
        { type: "prepend", t: 8, count: 400, top: 2000 },
        frame(16, { top: 9000, height: 12000 }),
      ],
      [],
    ],
    [
      "scrollTop jumps and the anchor row is gone",
      [frame(0), frame(16, { top: 400, tracked: [], anchors: [row(0, 200, "user:z")] })],
      ["scroll-jump"],
    ],
    [
      "send while escaped: following again, then the pin",
      [
        frame(0),
        { type: "app", t: 5, request: "send" },
        { type: "follow", t: 5, following: true, cause: "follow", distance: 2400 },
        atEnd(16, { tracked: [], anchors: [row(300, 200, "user:new")] }),
      ],
      [],
    ],
    [
      "Jump to latest",
      [
        frame(0),
        { type: "app", t: 5, request: "jumpToLatest" },
        { type: "follow", t: 5, following: true, cause: "follow", distance: 2400 },
        ...frames(16, 6, (t) => atEnd(t)),
      ],
      [],
    ],
  ])("%s", (_name, events, expected) => {
    expect(run(events)).toEqual(expected);
  });

  it("reports a follower resting short of the end once the content settled", () => {
    const short = (t: number) => atEnd(t, { top: 5000 - VIEW - 40 });
    expect(run(frames(0, 6, short))).toEqual(["lost-follow"]);
  });

  it("takes a return to where the reader was for the correction of a change between rows", () => {
    // A row above shrinks between the reader's rows: the next sample is the correction.
    const rows = (t: number, offset: number) =>
      frame(t, {
        anchors: [row(offset - 156, 140, "user:a"), row(offset, 140, "user:b")],
        tracked: [row(offset - 156, 140, "user:a"), row(offset, 140, "user:b")],
      });
    const between = frame(16, {
      anchors: [row(-16, 140, "user:b"), row(140, 140, "user:c")],
      tracked: [row(-132, 100, "user:a"), row(-16, 140, "user:b")],
    });
    const corrected = frame(32, {
      anchors: [row(-92, 100, "user:a"), row(24, 140, "user:b")],
      tracked: [row(24, 140, "user:b"), row(180, 140, "user:c")],
    });
    expect(run([rows(0, 24), between, corrected])).toEqual([]);
  });

  it("counts rests under the loop hold into the next record instead of reporting them", () => {
    let state = INITIAL_DETECTOR_STATE;
    const reports: { kind: AnomalyKind; details: Record<string, unknown> }[] = [];
    const feed = (event: DiagnosticEvent) => {
      const step = stepDetector(state, event);
      state = step.state;
      reports.push(...step.anomalies.map(({ kind, details }) => ({ kind, details })));
    };
    for (const each of frames(0, 6, (t) => atEnd(t, { top: 4360, hold: "loop" }))) feed(each);
    expect(reports).toEqual([]);
    feed({ type: "follow", t: 400, following: false, cause: "scroll", distance: 40 });
    expect(reports).toEqual([
      {
        kind: "escape-without-input",
        details: { cause: "scroll", distance: 40, loopHeldRests: 1 },
      },
    ]);
  });

  it.each<[string, DiagnosticEvent[], AnomalyKind[]]>([
    [
      "the view leaves the end for a frame with nothing growing",
      [atEnd(0), atEnd(16, { top: 4360 }), atEnd(32)],
      ["follow-flicker"],
    ],
    [
      "growth pinned in the next frame (one frame short)",
      [atEnd(0), atEnd(16, { height: 5040 }), atEnd(32, { height: 5040, top: 4440 })],
      [],
    ],
    [
      "growth left short for two frames, then pinned",
      [
        atEnd(0),
        atEnd(16, { height: 5040 }),
        atEnd(32, { height: 5080 }),
        atEnd(48, { height: 5080, top: 4480 }),
      ],
      ["follow-flicker"],
    ],
    [
      "the reader's wheel at the end",
      [atEnd(0), { type: "input", t: 10, input: "wheel" }, atEnd(16, { top: 4360 }), atEnd(32)],
      [],
    ],
  ])("follow flicker: %s", (_name, events, expected) => {
    expect(run(events)).toEqual(expected);
  });

  it("waits for growth to settle and for an end command in flight", () => {
    const growing = frames(0, 10, (t) => atEnd(t, { top: 4400, height: 5000 + t }));
    expect(run(growing)).toEqual([]);
    const pending = frames(0, 10, (t) => atEnd(t, { top: 4000, endPending: true }));
    expect(run(pending)).toEqual([]);
    const selecting = frames(0, 10, (t) => atEnd(t, { top: 4000, hold: "select" }));
    expect(run(selecting)).toEqual([]);
  });

  it.each<[string, DiagnosticEvent[], AnomalyKind[]]>([
    [
      "an escape with no input",
      [atEnd(0), { type: "follow", t: 400, following: false, cause: "scroll", distance: 120 }],
      ["escape-without-input"],
    ],
    [
      "an escape by the reader's wheel",
      [
        atEnd(0),
        { type: "input", t: 390, input: "wheel" },
        { type: "follow", t: 400, following: false, cause: "input", distance: 0 },
      ],
      [],
    ],
    [
      "an escape by focus moving into the transcript",
      [
        atEnd(0),
        { type: "input", t: 390, input: "focus" },
        { type: "follow", t: 400, following: false, cause: "scroll", distance: 300 },
      ],
      [],
    ],
    [
      "detach (restore, navigation)",
      [atEnd(0), { type: "follow", t: 400, following: false, cause: "detach", distance: 0 }],
      [],
    ],
    [
      "a re-lock away from the end",
      [
        frame(0),
        { type: "input", t: 390, input: "wheel" },
        { type: "follow", t: 400, following: true, cause: "scroll", distance: 80 },
      ],
      ["relock-away-from-end"],
    ],
    [
      "a re-lock with no input",
      [frame(0), { type: "follow", t: 400, following: true, cause: "scroll", distance: 0 }],
      ["relock-away-from-end"],
    ],
    [
      "the reader scrolls back to the end",
      [
        frame(0),
        { type: "input", t: 390, input: "wheel" },
        { type: "follow", t: 400, following: true, cause: "scroll", distance: 0 },
      ],
      [],
    ],
    [
      "Jump to latest re-locks from anywhere",
      [frame(0), { type: "follow", t: 400, following: true, cause: "follow", distance: 3000 }],
      [],
    ],
  ])("follow transitions: %s", (_name, events, expected) => {
    expect(run(events)).toEqual(expected);
  });

  it("reports a blank band that lasts more than a frame", () => {
    const blank = (t: number) => frame(t, { rows: { top: 250, bottom: 900, first: 12 } });
    expect(run([frame(0), blank(16), frame(32)])).toEqual([]);
    expect(run([frame(0), blank(16), blank(32)])).toEqual(["blank-band"]);
    // No rows mounted where the list is in view.
    expect(run([frame(0, { rows: null }), frame(16, { rows: null })])).toEqual(["blank-band"]);
    // Rows ending above the list's end, in view.
    const short = (t: number) => frame(t, { rows: { top: -300, bottom: 300, first: 10 } });
    expect(run([short(0), short(16)])).toEqual(["blank-band"]);
  });

  it("reports the first row in view while older history exists, after the reader scrolled", () => {
    const top = (t: number) =>
      frame(t, {
        top: 0,
        moreHistory: true,
        rows: { top: 80, bottom: 900, first: 0 },
        list: { top: 80, bottom: 3000 },
      });
    expect(run([top(0), top(16), top(32)])).toEqual([]);
    const scrolledUp = (input: DiagnosticInput, last = top) => [
      frame(0),
      { type: "input", t: 10, input } as const,
      last(100),
      last(116),
      last(132),
    ];
    expect(run(scrolledUp("wheel"))).toEqual(["false-top"]);
    // A click or focus, and the pane moved by something else: the reader did not scroll.
    expect(run(scrolledUp("pointer"))).toEqual([]);
    expect(run(scrolledUp("focus"))).toEqual([]);
    // Input, but the pane never moved.
    expect(run([{ type: "input", t: 0, input: "wheel" }, top(300), top(316)])).toEqual([]);
    const noHistory = (t: number) => ({ ...top(t), moreHistory: false });
    expect(run(scrolledUp("wheel", noHistory))).toEqual([]);
  });

  it("debounces repeats of a kind and counts them into the next report", () => {
    let state = INITIAL_DETECTOR_STATE;
    const reports: { kind: AnomalyKind; repeats: number }[] = [];
    const feed = (event: DiagnosticEvent) => {
      const step = stepDetector(state, event);
      state = step.state;
      reports.push(...step.anomalies.map(({ kind, repeats }) => ({ kind, repeats })));
    };
    // Shifts back and forth, every frame.
    for (let index = 0; index < 20; index++) {
      const offset = index % 2 === 0 ? -40 : -30;
      feed(frame(index * 16, { tracked: [row(offset)], anchors: [row(offset)] }));
    }
    expect(reports).toEqual([{ kind: "escaped-shift", repeats: 0 }]);
    const later = DIAGNOSTIC_THRESHOLDS.debounceMs + 400;
    const moved = row(-20);
    feed(frame(later, { tracked: [moved], anchors: [moved] }));
    feed(frame(later + 16, { tracked: [moved], anchors: [moved] }));
    expect(reports).toEqual([
      { kind: "escaped-shift", repeats: 0 },
      // Every frame from the third: the first return could have been a correction.
      { kind: "escaped-shift", repeats: 16 },
    ]);
  });

  it("keeps a deadline while input still explains the view", () => {
    const { state } = stepDetector(INITIAL_DETECTOR_STATE, {
      type: "input",
      t: 100,
      input: "wheel",
    });
    expect(detectorDeadline(state)).toBe(100 + DIAGNOSTIC_THRESHOLDS.inputQuietMs);
    expect(detectorDeadline(INITIAL_DETECTOR_STATE)).toBe(Number.NEGATIVE_INFINITY);
  });

  it("starts over on a new conversation", () => {
    expect(
      run([
        frame(0),
        { type: "reset", t: 8, reason: "conversation" },
        frame(16, { top: 0, tracked: [] }),
      ]),
    ).toEqual([]);
  });
});
