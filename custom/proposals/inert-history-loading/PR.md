# fix(web): keep loading older history from moving the transcript

Branch: `fix/inert-history-loading` (cut from `upstream/main`)

## Summary

Scrolled up through a long transcript, the reader sees the conversation jump and the Jump-to-top pill blink each time an older page loads.

- **Loading slot.** The "Loading earlier messages…" row was inserted above the list while a page was in flight and removed when it landed, so each page moved every row below it twice, and the list-offset correction that follows is a third move. A page served from memory still flashed the row for a frame. The slot now stays above the list, at a constant height, for as long as older history remains. The spinner in it shows only after a page has been loading for 300 ms; screen readers hear the status at once.
- **Jump-to-top pill.** The pill read the scroll direction from `scrollTop` deltas. The transcript writes `scrollTop` itself to keep the reader's place while rows above load or re-measure, so those writes hid the pill mid-scroll (read as scrolling down) or showed it (read as scrolling up). It now follows the reader's input: wheel direction, a finger moving on the pane, the scrollbar-drag event the transcript already emits, and the scrolling keys. Reaching the bottom still hides it.

## Test Plan

```
cd web && pnpm exec vitest run src/pages/ChatPage.historyLoad.test.tsx src/components/chat/
cd web && pnpm exec tsc -b
```

- `ChatPage.historyLoad.test.tsx`, new tests:
  - "keeps its slot while a page loads, and shows the spinner only for a slow page": the same element across load start and finish; no visible spinner for a page that lands within the delay.
  - "ignores the transcript's own scroll writes while the reader scrolls up".
  - "follows the reader's keys and scrollbar drags".

  All three fail on `upstream/main`. The existing reveal and hide tests now drive a wheel event, as a reader would.
- Manual, desktop: open a session with a few hundred items and scroll up with the wheel. The rows no longer jump when a page starts or lands, and the pill stays up while you scroll.
- Manual, phone: flick up through history. The rows no longer jump when a page starts or lands.

## Demo

N/A until recorded: the change is that nothing moves.

## Type of change

- [x] Bug fix
- [x] UI / frontend change

## Test coverage

- [x] Unit tests added or updated
- [x] Manual verification completed

## Coverage notes

The pixel stability is covered by the transcript's existing list-offset tests; the slot change removes the offset changes those tests compensate.

## Release notes

- [ ] Yes
- [x] No
