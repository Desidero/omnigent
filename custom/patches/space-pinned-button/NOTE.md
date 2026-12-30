# space-pinned-button

Needs: none
Covers: c625212b04473085

On a phone the pinned spaces were only in the sidebar, two taps away, and the
session's own only in its menu. The top bar now has a button for both, in a session
and on an open space. With one space it opens that; with several it lists the
pinned ones, then the others **In this session**.

- **Turn on:** pin a space, or open a session that shows one. Phones only; web app only.
- **Docs:** the pinned spaces entry in [sessions.md](../../feature-map/sessions.md).
- **Upstream:** to be proposed; not drafted yet.

## Must hold

- Nothing shows, and no request is made, on a server without spaces.
- The button is absent without a space to list, on the only one, and until both lists
  are in: with one missing, a tap could lead elsewhere.
- A pinned space opens the pinned way, also when the session shows it; the session's
  other spaces open over it.
- It is also in the bar of an open space, which covers the session's top bar.

## Key code

- `web/src/spaces/ui/PinnedSpacesButton.tsx`
- `web/src/spaces/ui/SpaceRailTabs.tsx`: `SpaceMobileBody`, `SpaceNewSessionPanel`

## Tests

- `web/src/spaces/ui/PinnedSpacesButton.test.tsx`
- `web/src/spaces/ui/SpaceRailTabs.test.tsx::switches to another pinned space from the bar of the one open on a phone`
