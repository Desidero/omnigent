# space-hand-over

Needs: space-outdated-page, space-item-links
Covers: eb33bb3f20c188d2

A space's open page loads a new version by itself and keeps what the viewer
typed. The new version starts out of sight, takes the old page's state over
once the viewer pauses, and only then takes its place. If anything goes wrong
the old page stays, with everything in it, and offers Reload.

- **Turn on:** the page calls `client.page?.keepState({ save, restore })` when its
  script starts. Pages without the call keep the Reload bar. Server and web app only.
- **Known limits:** not in another person's space whose page can read the viewer's
  sessions or tickets, since their permission covered one version.
- **Docs:** "Publishing while the space is open" in [SPACES.md](../../designs/SPACES.md) and
  `keepState` in the space skill's
  [SDK reference](../../omnigent/resources/skills/space/references/sdk.md).
- **Upstream:** to be proposed from `feat/space-hand-over`; not drafted yet.

## Must hold

- One of the two pages always holds what the viewer typed: the old one goes only after the new one said it restored the state.
- The old page takes input again only once the host confirmed that it stays.
- A page that isn't shown yet can only read records; its writes, actions, links and prompts are refused or wait.
- The state goes only to a page of the same account (`viewer_principal_id`), and is never stored.
- A page is not replaced while a dialog, a form of Omnigent's or an unsaved change is open over it.
- A page that never calls `keepState` behaves as before.

## Key code

- `web/src/spaces/ui/SpaceView.tsx`: `mayHandOver`, `onPageState`, `onStandbyState`
- `web/src/spaces/host/SpaceFrame.tsx`: `staged`, `stateGivenRef`, `replacingRef`
- `web/src/spaces/host/spaceBridge.ts`: `STANDBY_METHODS`, `openHandOver`, `endStandby`
- `web/src/spaces/host/spaceFrameCache.ts`: `replaceShownSpaceFrames`
- `web/src/spaces/sdk/omnigentSdkRuntimeSource.ts`: `handOverStep`, `pauseInput`
- `omnigent/spaces/service.py`: `viewer_principal_id`

## Tests

- `web/src/spaces/ui/SpaceView.test.tsx`
- `web/src/spaces/host/SpaceFrame.test.tsx`
- `web/src/spaces/host/spaceBridge.test.ts`
- `web/src/spaces/host/spaceFrameCache.test.ts`
- `web/src/spaces/sdk/omnigentSdkRuntimeSource.test.ts`
- `tests/server/routes/test_spaces_routes.py`
