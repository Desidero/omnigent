# transcript-anchor-fix

Needs: transcript-chat-mode
Covers: 6f6912f1ac815eee

On an iPhone, Jump to latest (or any pin to the end) no longer leaves the
transcript flipping between two positions about 30 times a second. The row
block's minimum height reaches the virtualizer's total size, so the scroll
range and everything after the rows stay put while a commit changes which
rows are mounted, and the follow controller stops pinning when its end
commands keep settling short at the same spot.

- **Turn on:** on by default.
- **Docs:** none (fix).
- **Upstream:** not filed yet (fixes `transcript-chat-mode` and `transcript-follow`, which are not upstream).

## Must hold

- The row block's `minHeight` is `totalSize - first.start`; the wrapper has no bottom padding. In any layout during a commit that changes the mounted range (rows removed before the block's style updates), the scroll range and the boxes after the rows do not move.
- Rows stay in flow, with `marginTop: first.start - paddingStart`.
- A reader wheeling up across a window change near the end moves by their wheel alone.
- The library's writes reach the controller (`scrollToFn` calls `virtualizerWrote`): their scroll events are not the reader's moves, and an upward write from the end of a following pane counts as a shrink at the end for the loop hold, once: the resize report of the same shrink is not counted again.
- End commands that settle short at the same scrollTop and scroll range, with no input between them, `SHORT_SETTLES` (4) times in a row hold pins until the range changes, reader input or Jump to latest; `scrollend` does not lift the hold. Following stays on and Jump to latest shows. The two loop detectors (repeated shrinks, repeated short settles) hold and release pins independently.

## Key code

- `web/src/components/chat/Transcript.tsx`: `VirtualBubbleList` (the row block's style, `scrollToFn`)
- `web/src/components/chat/transcriptFollow.ts`: `SHORT_SETTLES`, `TranscriptFollow` (`virtualizerWrote`, `onResize`, `noteShortSettle`, `syncLoopHold`, `clearUndone`, `clearShort`, `pin`, `reconcile`)
- `web/src/components/chat/testing/scrollHarness.ts`: `layoutOnRemoval`, `scrollEnd`

## Tests

- `web/src/components/chat/Transcript.rangeChange.test.tsx` (the captured session's shape under the WebKit layout model: Jump to latest from rest and from a fling's tail on the iOS 26 and 27 core paths, with and without the trailing spacer; a wheel up across a window change)
- `web/src/components/chat/transcriptFollow.scenarios.test.tsx` ("counts a shrink the virtualizer wrote ahead of its layout once, across another resize report"; "stops pinning once commands keep settling short at one spot, until the range changes or Jump")
- `web/src/components/chat/Transcript.follow.test.tsx` ("stops pinning content whose height follows the position, and follows it again once it grows")
- `web/src/components/chat/Transcript.windowing.test.tsx`
