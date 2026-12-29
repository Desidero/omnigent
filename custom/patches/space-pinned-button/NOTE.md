# space-pinned-button

Needs: none
Covers: 56b98e7531f894e7

On a phone the pinned spaces were only in the sidebar, two taps away. The top bar
now has a button for them, in a session and on an open space. With one pinned it
opens that space; with several it lists them.

- **Turn on:** pin a space. Phones only; web app only.
- **Docs:** the pinned spaces entry in [sessions.md](../../feature-map/sessions.md).
- **Upstream:** to be proposed; not drafted yet.

## Must hold

- Nothing shows, and no request is made, on a server without spaces.
- The button is absent with nothing pinned, and on the only pinned space.
- It is also in the bar of an open space, which covers the session's top bar.

## Key code

- `web/src/spaces/ui/PinnedSpacesButton.tsx`
- `web/src/spaces/ui/SpaceRailTabs.tsx`: `SpaceMobileBody`, `SpaceNewSessionPanel`

## Tests

- `web/src/spaces/ui/PinnedSpacesButton.test.tsx`
- `web/src/spaces/ui/SpaceRailTabs.test.tsx::switches to another pinned space from the bar of the one open on a phone`
