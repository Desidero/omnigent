<!-- Draft PR body for the databricks-apps-spa-xz series; title: fix(deploy): ship the Databricks Apps SPA as an xz archive -->
> Status: not filed. Branch `fix/databricks-apps-spa-xz` is pushed; a bug fix needs an upstream issue first.

## Related issue

Closes #TODO (issue to be opened)

## Summary

Databricks Apps refuses any app source file over 10 MB, and the deploy ships the web UI as one gzip archive in `deploy/databricks/src/`. That archive is now about 10.4 MB: over a decimal 10 MB and only ~27 KB under 10 MiB, so a deploy fails or is a few UI changes away from failing. xz packs the same UI to about 7.6 MB.

- **Build.** `build.sh` (with `EXTERNALIZE_WEB_UI=1`) writes `dist/web-ui.tar.xz` with `tar -cJf`.
- **Deploy.** `deploy.py` stages `web-ui.tar.xz` (or, for `--skip-build` over an earlier build, the `web-ui.tar.gz` left in `dist/`), removes a stale archive of the other kind from `src/`, and checks every app file against 10,000,000 bytes: the Apps docs say "10 MB" without saying decimal or binary, so it takes the smaller.
- **Startup.** `src/app.py` extracts `web-ui.tar.xz`, else `web-ui.tar.gz`. `web_ui_archive.py` picks the tarfile mode from the name and keeps its member, size and `data`-filter checks as they were. A damaged or truncated compressed stream (an `lzma`, `zlib`, gzip or `EOFError` while reading) now raises `ValueError` like the other refusals, so startup logs it and serves the packaged assets instead of crashing. xz needs only the stdlib `lzma` module.
- **Docs.** `deploy/databricks/README.md`: the Deploy section and the troubleshooting rows.

## Test Plan

- `tests/deploy/test_databricks_web_ui.py`: the real `build.sh` (fake `pnpm`/`uv`) writes a readable `.tar.xz`; staging picks xz, falls back to a lone gzip build and removes stale archives; the cap is 10,000,000 bytes (a file at the cap passes, one byte over fails); the extractor's bounds, traversal check and new damaged-stream check run for both xz and gzip, truncated or with flipped bytes; `_prepare_web_ui`, loaded on its own, serves an extracted archive and, for a damaged one, leaves `OMNIGENT_WEB_UI_DIST` unset and removes its extraction directory.
- `uv run pytest tests/deploy/`: 148 passed.

## Demo

- [ ] Visual demo attached below
- [x] Non-visual evidence provided below or in Test Plan
- [ ] Not applicable — no behavioral change

## Type of change

- [x] Bug fix
- [ ] Feature
- [ ] UI / frontend change
- [ ] Refactor / chore
- [ ] Docs
- [ ] Test / CI
- [ ] Breaking change

## Test coverage

- [x] Unit tests added / updated
- [ ] Integration tests added / updated
- [ ] E2E tests added / updated
- [ ] Manual verification completed
- [ ] Existing tests cover this change
- [ ] Not applicable

## Coverage notes

## Release notes

Should this change be included in the release notes? Choose exactly one.

- [ ] No — no noteworthy user-facing change.
- [x] Yes — include the entry in the Changelog section.

## Changelog

The Databricks Apps deploy packs the web UI as an xz archive, which keeps it well under the 10 MB app file limit
