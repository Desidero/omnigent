# transcript-scroll-diagnostics

Needs: transcript-in-row-anchor, transcript-anchor-fix
Covers: 0c6d57400d6d8641

With a switch on, the transcript quietly records what it was doing whenever
its scrolling breaks its rule (away from the end nothing moves; at the end
output follows; you leave or return only by your own input, sending or Jump
to latest): a shift, drift or flip while scrolled up (inside a long reply too),
a scrollTop jump, a follower left or painted short of the end, following that
stops or starts with no input, a blank band, a false top. Each anomaly saves
one record of the 15 seconds before it and the second after, naming the rule
and the write behind each size correction; "Save last 15 s" saves one by hand.
Records hold row keys and positions only, for Settings or the console to copy
or download into a bug report. Nothing shows while it runs.

- **Turn on:** Settings › General › Diagnostics › **Log transcript scroll jumps** (desktop app, browser and phone), or the localStorage key `omnigent.transcriptScrollDiagnostics.v1` = `on`. Off by default; one switch per device for every session.
- **Docs:** [Transcript scroll diagnostics](../transcript-scroll-diagnostics.md)
- **Upstream:** not proposed; it diagnoses the fork's transcript series.
- **Limits:** a change that fires no scroll or resize event is seen only while sampling runs; a main-thread stall over 250 ms in a fling can end the input window early; an IndexedDB open that never settles leaves saving waiting; records outlive sign-out on a shared profile.

## Must hold

- Off, nothing is attached: no listener, observer, animation frame or follow probe, and the virtualizer's size-change predicate is the transcript's own.
- On or off, scrolling is the same: the recorder only reads, and never throws into the list or the follow controller.
- Nothing visible while it runs: no toast, badge or layout change. Only the Settings actions the user presses report back.
- Records hold row keys, kinds and positions, never message text or other content.
- Reader input (wheel, touch and its fling, a pointer held in the pane, the select hold, the thumb, scroll keys as the controller attributes them, focus, find), send, Jump to latest and app moves (restore, navigation, deep link, Jump to top, drawer drag, a new width or zoom) do not count as anomalies.
- A row that changes size with one edge held is not a shift; every tracked point must move, and stay moved in the next sample: a change the virtualizer corrects is not one. Inside a row taller than the view the tracked point is the content at the top.
- Rests under the loop hold are counted, not recorded.
- Storage: IndexedDB (memory where it refuses to open, which Settings and Clear say), 250 KB of UTF-8 a record, 50 and about 2 MB in all, the newest three of each kind kept; one record per kind per 10 s in a conversation. A failed clear or manual save is an error.

## Key code

- `web/src/components/chat/scrollDiagnostics/detector.ts`: `stepDetector`, `detectorDeadline`, `DIAGNOSTIC_THRESHOLDS`
- `web/src/components/chat/scrollDiagnostics/recorder.ts`: `ScrollDiagnosticsRecorder`, `markScrollDiagnostics`, `thinEvents`, `describeListForDiagnostics`
- `web/src/components/chat/scrollDiagnostics/store.ts`: `fitRecord`, `recordsToDrop`, `indexedDbStore`, `pageStore`, `installScrollDiagnosticsConsole`
- `web/src/components/chat/scrollDiagnostics/flag.ts`: `SCROLL_DIAGNOSTICS_KEY`, `useScrollDiagnosticsEnabled`
- `web/src/components/chat/scrollDiagnostics/useScrollDiagnostics.ts`: `useScrollDiagnostics`
- `web/src/components/chat/transcriptFollow.ts`: `FollowProbe`, `setProbe`, `keyScrollIntent`
- `web/src/components/chat/Transcript.tsx`: `VirtualBubbleList` (`decideAdjustForReader`, the writes in `scrollToFn`, the hook)
- `web/src/pages/settings/ScrollDiagnosticsControl.tsx`: `ScrollDiagnosticsControl`
- `web/src/pages/settings/search/catalog/general.ts`: `TRANSCRIPT_SCROLL_DIAGNOSTICS_ENTRY`

## Tests

- `web/src/components/chat/scrollDiagnostics/detector.test.ts`
- `web/src/components/chat/scrollDiagnostics/recorder.test.tsx`
- `web/src/components/chat/scrollDiagnostics/recorder.timing.test.ts`
- `web/src/components/chat/scrollDiagnostics/store.test.ts`
- `web/src/pages/settings/ScrollDiagnosticsControl.test.tsx`
- `web/src/pages/settings/search/settingsPageAudit.test.tsx`
