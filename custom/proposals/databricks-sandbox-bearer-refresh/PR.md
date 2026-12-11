Title: fix(sandboxes): renew a managed host's proxy bearer before runner launches and while it is connected

## Related issue

Closes #TODO

## Summary

A Databricks Sandbox behind the Databricks Apps OAuth proxy carries its owner's hour-long OAuth token as the proxy bearer. Only start, resume and the keepalive renewed it, and the keepalive stops one runner idle timeout after the last work, while the host stays connected. A runner launched after that (typically by an automation on an idle session) presented an expired bearer, got 401 and never connected; the run said only `launch_failed`.

- **Before a runner launch** on a managed host, the server resolves the owner's token (refreshed within 15 minutes of expiry) and queues it on the host tunnel ahead of the launch frame (new `host.proxy_bearer` frame, sent only to hosts advertising `proxy_bearer_refresh`). The host writes it under its runner lifecycle lock, so the launch behind it starts with the new file. An older host gets the file written by a command in the Sandbox, as the keepalive does, only when the bearer changed.
- **While the host is connected**, the server resends it every 5 minutes over the tunnel only, runner or not; the frame is unacknowledged, so resending repairs one lost with the tunnel. No command runs in the Sandbox, so the renewal is not activity and an idle Sandbox still stops on its own timeout. It reuses the keepalive's host → launcher resolution.
- **Refused refresh**: if the owner's token has expired and can't be refreshed, the timer warns once and only checks every 15 minutes for a reconnect, and the launch is refused with the launcher's "Connect Databricks first" message (`owner_credential_required`, handled like the existing safe refusals: a chat gets an error turn, an automation run records `owner_identity_unavailable`). A failed refresh while the current token is still valid (a token endpoint outage) keeps using that token rather than asking the owner to reconnect.
- **Helpers**: the git credential helper and the Databricks credential broker send the proxy bearer too. They keep the file's path (baked into the helper command or the broker sidecar, never the bearer) and read it per call, only for the server it was issued for.
- **Automation runs** whose runner didn't start record why (timed out, host refused, no runner could be woken, owner must reconnect) instead of `runner launch/dispatch failed`. Retryable codes are unchanged, and host text is never recorded.

```
automation fires ──▶ _launch_runner_on_host
                       ├─ resolve owner token (refresh if < 15 min left)
                       ├─ host.proxy_bearer ──▶ host writes ~/.omnigent/proxy-bearer (lifecycle lock)
                       │   (refused ──▶ owner_credential_required, no launch)
                       └─ host.launch_runner ──▶ runner reads the fresh file ──▶ proxy accepts
host tunnel up ──▶ every 5 min: same check, tunnel only (no Sandbox command)
```

This is independent of #11160, which would drop the launcher-written bearer once Databricks Sandbox provisions its own token.

## Test Plan

- `tests/server/test_managed_host_keepalive.py`: the bearer is resent over the tunnel each time (only a change logged at INFO, the token never); without the capability a launch may write it by command, skipped when already written, but a timer never does; a refused owner credential sends nothing and reports the refusal; the tunnel loop warns once and slows down while refused, and stops when no bearer is provisioned.
- `tests/host/test_connect.py::test_launch_waits_for_a_proxy_bearer_queued_before_it`: a launch frame queued behind a slow bearer write waits for it.
- `tests/server/test_databricks_sandbox_owner_identity.py`: a failed refresh keeps a still-valid token and returns nothing for an expired one.
- `tests/server/integration/test_session_host_launch.py::test_message_relaunch_renews_a_managed_hosts_proxy_bearer_first`: through the real tunnel route, a relaunch queues `host.proxy_bearer` before `host.launch_runner`; with a refused owner credential no launch frame is sent and the message gets an `owner_credential_required` error turn.
- `tests/util/test_proxy_bearer.py`: the host writes a pushed bearer atomically with mode 600 and uses it on its next connect; a host without a bearer file ignores it.
- `tests/test_git_credential_github.py`, `tests/host/test_databricks_credential.py`: both helpers send the current bearer read from the file at call time, with the host's env var gone, and never store the bearer.
- `tests/server/scheduled/test_fire.py`: the recorded reason and code for a runner that never connected, a host refusal (host text withheld) and an owner refusal on both new and continued sessions.
- `tests/host/test_frames.py`: frame round trip, token kept out of `repr`, refusal classification.
- Ran the nearby suites: `tests/server/scheduled`, `tests/server/integration/test_session_host_launch.py`, `test_host_session_binding.py`, `test_host_tunnel_route.py`, `tests/server/routes/test_ensure_runner_connected.py`, `tests/host/test_connect.py`, `tests/host/test_frames.py`, the Databricks sandbox and credential tests.
- Not verified against a live Databricks workspace.

## Demo

- [ ] Visual demo attached below
- [x] Non-visual evidence provided below or in Test Plan
- [ ] Not applicable — no behavioral change

## Type of change

- [x] Bug fix
- [ ] Feature
- [ ] UI / frontend change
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

The integration test drives the real host tunnel and session routes with a stubbed owner-token resolver, since a real Databricks Sandbox and the Apps proxy are not available in CI. Docs: `deploy/databricks/README.md` (proxy bearer renewal), `docs/extending/sandbox_providers.md` (`current_proxy_bearer` / `refresh_proxy_bearer`), `docs/AUTOMATIONS.md`, `feature-map/automation-failures.md`.

## Release notes

Should this change be included in the release notes? Choose exactly one.

- [ ] No — no noteworthy user-facing change.
- [x] Yes — include the entry in the Changelog section.

## Changelog

Databricks Sandbox sessions behind the Databricks Apps proxy keep working after they idle: runners started later, such as by automations, no longer fail with 401, and a lapsed Databricks connection asks the owner to reconnect.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
