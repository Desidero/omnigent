Title: [Feature] Keep open web tabs working across a server upgrade

### Problem or use case

A browser tab left open across a server upgrade keeps running the web bundle it loaded. Vite emits lazily loaded code as content-hashed files under `/assets/`, and the upgraded server no longer has the old ones. When the stale tab then opens a panel it hadn't loaded yet, the dynamic import gets a 404 and `ChunkLoadErrorBoundary` (#7627) replaces the page and reloads it (at most once a minute, then a **Refresh page** card). The reload comes right after the user clicked something, so anything not persisted is lost: a new-session draft, attachments, a half-filled dialog, scroll position.

How often this bites depends on how often the server is upgraded and how long tabs stay open. A team server that is upgraded often, with tabs left open for days, hits it routinely.

### Proposed solution

Two parts, each useful on its own.

**1. Server: keep earlier builds' assets (opt-in).**

- A setting names an archive directory (`OMNIGENT_WEB_UI_ASSET_ARCHIVE`, or `web_ui_asset_archive` in the server config). Unset, nothing changes.
- At startup the server copies the current build's `assets/` files into `<archive>/assets/` and records the build in `<archive>/builds/<build id>.json`.
- An `/assets/` file missing from the current build is served from the archive, with the same immutable caching and content types. The shell (`index.html`) always comes from the current build.
- Builds are pruned at startup: a build is kept while it is among the newest few (default 3) or was replaced less than N days ago (default 7). A file is deleted only when no kept build lists it, so files shared between builds cost nothing.
- A lock file lets several servers share one directory, which also covers a rolling upgrade where a new page reaches an old replica. An archive that can't be updated is served as it stands; one that can't be created logs a warning and the server serves only its current build.

**2. Client: move to the new build while the user is away.**

- The shell names its build (`<meta name="omnigent-web-build">`) and `/v1/info` reports the build the server serves (`web_build_id`).
- The page compares them when the live-updates socket reconnects and when the tab is shown. On a change it shows a "new version" notice with a **Reload** button.
- It reloads by itself only when the tab becomes hidden, the server answers with the new build, and nothing would be lost: no draft kept only in memory, attachment, queued or in-flight message, unsaved file edit, or typed text the reloaded page wouldn't restore. Session composer drafts are already in `sessionStorage` and come back.
- Each tab reloads by itself at most once per build (recorded in `sessionStorage`), so replicas on mixed builds can't make it loop.

Without the reload, the archive would leave a tab running old code against a newer API for as long as it stays open. Without the archive, the reload alone can't help a tab that opens a panel before it's next hidden.

### Alternatives considered

- **Archive only, no client reload.** Simplest, but stale tabs run old code against a newer API indefinitely.
- **Reload at a detected quiet moment while the tab is visible.** Needs a long list of hold conditions (typing, dialogs, streaming, scroll position) and is still a reload the user didn't choose.
- **Persist and restore more UI state** so any reload, including today's chunk-error one, puts the user back where they were. Worthwhile, but open-ended, and it doesn't remove the failed import.
- **Full page load on the next in-app navigation.** Simple, but still drops in-memory state at a moment the user didn't pick.
- **Leave asset retention to deployment infrastructure** (a CDN or a shared static origin that keeps old files). Works where that infrastructure exists; the built-in archive covers a single server or a shared volume without it.

Open questions:

- Retention defaults (3 builds, 7 days) and whether pruning at startup only is enough.
- Whether `web_build_id` in `/v1/info` is acceptable, rather than comparing `server_version` (which doesn't change when the bundle is rebuilt or `OMNIGENT_WEB_UI_DIST` points elsewhere).
- One PR, or separate PRs for the archive and the reload.

### Harness

Not applicable

### Platform or device

Not platform-specific

### Harness mode

Not applicable

### Expected reach

A substantial user segment

### Authentication type

Not authentication-related
