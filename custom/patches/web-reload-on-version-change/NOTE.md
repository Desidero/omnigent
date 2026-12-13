# web-reload-on-version-change

Needs: none
Covers: fedd698e6558afad

A web page left open across a server upgrade keeps working and moves to the
new build while the user is away. With an asset archive directory configured,
the server keeps earlier builds' content-hashed `/assets/` files and serves the
ones the current build lacks, so a stale page's lazy panels still load instead
of tripping the chunk-error reload. The shell names its build in a meta tag and
`/v1/info` reports the served one as `web_build_id`; when they differ, the page
offers a Reload notice and reloads the next time the tab is hidden with nothing
unsaved, at most once per build.

- **Turn on:** the reload is on by default in the standalone web app (not in
  embeddings). The archive is off until `OMNIGENT_WEB_UI_ASSET_ARCHIVE` or
  `web_ui_asset_archive` in the server config names a directory that survives
  upgrades (e.g. `/data/web-ui-assets`).
- **Docs:** "Keeping open pages working across upgrades" in
  [deploy/README.md](../../deploy/README.md#keeping-open-pages-working-across-upgrades);
  "A server upgrade under an open page" in
  [Network resilience](../network-resilience.md#a-server-upgrade-under-an-open-page).
- **Upstream:** proposed from `fix/web-reload-on-version-change`; no issue or pull request yet.

## Must hold

- With no archive configured, nothing is written and `/assets/` serves only the current build.
- The archive serves only flat, safely named regular files inside `<archive>/assets/`; the shell never comes from it.
- Copy, manifest and prune run under `<archive>/.lock`, so servers sharing the directory keep each other's builds. A build stays while it is current, among the newest `keep_builds` by first start, or replaced less than `keep_days` ago.
- A prune deletes only files a dropped build's manifest listed and no kept build lists (plus its own temp files); a manifest it can't read now stops the prune instead of being dropped.
- An archive that can't be updated is served as it stands; one that can't be created logs a warning and serving goes on as without one.
- The page never reloads by itself while visible, or while a session or New session draft, side-chat draft, queued, in-flight or failed-upload message, `pendingWork` item, attachment or typed field holds input the reloaded page wouldn't restore, or after the user has used an embedded frame.
- A tab reloads at most once per target build (recorded in `sessionStorage`), only right after the server names that build; without `sessionStorage` it never reloads by itself, but the Reload toast still shows (worded so it doesn't promise an automatic reload).

## Key code

- `omnigent/server/web_ui_archive.py`: `web_build_id`, `archive_web_ui_assets`, `_prune`
- `omnigent/server/app.py`: `_archived_asset`, `_rewrite_web_ui_index`, the `web_build_id` in `/v1/info`
- `omnigent/server/server_config.py`: `web_ui_asset_archive_dir` and the retention settings
- `web/src/lib/versionReload.ts`: `startVersionReload`, `hasUnsavedWork`, `reloadWhileHidden`
- `web/src/main.tsx`: the `startVersionReload` wiring and its `hasUnsavedInput`
- `web/src/lib/sessionDrafts.ts`: `hasUnsavedSessionDrafts`, `isSavedSessionDraftText`
- `web/src/shell/landingDrafts.ts`: `landingDraftsHoldInput`, `liveLandingDrafts`
- `web/src/shell/NewChatDialog.tsx`: registers its draft in `liveLandingDrafts`
- `web/src/store/chatStore.ts`: `hasSendInFlight`, counted in `enterSendChain`

## Tests

- `tests/server/test_web_ui_archive.py`
- `tests/server/integration/test_app.py` (`test_web_ui_serves_earlier_builds_assets_from_the_archive`, `test_web_ui_without_an_archive_serves_only_the_current_build`)
- `web/src/lib/versionReload.test.ts`
- `web/src/lib/sessionDrafts.test.ts`
- `web/src/shell/landingDrafts.test.ts`
- `web/src/lib/capabilities.test.ts`
