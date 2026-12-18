<!-- Draft PR body for the offline-host-probe-route series; title: test(server): register the offline-host probe ahead of the web UI mount -->
## Related issue

None: a Test / CI change.

## Summary

`test_offline_host_send_refusal_logs_warning_and_keeps_response` fails with `assert 404 == 503` in any checkout that has built the web UI. The test added its probe route with `app.add_api_route` after `create_app` returned. With a build in `omnigent/server/static/web-ui` (or `OMNIGENT_WEB_UI_DIST`), `create_app` ends by mounting the SPA at `/`; that mount matches every path, so the late probe sits behind it and the request gets the SPA's 404 for an unmatched `/v1` path. CI builds with `OMNIGENT_SKIP_WEB_UI=true`, so it never sees this.

The test now passes the probe through `create_app(extra_routers=...)`, which registers it ahead of the SPA mount, and drives the app with a plain in-process client. Server routing does not change: `create_app` registers every route before the mount.

## Test Plan

- `pytest tests/server/test_audit_logging_middleware.py`: 27 passed with and without `OMNIGENT_WEB_UI_DIST` pointing at a built web UI. Before the change, the same run with the build failed this one test with a 404.

## Demo

- [ ] Visual demo attached below
- [x] Non-visual evidence provided below or in Test Plan
- [ ] Not applicable — no behavioral change

## Type of change

- [ ] Bug fix
- [ ] Feature
- [ ] UI / frontend change
- [ ] Refactor / chore
- [ ] Docs
- [x] Test / CI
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

- [x] No — no noteworthy user-facing change.
- [ ] Yes — include the entry in the Changelog section.
