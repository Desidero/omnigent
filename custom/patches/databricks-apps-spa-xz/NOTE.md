# databricks-apps-spa-xz

Needs: none
Covers: ce54cbb5602ce0e8

The Databricks Apps deploy ships the web UI as one archive beside the app,
and Databricks Apps refuses any app file over 10 MB. Under gzip that archive
has grown to about the limit, so the deploy now packs it with xz (about
7.6 MB for the same UI) and checks every app file against 10,000,000 bytes,
the smaller reading of the documented "10 MB". The app still serves a gzip
archive from an earlier build, and a damaged archive no longer stops startup.

- **Turn on:** on by default for `deploy/databricks/deploy.py` deploys.
- **Docs:** [Databricks Apps deploy guide](../../deploy/databricks/README.md) (the Deploy section and the troubleshooting table).
- **Upstream:** proposed from `fix/databricks-apps-spa-xz` (pull request not opened yet).

## Must hold

- `build.sh` with `EXTERNALIZE_WEB_UI=1` writes `dist/web-ui.tar.xz` and no gzip archive; the SPA stays out of the wheel.
- `deploy.py` stages exactly one archive in `src/`: `web-ui.tar.xz`, or, when `dist/` holds only an earlier `web-ui.tar.gz`, that one. A stale archive of the other kind is removed, and `--skip-web-ui` removes both.
- The deploy refuses before upload when any file in `src/` is over 10,000,000 bytes.
- `src/app.py` extracts `web-ui.tar.xz`, else `web-ui.tar.gz`, else serves a loose `web-ui/` or the packaged assets.
- Extraction keeps the member count, per-member and total size bounds and the `data` filter; it reads only `.tar.xz` and `.tar.gz` by name. A damaged or truncated stream (`lzma.LZMAError`, `EOFError`, zlib or gzip errors) raises `ValueError`, so startup logs it, removes the extraction directory and serves the packaged assets.

## Key code

- `deploy/databricks/build.sh`
- `deploy/databricks/deploy.py`: `_WORKSPACE_FILE_LIMIT_BYTES`, `_dist_web_ui_archive`, `_stage_web_ui`, `_assert_app_files_under_limit`
- `deploy/databricks/src/app.py`: `_prepare_web_ui`
- `deploy/databricks/src/web_ui_archive.py`: `extract_web_ui_archive`, `_extract_bounded`

## Tests

- `tests/deploy/test_databricks_web_ui.py::test_build_sh_archives_the_spa_and_opts_out_when_run_for_real`
- `tests/deploy/test_databricks_web_ui.py::test_stage_web_ui_ships_an_earlier_gzip_build`
- `tests/deploy/test_databricks_web_ui.py::test_stage_web_ui_replaces_an_earlier_gzip_archive`
- `tests/deploy/test_databricks_web_ui.py::test_file_cap_is_checked_as_decimal_megabytes`
- `tests/deploy/test_databricks_web_ui.py::test_app_falls_back_to_packaged_assets_on_a_damaged_archive`
- `tests/deploy/test_databricks_web_ui.py::test_app_extractor_reports_a_damaged_stream_as_invalid`
