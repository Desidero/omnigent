Title: fix(web): keep open tabs working across a server upgrade

## Related issue

Closes #TODO (issue to be opened)

## Summary

A tab left open across a server upgrade keeps running its old bundle. When it later opens a lazily loaded panel, it asks for a content-hashed chunk the new build no longer ships, the import 404s, and `ChunkLoadErrorBoundary` (#7627) reloads the page right after the user clicked, dropping whatever wasn't saved.

ELI5: the server keeps the old pieces of the app around so open tabs keep working, and a tab switches to the new version while you're looking at another tab.

- **Server: keep earlier builds' assets (opt-in).** With `OMNIGENT_WEB_UI_ASSET_ARCHIVE` (or `web_ui_asset_archive` in the server config) naming a directory, each start copies the current build's `assets/` files into `<archive>/assets/` and records the build in `<archive>/builds/<build id>.json` (`omnigent/server/web_ui_archive.py`). An `/assets/` file the current build lacks is served from the archive with the same immutable caching; only flat, safely named regular files inside `<archive>/assets/` qualify, and never `.html` or the shell. Builds are pruned at startup: kept while among the newest `web_ui_asset_archive_keep_builds` (3) or replaced less than `web_ui_asset_archive_keep_days` (7) ago; a file goes only when no kept build lists it. Pruning deletes only files a dropped build's manifest listed. A `filelock` lock serializes servers sharing the directory; an archive that can't be updated (read-only, full, lock busy) logs a warning and is served as it stands, and one that can't be created leaves only the current build. Unset, nothing is written. `/assets/` 404s now carry `Cache-Control: no-store`, so a cache doesn't pin a miss another server or the archive could answer.
- **Build id.** The shell carries `<meta name="omnigent-web-build">` and `GET /v1/info` reports `web_build_id`, a hash of the served `index.html` and asset names. It changes whenever the bundle does, unlike `server_version`.
- **Client: move to the new build while the user is away** (`web/src/lib/versionReload.ts`, wired in `main.tsx`). On a live-updates reconnect (jittered over 3 s) and when the tab is shown (at most every 30 s), the page compares the two ids. On a change it shows a "new version" toast with **Reload**, which asks first if something would be lost. It reloads by itself only when the tab becomes hidden, the server has just answered `/v1/info` with the new build, and nothing would be lost: session drafts with attachments or a failed storage write, New session drafts (parked or on screen), side-chat drafts, queued messages, sends still uploading or posting (counted in the send chain), unacknowledged or failed-upload messages, `pendingWork` items, text typed into a field unless it matches a session composer draft already in `sessionStorage`, or use of an embedded frame (its input is invisible to the page). Each tab reloads by itself at most once per build (recorded in `sessionStorage`; without it, never); after that the toast just offers Reload. A shell with no build id (an embedding, the dev server) never reloads.

```text
server start ──▶ copy assets/ to archive, record build, prune (under lock)
GET /assets/x.js ──▶ current build? ── no ──▶ archive? ── no ──▶ 404, no-store
reconnect / tab shown ──▶ /v1/info web_build_id ≠ page's? ──▶ toast ──▶ tab hidden + server answers + nothing unsaved ──▶ reload (once per build)
```

Known limits: the first upgrade after turning the archive on doesn't help (the previous build was never archived); replicas without a shared archive serve only builds they ran; a tab older than the oldest kept build gets today's chunk-error handling.

## Test Plan

- `uv run --no-sync pytest tests/server/test_web_ui_archive.py tests/server/integration/test_app.py tests/server/integration/test_base_path.py tests/server/test_server_config.py`:
  - `test_web_ui_archive.py`: build id; copy, mode and first-start manifest; a symlinked target replaced; prune by count and by age with shared files and case-only name variants kept; only files a dropped manifest listed (and crash leftovers) pruned; a symlinked `assets` directory refused; a failed prune or a manifest unreadable for now keeps every file; a read-only archive still served; four concurrent starts keep each other's builds; malformed, non-UTF-8 and non-finite manifests dropped; an archive that can't be created turns itself off.
  - `integration/test_app.py`: an earlier build's chunk served with the asset cache header and JS content type, the current shell with its meta tag and `web_build_id`, and 404s for a missing file (`no-store`), a symlink out of the archive, an encoded `../builds/` and `..\`, and an archived `index.html`; with no archive, only the current build.
- `pnpm exec vitest run src/lib/versionReload.test.ts src/lib/sessionDrafts.test.ts src/shell/landingDrafts.test.ts src/lib/capabilities.test.ts`: the toast and hidden reload; at once when seen while hidden; nothing without a build id or with the same build; holds for unsaved input, typed fields, an unsaved New session composer, pending work and a used frame, and not for a saved composer draft (multi-line CodeMirror included) or a checkbox; no reload when the confirm read fails, and the read that revealed the change counts as confirmation; once per build; no automatic reload without storage, while the toast and button remain and the button asks first; reconnect and visibility checks with the gap; notice on return; the draft helpers; `web_build_id` parsing and the forced refresh.
- `tsc -b` clean.
- Manual check (not done here): run the server with `OMNIGENT_WEB_UI_ASSET_ARCHIVE=/tmp/web-ui-archive`, open a session, rebuild the web UI and restart, then open a panel not yet loaded (it loads, from the archive), see the toast, switch to another tab and back (the page has reloaded on the same URL). Repeat with text typed in New session: no reload until it's sent or cleared.

## Demo

- [ ] Visual demo attached below
- [x] Non-visual evidence provided below or in Test Plan
- [ ] Not applicable — no behavioral change

The only new UI is the "A new version is available" toast with a Reload button.

## Type of change

- [x] Bug fix
- [ ] Feature
- [x] UI / frontend change
- [ ] Refactor / chore
- [x] Docs
- [ ] Test / CI
- [ ] Breaking change

## Test coverage

- [x] Unit tests added / updated
- [x] Integration tests added / updated
- [ ] E2E tests added / updated
- [ ] Manual verification completed
- [ ] Existing tests cover this change
- [ ] Not applicable

## Coverage notes

The archive is tested against real directories and through the real static mount; the client with a stubbed `/v1/info` cache and fake timers. No browser run. Docs: "Keeping open pages working across upgrades" in `deploy/README.md`, "A server upgrade under an open page" in `docs/network-resilience.md`, and the Docker env table, compose file, `.env.example` and `config.yaml.example`.

## Release notes

Should this change be included in the release notes? Choose exactly one.

- [ ] No — no noteworthy user-facing change.
- [x] Yes — include the entry in the Changelog section.

## Changelog

Tabs left open across a server upgrade keep loading the app's panels when the new `OMNIGENT_WEB_UI_ASSET_ARCHIVE` setting is on, and move to the new version while the tab is in the background with nothing unsaved

🤖 Generated with [Claude Code](https://claude.com/claude-code)
