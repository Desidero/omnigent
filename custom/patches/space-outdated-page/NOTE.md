# space-outdated-page

Needs: none
Covers: 4577043e81e2657e

Publishing a new version of a space used to cut off everyone who had it open:
the server refused the old page's next record call, and the web app then refused
everything else it asked for, so typed answers could only be lost. Now the old
page keeps saving, sending actions and opening links under the new version's
rules, and is refused only for a collection the new version no longer has.

- **Turn on:** always on. Server and web app only; hosts need no update.
- **Docs:** "Publishing while the space is open" in [SPACES.md](../../designs/SPACES.md) and "When a new version is published while the page is open" in the space skill's
  [SDK reference](../../omnigent/resources/skills/space/references/sdk.md).
- **Upstream:** to be proposed from `fix/space-outdated-page`; not drafted yet.

## Must hold

- An older page's call runs under the published revision's approvals, scopes and rules, never its own.
- After the page learns of a newer revision, from a success or a failure, the host gives it no more of the viewer's sessions or tickets.
- `newer_revision` on a failed call stays a separate detail: the bridge reads `published_revision` in an error as `REVISION_CHANGED`.
- The live update socket, its re-reads included, still accepts only the published revision, so a republish closes it with 4412.

## Key code

- `omnigent/spaces/service.py`: `rpc_answer` (pages), `rpc` (strict, for the update socket)
- `omnigent/server/spaces.py`: `space_failure`, the `/rpc` route
- `web/src/spaces/api/spaceApi.ts`: `callSpaceRpc`
- `web/src/spaces/host/spaceBridge.ts`: `setSuperseded`

## Tests

- `tests/spaces/test_space_service.py::test_a_replaced_page_keeps_saving_to_collections_the_new_revision_left_as_they_were`
- `tests/server/routes/test_spaces_owner_cache.py::test_an_overflowing_collection_is_reconciled_with_a_snapshot`
- `tests/server/routes/test_spaces_routes.py::test_the_frame_learns_when_the_published_revision_changed`
- `web/src/spaces/host/spaceBridge.test.ts`
- `web/src/spaces/host/SpaceFrame.test.tsx`
