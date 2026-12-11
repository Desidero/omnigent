# databricks-sandbox-bearer-refresh

Needs: databricks-token-refresh
Covers: 5dfb1f5552b7082d

A Databricks Sandbox behind the Databricks Apps OAuth proxy keeps working after
it idles. Its proxy bearer (the owner's hour-long OAuth token) was renewed only
by start, resume and the keepalive, which stops one runner idle timeout after
the last work while the host stays connected; a runner launched later, such as
by an automation, presented an expired bearer and never connected. Now the
server renews the bearer before every runner launch on a managed host and every
5 minutes while its tunnel is up, over the tunnel, so the renewal is not
Sandbox activity and an idle Sandbox still stops. The git credential helper and
the Databricks credential broker send the bearer too. When the workspace
rejects the owner's refresh token, the launch says to reconnect Databricks and
an automation run records `owner_identity_unavailable`; a refresh that fails for
another reason keeps a still-valid token. Other failed automation launches
record why the runner didn't start. Cut on `databricks-token-refresh`, whose
resolver it extends.

- **Turn on:** on by default with the `databricks` sandbox provider and
  `proxy_bearer: true`.
- **Docs:** "Proxy bearer renewal" in the
  [Databricks Apps deploy guide](../../deploy/databricks/README.md);
  `current_proxy_bearer` / `refresh_proxy_bearer` in
  [Sandbox providers](../extending/sandbox_providers.md);
  [Automations](../AUTOMATIONS.md).
- **Upstream:** proposed from `fix/databricks-sandbox-bearer-refresh`; upstream
  issue and pull request not opened yet. Interim until
  https://github.com/omnigent-ai/omnigent/issues/11160 removes the
  launcher-written bearer.

## Must hold

- Before a runner launch on a managed host advertising `proxy_bearer_refresh`, the server queues `host.proxy_bearer` ahead of `host.launch_runner`, and the host has written it before the runner starts.
- While a managed host's tunnel is up, the bearer is resent every 5 minutes without running any command in the Sandbox (no Sandbox activity).
- A host without the capability gets the file written by a command only before a launch, and only when the bearer changed.
- A refresh that fails without a rejection keeps a still-valid token (this replaces `databricks-token-refresh`'s "other failures get `None`" for unexpired tokens); a rejected refresh, or an expired token, refuses the launch with `owner_credential_required` and the launcher's reconnect message, and the renewal timer slows to every 15 minutes.
- The git credential helper and the Databricks broker read the bearer file per call and send it only to the server it was issued for; the bearer never lands in git config or the sidecar.
- TODO(owner): on a real workspace, an automation firing on a session idle for over two hours starts its runner, and the Sandbox still idle-stops (not checked: no workspace here).

## Key code

- `omnigent/server/managed_host_keepalive.py`: `refresh_host_proxy_bearer`, `ProxyBearerRenewal`
- `omnigent/server/routes/host_tunnel.py`: `_proxy_bearer_renewal_loop`
- `omnigent/server/routes/_sessions/helpers.py`: `_renew_host_proxy_bearer`
- `omnigent/host/connect.py`: `HostProxyBearerFrame`
- `omnigent/util/proxy_bearer.py`: `write_proxy_bearer`, `proxy_bearer_file_for`
- `omnigent/server/databricks_identity.py`: `resolve_databricks_token`
- `omnigent/server/scheduled/fire.py`: `RunnerStartFailed`

## Tests

- `tests/server/test_managed_host_keepalive.py`
- `tests/server/integration/test_session_host_launch.py::test_message_relaunch_renews_a_managed_hosts_proxy_bearer_first`
- `tests/host/test_connect.py::test_launch_waits_for_a_proxy_bearer_queued_before_it`
- `tests/server/test_databricks_sandbox_owner_identity.py::test_a_failed_refresh_that_is_not_a_rejection_keeps_a_still_valid_token`
- `tests/server/scheduled/test_fire.py::test_a_refused_launch_records_a_safe_reason`
- `tests/util/test_proxy_bearer.py`
