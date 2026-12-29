# space-panel-safe-area

Needs: none
Covers: 53e5c60eace1b0e0

In the phone apps a space opened without a session drew its controls under the
clock and the Dynamic Island, where they can't be tapped. It now starts below
them, like a space opened over a session. **Show <space>** on New session sits
below the header there too, also on a tablet with the sidebar open.

- **Turn on:** always on in the phone apps. Web app only.
- **Docs:** none (fix).
- **Upstream:** to be proposed; not drafted yet.

## Must hold

- The panel gets the inset once: it is not inside another padded surface.
- **Show <space>** uses the mobile header's real height, not
  `--omnigent-header-height`: pages set that to 0 beside an open sidebar.
- Browsers and the desktop app, which report no inset, look as before.

## Key code

- `web/src/index.css`: the native-shell inset rule for full-height surfaces
- `web/src/spaces/ui/SpaceRailTabs.tsx`: `SpaceNewSessionPanel`

## Tests

- `web/src/spaces/ui/SpaceRailTabs.test.tsx`, "on a phone"
