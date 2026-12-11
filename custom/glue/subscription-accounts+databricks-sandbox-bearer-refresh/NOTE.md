# subscription-accounts+databricks-sandbox-bearer-refresh

Joins: omnigent/host/connect.py, omnigent/host/frames.py

Both series add host frames, and insert at the same places in the host frame
protocol: `subscription-accounts` the `host.providers` frames (their
`HostFrameKind` members and the host's import of them),
`databricks-sandbox-bearer-refresh` the `host.proxy_bearer` frame and its
`proxy_bearer_refresh` capability. Neither uses the other. `subscription-accounts`
comes first so the host's import list stays sorted.
