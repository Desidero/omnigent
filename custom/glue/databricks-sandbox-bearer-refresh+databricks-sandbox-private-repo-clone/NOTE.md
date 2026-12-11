# databricks-sandbox-bearer-refresh+databricks-sandbox-private-repo-clone

Behind the Databricks Apps OAuth proxy, requests from a Sandbox to the server
need the proxy bearer. `databricks-sandbox-bearer-refresh` makes git's
credential helper send it (`--proxy-bearer-file`) and the clone-credential probe
send it (`configure_clone_credentials` reads the bearer file the environment
names). `databricks-sandbox-private-repo-clone` records its own helper for the
launch-time clones, which calls `main` with explicit arguments, so the glue
patch adds `--proxy-bearer-file` there, from `proxy_bearer_file_for` and the
clone's environment, and requires `proxy_bearer_file_for` in the Sandbox's
omnigent before it uses the broker. The launcher already passes the bearer
variables to the wiring and the clones. Neither series uses the other.
