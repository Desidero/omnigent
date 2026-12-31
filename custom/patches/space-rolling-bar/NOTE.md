# space-rolling-bar

Needs: space-keyboard, space-panel-safe-area, space-pinned-button, space-named-sessions, space-item-links
Covers: bb7a7551d6181d49

On a phone the bar above a space rolls away as the space is scrolled down and comes back with any
scroll up, like a browser's address bar. A flick keeps going while the bar moves.

- **Turn on:** nothing to do. It's in the script every space's page loads, so pages need no change.
- **Known limits:** a page that barely scrolls keeps the bar. So does one that scrolls in a box less
  than half as high as the screen.
- **Docs:** [SPACES.md](../../designs/SPACES.md) ("The bar above a space on a phone").
- **Upstream:** to be proposed; not drafted yet.

## Must hold

- The bar and the space have a layer of their own before the page scrolls: iOS ends a flick when
  they get one during it.
- The space changes size once per roll, and that is not taken for scrolling.
- The bar comes back and stays for four seconds when the viewer returns to the app, turns the phone
  or reaches one of its buttons, whatever the page reports.
- The bar stays while a menu or dialog is open, and moves without a slide under a sheet that is
  fixed to the screen.
- Only a space's drawer rolls its header; other phone panels don't.

## Key code

- `web/src/hooks/useRollingBar.ts`: `useRollingBar`
- `web/src/spaces/sdk/omnigentSdkRuntimeSource.ts`: `noteScroll`, `reportScroll`
- `web/src/spaces/host/spaceBridge.ts`
- `web/src/shell/MobilePanelDrawer.tsx`: `MobilePanelDrawer`
- `web/src/spaces/ui/SpaceRailTabs.tsx`
- `omnigent/resources/skills/space/scripts/fake_host.js`

## Tests

- `web/src/hooks/useRollingBar.test.tsx`
- `web/src/shell/MobilePanelDrawer.test.tsx`
- `web/src/spaces/sdk/omnigentSdkRuntimeSource.test.ts`
- `web/src/spaces/host/SpaceFrame.test.tsx`
- `tests/spaces/test_space_preview.py`
