# transcript-chat-mode

Needs: transcript-follow
Covers: 3e8c7d1e115c0676

Scrolled up in a transcript, you keep your place while history pages land
above you, the header above the rows changes (the history indicator, the
session identity, the task tracker's inset), and rows above you settle to
their real heights. TanStack Virtual's chat mode anchors these changes; the
manual prepend hold and the list-offset compensation are gone.

- **Turn on:** on by default.
- **Docs:** none (fix).
- **Upstream:** not filed yet.

## Must hold

- The virtualizer runs with `anchorTo: "end"`, `scrollMargin: 0` and the header block measured into `paddingStart` (committed with `flushSync` from its ResizeObserver).
- The size predicate is set once. It moves the scroll position for a first measure above the fold, a row that mounted again with a stale size, a row entirely above the fold (both scroll directions), the row a page renamed (by its bottom edge, unless the row the library anchors on, at or above the view's top, is an undelivered copy), and a row crossing the top while a later row fits in the view; never for rows below the reader.
- Rows render in flow after the header with `marginTop: first.start - paddingStart`; the wrapper's bottom padding is the rest of the total size.
- Two rows are mounted past the view (`overscan: 2`, as upstream), so a jump of many unmeasured rows in one frame settles a frame later than it did with six.
- `followOnAppend` stays off: an appended row is pinned from a layout effect that reads the follow gate at commit, so a reader who leaves between the render and the commit is not pulled back.
- The view snapshot is taken in layout offsets (`scrollOffset`); it is "at bottom" when the controller follows. A bottom restore follows once, then pins only through the live gate, and saves the view when it ends; a middle restore stops on any reader input, the app scrollbar's drag and message navigation.
- The library retries an end pin the browser clamped once the range grows, also after the reader took over, and its `cancelScroll()` keeps that retry: the adapter drops it (a private field) when the gate closes and on cancel, until the library does.
- A remounted row is marked through the `measureElement` option; the mark is consumed by that row's next real measure, not a read of its cached size.
- The header is observed by border box, so its padding changes count.
- With rows, the session identity (`FactorySessionIdentity`, no children) renders in that header block, not above the list; with no rows it stays outside the list and wraps the empty state as upstream does (a Lead's first-run greeting can replace it).

## Key code

- `web/src/components/chat/Transcript.tsx`: `VirtualBubbleList` (`paddingStart`, `adjustForReader`, `measureRow`, the append and rename layout effect, the header block), `TranscriptImpl` (the `header` it passes)

## Tests

- `web/src/components/chat/Transcript.position.test.tsx` (real virtual-core over the scroll harness: pages, header and inset changes, undelivered copies, restores, renames, a 300-row page, re-measures above and below, remounts, mixed and zero-net batches)
- `web/src/components/chat/Transcript.follow.test.tsx` ("does not follow an appended row when the reader escapes between its render and its commit", "follows an appended row in the commit that renders it", "does not let the library's clamped end pin pull back a reader who scrolled up", the switched-to conversation and 5px-escape restores)
- `web/src/components/chat/Transcript.windowing.test.tsx` (switches, restores and the one exact correction write)
