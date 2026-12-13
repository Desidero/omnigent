# transcript-hold-position

Needs: none
Covers: f8e179bdd668590a

Scrolled up in a transcript, you keep your place while rows above you change
height: a reply still streaming, a tool group settling, an image loading,
rows measured as you scroll back. The transcript holds the row you are
reading itself instead of leaving it to the virtual list's own correction,
which skips rows crossing the top of the view, skips upward scrolls and, on
an iPhone, waits until the touch has ended.

- **Turn on:** on by default.
- **Docs:** none (fix).
- **Upstream:** proposed from `fix/transcript-hold-position`.

## Must hold

- A reader scrolled up keeps the content they are reading at the same place in the view (within a pixel) while rows above it grow or shrink (a reply streaming, a tool group settling, an image loading, rows re-measured on the way up) and when a history page of any size lands above, also during an upward scroll and while a touch is down.
- The held row is the first row fully inside the viewport, else the topmost row crossing it (one row taller than the view). It is looked up in the list's whole row model by its alias-aware key, never in the rendered window, so it holds even when a page or a very tall row pushes it out of that window. If it cannot be found, the other rows that were in view are tried, nearest first; with no row in view, the nearest row ending within a viewport above is held by its bottom edge; with none, nothing moves.
- While a touch scroll is moving (finger down, or momentum until it has been quiet for 100 ms, a bounce past either end included) a hold never writes the scroll offset, which would stop a fling or snap a bounce: it shifts the list by a margin instead and folds that into the scroll offset in one step once the pane has settled inside its bounds, at once if the finger had stopped before lifting. A margin that would leave blank space above the first row is folded before the reader can scroll into it, even mid-fling.
- A hold write the browser clamped (the list not yet tall enough) is finished once the list grows, unless the reader scrolled meanwhile; holds in between add to it. When content above shrinks under a reader near the end and the browser clamps the offset first, the hold gives the clamp back.
- When a page lands, the virtual list renders the rows for the held position in the same commit, so no frame shows the old offset in the new list.
- The hold is the only in-list correction: react-virtual's own per-row scroll adjustment stays off for the whole life of the list, so no height change is counted twice; content above the list (loading slot, header) moves the scroll offset through the same path, so it also waits for a touch to settle.
- A row that a history page renamed is held by its bottom edge for that page only; a row re-keyed with the same content moves nothing.
- Undelivered copies are not held while any other row is mounted (they can stay at the top across a page); when they were the only rows, they are held only across a page that lands above them, as upstream does.
- Inside a row taller than the view (no row fits it), what is at the viewport's top stays put when something above it in the same row (an image, a diagram, a fold) changes height; within a block of text the anchor is the text the reader is in, measured whole, so an inline image above the reading point counts and one below does not; a decoration that spans content (a fold's guide line) is never the anchor.
- Nothing is held in a switched-to conversation's first commit (the viewport handoff places it) or while the mount-time restore pins, except a history page landing during the restore, which is held in its commit as upstream holds it; the restore then pins to where that hold put the reader, and finds its saved row by raw offset and the key it renders under, even after a page renamed it.
- The bottom restore of an opened conversation ends at the reader's first wheel, touch, pointer or key, as the mid-history restore does; both also end at a drag of the transcript's scrollbar thumb.
- Unchanged from upstream: follow-tail at the bottom, the lock release and synchronous row measurement when a history page is prepended, and native-find mode.

## Key code

- `web/src/components/chat/Transcript.tsx`: `holdAnchorRow`, `holdScrollDelta`, `holdCandidates`, `resolveHoldDelta`, `HeldRow` (which row is held and by how much)
- `web/src/components/chat/Transcript.tsx`: `innerAnchorAt`, `pickInnerAnchor`, `restoreTargetRef`, `viewSnapshotAt`, `anchorStart` (in-row anchor and restore)
- `web/src/components/chat/Transcript.tsx`: `VirtualBubbleList`, `holdReaderPosition`, `snapshotRows`, `rowSnapshotRef`, `adjustScroll`, `foldDeviation`, `foldBeforeBlankShows`, `retryClampedWrite`, `TOUCH_MOMENTUM_SETTLE_MS`, `shouldAdjustScrollPositionOnItemSizeChange` (where the hold runs)

## Tests

- `web/src/components/chat/Transcript.virtualList.test.tsx` ("holds the row under the reader while rows above it change height", "holds the reader's row when it has left the rendered window", "lands a hold write the browser clamped once the list has grown", "adds a second hold to one the browser clamped before the list grew")
- `web/src/components/chat/Transcript.windowing.test.tsx` ("holding the reader's place with the real virtualizer")
- `web/src/components/chat/Transcript.scrollRestore.test.ts` ("transcript read-position hold", "inner anchor inside a row taller than the view")
- `web/src/components/blocks/BlockRenderer.test.tsx` ("anchors a reader inside an open fold to the work they read, not the fold's guide line")
