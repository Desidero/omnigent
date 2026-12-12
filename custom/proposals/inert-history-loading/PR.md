# fix(web): keep loading older history from moving the transcript

Branch: `fix/inert-history-loading` (cut from `upstream/main`)

## Related issue

Closes #<issue to open first: loading older history moves the transcript>

## Summary

Scrolled up through a long transcript, the reader sees the conversation jump and the Jump-to-top pill blink each time an older page loads.

- **Loading slot.** The "Loading earlier messages…" row was inserted above the list while a page was in flight and removed when it landed, so each page moved every row below it twice, and the list-offset correction that follows is a third move. A page served from memory still flashed the row for a frame. The slot now stays above the list, at a constant height, for as long as older history remains. The spinner in it shows only after a page has been loading for 300 ms; screen readers hear the status at once.
- **Jump-to-top pill.** The pill read the scroll direction from `scrollTop` deltas. The transcript writes `scrollTop` itself to keep the reader's place while rows above load or re-measure, so those writes hid the pill mid-scroll (read as scrolling down) or showed it (read as scrolling up). It now follows the reader's input: wheel direction, a finger moving on the pane, the scrollbar-drag event the transcript already emits, and the scrolling keys. Reaching the bottom still hides it.

## Test Plan

```
cd web && pnpm exec vitest run src/pages/ChatPage.historyLoad.test.tsx src/components/chat/
cd web && pnpm exec tsc -b
```

- `ChatPage.historyLoad.test.tsx`, new tests, each failing on `upstream/main`:
  - "keeps its slot while a page loads, and shows the spinner only for a slow page": the same element across load start and finish; no visible spinner for a page that lands within the delay.
  - "ignores the transcript's own scroll writes while the reader scrolls up".
  - "follows the reader's keys and scrollbar drags".
  - "reveals for the first wheel notch up from the bottom".

  The existing reveal and hide tests now drive a wheel event, as a reader would.
- To check by hand, desktop: open a session with a few hundred items and scroll up with the wheel. Expected: the rows do not jump when a page starts or lands, and the pill stays up while you scroll.
- To check by hand, phone: flick up through history. Expected: the rows do not jump when a page starts or lands.

## Demo

- [ ] Visual demo attached below
- [ ] Non-visual evidence provided below or in Test Plan
- [ ] Not applicable — no behavioral change

TODO before filing: a before/after recording of a scroll-up through history.

## Type of change

- [x] Bug fix
- [ ] Feature
- [x] UI / frontend change
- [ ] Refactor / chore
- [ ] Docs
- [ ] Test / CI
- [ ] Breaking change

## Test coverage

- [x] Unit tests added / updated
- [ ] Integration tests added / updated
- [ ] E2E tests added / updated
- [ ] Manual verification completed
- [ ] Existing tests cover this change
- [ ] Not applicable

## Coverage notes

The unit tests check that the slot element and its height class stay the same while a page loads, and the pill's input handling. They do not measure pixel positions in a browser. Tick "Manual verification completed" only after the manual checks above have been done.

## Release notes

- [x] No — no noteworthy user-facing change.
- [ ] Yes — include the entry in the Changelog section.
