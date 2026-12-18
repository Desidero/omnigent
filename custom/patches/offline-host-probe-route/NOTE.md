# offline-host-probe-route

Needs: none
Covers: 6ab491c5e342b9bb

The server test for the offline-host refusal passes whether or not the web
UI is built. It used to add its probe route after the app was created, so
with a web UI build present the SPA mount at `/` answered first and the test
got a 404. Server routing does not change.

- **Turn on:** nothing to turn on; test only.
- **Docs:** none (test-only change).
- **Upstream:** not proposed yet; no pull request or pushed branch.

## Must hold

- `test_offline_host_send_refusal_logs_warning_and_keeps_response` gets its 503 with a web UI build present (`omnigent/server/static/web-ui` or `OMNIGENT_WEB_UI_DIST`) and without one.
- The probe goes through `create_app(extra_routers=...)`, which registers it ahead of the SPA mount, never through a route added after `create_app` returns.

## Key code

- none (test only)

## Tests

- `tests/server/test_audit_logging_middleware.py::test_offline_host_send_refusal_logs_warning_and_keeps_response`
