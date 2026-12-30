# space-files

Needs: space-agent-costs
Covers: 015e5570f1e37a2a

A space can keep pictures (PNG, JPEG, GIF, WebP) and data files (JSON, CSV, text). An
agent uploads one from its workspace by its path with `sys_space_files`; the page and its
records name it by its ID, and the bytes never pass through the model. Large photos are
scaled down, and where a photo was taken is removed.

- **Turn on:** always on with spaces. Upgrade hosts: the runner offers the tool, and agents
  need the new space skill. With an older server the tool says that it keeps no files.
- **Known limits:** 1,400 KiB a file, 200 files a space. Everyone who can open a space can
  read all its files. Copies of a space and spaces made from its template start without
  them. No video, scripts or styles. A file sent straight to the route, not through the
  tool, keeps where it was taken.
- **Docs:** [SPACES.md](../../designs/SPACES.md#files) and the space skill's
  [files](../../omnigent/resources/skills/space/references/files.md).
- **Upstream:** to be proposed from `feat/space-files`; not drafted yet.

## Must hold

- The page gets bytes from the web app, never an address: the frame's content policy stays
  closed.
- Reading needs read access to the space; uploading and deleting need publish access.
- Each upload gets a folder that is never used again, so a deletion that lost its lock can't
  take a later upload of the same content. A deletion names the upload's time.
- `about.json` is written last: a folder without it is an unfinished upload, which is not
  listed and is removed when the space is full.
- A page's pictures have their own limit of loads in flight, beside the page's own calls.
- HTML, SVG and scripts are refused.

## Key code

- `omnigent/spaces/files.py`: `SpaceFileShelf`, `shrink_picture`, `_has_place`
- `omnigent/server/spaces.py`: the `/files` routes
- `omnigent/runner/space_tools.py`: `sys_space_files`
- `web/src/spaces/host/spaceBridge.ts`: `readFile`
- `web/src/spaces/sdk/omnigentSdkRuntimeSource.ts`: `data-omnigent-file`

## Tests

- `tests/spaces/test_space_files.py`
- `tests/runner/test_space_tool_dispatch.py`
- `web/src/spaces/host/spaceBridge.test.ts`
- `web/src/spaces/sdk/omnigentSdkRuntimeSource.test.ts`
