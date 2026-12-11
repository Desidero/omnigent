# Databricks Sandbox runners started after the keepalive stops present an expired proxy bearer (401)

Template: Bug report

### Description

A Databricks Sandbox host behind the Databricks Apps OAuth proxy (`sandbox.databricks.proxy_bearer: true`) presents its owner's OAuth access token to the proxy. The launcher writes that token, which lasts about an hour, to `~/.omnigent/proxy-bearer` and rewrites it only on start, resume and `keep_alive`.

The managed keepalive (`omnigent/server/managed_host_keepalive.py`) calls `keep_alive` only while the session's runner reports `keep_warm` on its pongs, which stays true for `runner.idle_timeout_s` (one hour by default) after the last work; then the runner exits. The host's tunnel stays connected until the Sandbox's own idle timeout stops it, so for a while the server sees a connected host whose bearer has expired.

If an automation fires (or a user sends a message) in that window, the server asks the connected host for a runner (`_launch_runner_on_host`) without renewing the bearer. The new runner presents the expired bearer to the proxy, gets 401 and never connects; no runner means no keepalive to fix it. The run fails with `error_code: launch_failed` and the error `runner launch/dispatch failed`; the cause shows only in the server and host logs.

Separately, the in-sandbox git credential helper (`omnigent/git_credential_github.py`) and the Databricks credential broker command (`omnigent/host/databricks_credential.py`) send only `X-Omnigent-Host-Token`, without the proxy bearer, so the proxy turns them away in this setup.

Expected: a runner launched on a connected Databricks Sandbox host can reach the server however long the session has been idle, and when the owner's Databricks connection can no longer be refreshed, the launch says to reconnect instead of failing as a generic launch error.

### Steps to reproduce

1. Deploy Omnigent on Databricks Apps with the `databricks` sandbox provider and `proxy_bearer: true`, and a Sandbox `inactivity_timeout_s` longer than about 2 hours (or the workspace default).
2. Start a managed Databricks Sandbox session, send one message, and let it finish.
3. Create an automation that continues that session, scheduled more than `runner.idle_timeout_s` plus one token lifetime later (about 2 hours with the defaults).
4. When it fires, the run fails with `launch_failed`; the host log shows the new runner's tunnel upgrade refused with 401.

### Version

`upstream/main` at eba5bcc5ae

### OS

Linux (Databricks Sandbox)

### Harness

Not applicable

### Harness mode

Not applicable

### Platform or device

Other (Databricks Apps)

### Observed impact

Some users or sessions

### Authentication type

Databricks

### Proposed fix

- Before launching a runner on a managed host, resolve the owner's token (the owner-identity resolver already refreshes it within 15 minutes of expiry) and, if it changed since it was last delivered, deliver it ahead of the launch.
- While the host's tunnel is up, repeat that on a timer, runner or not, sending the bearer over the host tunnel (a new `host.proxy_bearer` frame, gated on a host capability) rather than running a command in the Sandbox, so the renewal does not count as Sandbox activity and an idle Sandbox still stops.
- If the owner's token has expired and its refresh is refused, back off and refuse the launch with the launcher's existing "Connect Databricks first" message.
- Have the git credential helper and the Databricks broker send the proxy bearer, read from the file per call.
- Record a specific, secret-free reason on an automation run whose runner didn't start.

This complements #11160, which would remove the launcher-written bearer once Databricks Sandbox provisions its own token; until then the bearer has to stay fresh.
