# Transcript scroll diagnostics

A switch that quietly records what the chat transcript was doing when its
scrolling breaks the rule it is built on:

- while you are away from the newest message, nothing moves;
- while you are at the end, new output follows you;
- you leave or come back only by your own input, by sending, or by Jump to
  latest.

It is for bug reports about small jumps, a transcript that stops following, or
blank space where messages should be. It records on the device where it is
turned on, shows nothing while it runs, and sends nothing anywhere: you copy or
download the records and attach them to a report yourself. When you see a jump
it did not catch, save the last 15 seconds by hand.

## Turn it on

One switch per device and browser profile, for every session. Off by default.

- **Desktop app, browser or phone:** Settings › General › Diagnostics ›
  **Log transcript scroll jumps**.
- **Console:** `localStorage.setItem("omnigent.transcriptScrollDiagnostics.v1", "on")`,
  then reload. While it is on, `__omnigentScrollDiagnostics.disable()` turns it
  off.

Turning it on in Settings starts logging in this window at once. Other open
windows start when they reload.

While the switch is off nothing is attached: no listeners, observers or
animation frames.

## Get the records out

Settings › General › Diagnostics shows how many records are kept and when the
last was taken, and:

- **Save last 15 s** (while the switch is on): saves what the transcript did in
  the last 15 seconds as a `manual` record, whether or not anything was
  detected. From Settings this is the 15 seconds before you left the
  transcript.
- **Copy** puts one JSON document on the clipboard; **Download** saves it as
  `omnigent-scroll-diagnostics-<time>.json`; **Clear** deletes the records.
  These stay while records are kept, even with the switch off.

In the console, `window.__omnigentScrollDiagnostics` (installed while the
switch is on) has `mark(note?)` (the same as Save last 15 s, with a note of
up to 500 characters; it resolves to how many transcripts it saved once they
are stored, and rejects if storing one failed), `list()` (one line per record),
`export()` (the JSON document), `copy()`, `download()`, `clear()`,
`enabled()`, `enable()` and `disable()`. The methods that read records return
promises.

## What counts as an anomaly

| Kind                   | When                                                                                                                   | Threshold                                                                                                                                                                                                                |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `escaped-shift`        | Away from the end, what the reader sees first moved with no reader input in the last 250 ms and no app move under way. | Both edges of every tracked point moved the same way by more than 2 px, and stayed there in the next sample; or drifted that far in smaller steps since the view was last still or explained; or flipped back and forth. |
| `scroll-jump`          | Same conditions, but none of the previous sample's rows is still mounted to compare, and `scrollTop` jumped.           | A quarter of the view.                                                                                                                                                                                                   |
| `lost-follow`          | Following, but the view rests short of the end.                                                                        | More than 2 px, for 3 samples, after 2 samples without a size change, with no end command in flight.                                                                                                                     |
| `follow-flicker`       | Following with nothing holding pins, the view was painted short of the end and then came back.                         | More than 2 px; one sample with nothing growing, or two after growth.                                                                                                                                                    |
| `escape-without-input` | Following stopped with no reader input in the last 250 ms (not by a restore, navigation or Jump to top).               | -                                                                                                                                                                                                                        |
| `relock-away-from-end` | Following started again without send or Jump to latest, either more than 2 px from the end or with no reader input.    | -                                                                                                                                                                                                                        |
| `blank-band`           | The mounted rows do not cover the part of the list in view.                                                            | More than 32 px uncovered, for 2 samples.                                                                                                                                                                                |
| `false-top`            | After the reader scrolled the transcript, the first row's top is in view while older history exists.                   | 2 samples.                                                                                                                                                                                                               |
| `manual`               | Saved by hand.                                                                                                         | -                                                                                                                                                                                                                        |

The points tracked are the row at the top of the view and, when it starts
above the view, the next row whose top is in view. Inside a row taller than the
view (a long reply), it is the content at the top of the view inside that row.
A row that changed size with one edge held (a reply growing below where you
read, or a page extending a reply held by its bottom) did not move you, so it
does not count.

Reader input is a wheel, a finger on the transcript and the fling after it, a
pointer held in the transcript (its scrollbar, a selection drag, a middle-click
autoscroll), the app's scrollbar thumb, scroll keys while focus is in the
transcript (or on the page after a click in it), find next (Cmd/Ctrl+G, F3),
and focus moving into the transcript. While the find bar has focus, find moves
the transcript too. An app move is a restore of your place, message
navigation, a deep link, Jump to top, a drawer drag, or a new pane width or
zoom: it lasts until the transcript has been still for 1 s.

A shift is confirmed on the next sample, after the next paint: a change the
virtualizer corrects in the frame after it was sampled is not recorded. Rests
under the follow controller's loop hold are by design: they are not recorded,
only counted (`loopHeldRests`) on the next record. Repeats of one kind within
10 s are counted into its next record rather than saved again; opening
another conversation starts that limit over.

## What a record holds

- `kind`, `details` (numbers such as the shift, the change in `scrollTop` and
  scroll height, the distance from the end), and `repeats`.
- The events of the 15 s before it and the 1 s after it, with `t` in
  milliseconds relative to the anomaly; frames older than 3 s are thinned to ten
  a second:
  - frames, sampled after each paint while the transcript moves or its content
    changes: `scrollTop`, scroll height, view height and width, the pixel ratio,
    the tracked points' keys and edges, the mounted rows' extent, the
    virtualizer's total size, range, count and iOS hold offset, the follow state
    and its hold;
  - reader input, by type only; the app's follow requests (send, Jump to
    latest, detach, pin); follow and hold changes and what caused them; pins and
    whether a resize led to them; history pages landing, with `scrollTop`;
  - each row size change, with the transcript's answer to whether the view
    should hold (`adjusted`), the rule that decided it (`rule`), and the row's
    start relative to the scroll offset (`start`);
  - each `scrollTop` write by the virtualizer (`write`: from, to, and the size
    correction it carried), so a jump names its writer.
- The time, the session id, the server version, the platform (desktop app,
  phone app, phone browser or browser, with the browser family, its major
  version and the OS), and the display: pixel ratio, an estimate of the page
  zoom, pinch zoom and the transcript's size.

Records hold row keys (a kind and an item id, such as `user:<id>`) and
positions. They hold no message text or other content.

## Storage

Records are kept in this site's IndexedDB (`omnigent-scroll-diagnostics`): the
newest 50 and at most about 2 MB, oldest dropped first, but the newest three of
each kind stay while older records of other kinds can go. One record is at most
250 KB of UTF-8 JSON; past that its oldest events are dropped and counted in
`truncatedEvents`. IndexedDB writes are asynchronous, so saving a record does
not hold up the frame it describes, and the records stay out of the
localStorage quota that settings share. Where IndexedDB refuses to open, such
as some private windows, records last until the page reloads: Settings says
storage is unavailable, and Clear says that records saved before may still be
on disk. Once it is open, a failed write or clear is reported as an error, not
taken for done.

## Limits

- A change that fires no scroll or resize event (one that moves content inside
  the row you read and leaves its height the same) is seen only if sampling is
  already running.
- A main-thread stall longer than 250 ms during a fling can end the reader's
  input window early.
- An IndexedDB open that never settles leaves saving waiting.
- Records stay across sign-out on a shared browser profile; clear them there.
- Shifts the reader causes (during a gesture or a fling) are not checked.
- Find's open state is read from page focus: when the find bar holds focus,
  find counts as the reader's.
- An app move that writes `scrollTop` more than 1 s after the transcript went
  quiet, without detaching first, is recorded as a shift.
