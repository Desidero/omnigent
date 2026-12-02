# Deploying Omnigent on Databricks Apps

This directory deploys the Omnigent server to
[Databricks Apps](https://docs.databricks.com/aws/en/dev-tools/databricks-apps/)
via [Databricks Asset Bundles](https://docs.databricks.com/aws/en/dev-tools/bundles/):

- **Lakebase** (managed PostgreSQL) — the database for every store.
- **UC Volumes** — the artifact store for agent bundles and executor
  storage snapshots.

> **Most Databricks users want the managed offering instead.**
> [Omnigent on Databricks](https://docs.databricks.com/aws/en/omnigent/)
> (Beta) runs the server for you, wired to workspace identity,
> Foundation Models, Unity Gateway, and MLflow Tracing out of the box.
> Enable the **Omnigent** preview in your workspace settings and follow
> the quickstart there. Use this directory only when you need to
> self-manage the deployment: the managed service is not in your region
> yet, or you need control it does not expose today (custom YAML
> policies, bring-your-own provider API keys, custom egress controls).

The orchestrator at `deploy.py` builds the wheels, generates an app
`pyproject.toml` + `uv.lock`, and then runs
`databricks bundle deploy` + `bundle run` against the bundle config
in `databricks.yml`. App config (Lakebase, UC volume) lives
declaratively in `databricks.yml` — adding or removing a resource is
a YAML edit, not a Python SDK call.

Runs unchanged from a laptop. Re-runnable; every step is idempotent.

## Prerequisites

1. A Databricks workspace with Databricks Apps, Lakebase, and UC
   Volumes enabled.
2. The [Databricks CLI](https://docs.databricks.com/aws/en/dev-tools/cli/install.md)
   installed and authenticated. Either a CLI profile
   (`DATABRICKS_CONFIG_PROFILE=<profile>`) or env-based auth
   (`DATABRICKS_HOST` + `DATABRICKS_CLIENT_ID` + `DATABRICKS_CLIENT_SECRET`).
3. The repo's local venv with the `databricks` extra:
   `uv sync --extra databricks` (use `uv`, not global pip).
4. Permissions to create or use:
   - a Lakebase project (one per app — do not share with other apps);
   - a UC volume whose parent catalog/schema can grant access to the
     app service principal;
   - (optional) Databricks secrets for LLM API keys.

Set your workspace URL in `databricks.yml` under
`targets.prod.workspace.host` (it ships as a `https://example.databricks.com`
placeholder; DAB reads `workspace.host` before resolving variables, so it
must be a literal). To leave the tracked file alone, set `host` in a
[deployment overlay](#deployment-overlay) instead.

## One-time bootstrap

### 1. Lakebase project (one per app — never share)

Reusing a shared autoscaling project causes the migrate-on-boot hook
to fail with "permission denied for table agents" because the tables
are owned by whoever ran migrations first. Always start fresh:

```python
from databricks.sdk import WorkspaceClient
from databricks.sdk.service.postgres import Project

wc = WorkspaceClient(profile="<your-profile>")
wc.postgres.create_project(project=Project(), project_id="omnigent")

branch = "projects/omnigent/branches/production"
endpoint = f"{branch}/endpoints/primary"

import time
for _ in range(120):
    ep = wc.postgres.get_endpoint(name=endpoint)
    if ep.status and ep.status.current_state == "ACTIVE":
        break
    time.sleep(5)
else:
    raise TimeoutError(endpoint)

database = next(iter(wc.postgres.list_databases(parent=branch)))
print("database resource path:", database.name)
```

### 2. UC Volumes

```sql
CREATE SCHEMA IF NOT EXISTS main.omnigent;
CREATE VOLUME IF NOT EXISTS main.omnigent.artifacts;
```

The `artifacts` volume is referenced declaratively in `databricks.yml`
(the app resource) via `--var volume_name=…`.

### 3. First deploy — creates the app and its service principal

Run the [Deploy](#deploy) command once. The first
`databricks bundle deploy` creates the app and provisions its service
principal (SP). This first pass will **not** pass its `/health` check
yet: the SP has no Lakebase schema grants, so the migrate-on-boot hook
fails with `permission denied for schema public`. That's expected —
the next step grants those privileges.

### 4. Grant the app SP Lakebase privileges

Now that the app (and its SP) exist, grant the SP the public schema
privileges Alembic needs, then re-run the deploy:

```bash
python deploy/databricks/grant_sp_perms.py \
    --app-name omnigent \
    --lakebase-endpoint projects/omnigent/branches/production/endpoints/primary \
    --database databricks_postgres \
    --profile <your-profile>
```

> [!NOTE]
> Lakebase uses two spellings for the same database. The **resource
> path** uses a hyphenated slug — `…/databases/databricks-postgres`
> (what `deploy.py --lakebase-database` and `databricks.yml` want) —
> while the underlying **PostgreSQL database name** uses an underscore,
> `databricks_postgres` (what `grant_sp_perms.py --database` and the
> app's `PGDATABASE` use). Pass each form where shown.

After this one-time grant, re-running the deploy boots the app cleanly
and `/health` returns 200. Subsequent redeploys are a single
`deploy.py` invocation.

## Deploy

```bash
uv run python deploy/databricks/deploy.py \
    --app-name omnigent \
    --profile <your-profile> \
    --lakebase-branch projects/omnigent/branches/production \
    --lakebase-database projects/omnigent/branches/production/databases/databricks-postgres \
    --volume-name main.omnigent.artifacts
```

The script builds wheels, archives the SPA as `dist/web-ui.tar.gz`, copies the
wheels and the UI archive's parts into `src/`, regenerates `src/pyproject.toml`
and `src/uv.lock`, runs `databricks bundle deploy --target prod`, runs
`databricks bundle run omnigent --target prod`, and polls `/health`
with backoff until 200. Use repeatable `--extension-wheel` arguments to install
prebuilt Omnigent extension wheels alongside the server; `--skip-web-ui`
remains API-only.

Databricks Apps rejects any single source file over 10 MB. The SPA is
therefore shipped outside the main wheel, as one archive split into numbered
`src/web-ui.tar.gz.part-NNN` files of at most 9 MiB each; `src/app.py` joins
and extracts them at startup and points the server at the extracted directory
via `OMNIGENT_WEB_UI_DIST`. Every source file is checked against the 10 MB
limit before upload. If a Python wheel still exceeds it, reduce the Python
payload; `--skip-web-ui` does not help, since the SPA is already outside the
wheel. The UI preview ships its package as a compressed archive instead
(`.github/ui-preview/preview_bundle.py`). uv lockfiles cannot point at UC
Volume wheel paths because `uv lock` validates path sources locally.

Re-running is safe — every step is idempotent.

Override release-feature defaults using the comma-separated deploy argument:
names enable, `-name` disables, and empty uses defaults. Reload the web app
after the redeploy:

```bash
--features usage_page,harness_install
```

The Canvas page is off by default; include `canvas` in `--features` for the
apps that should show it.

`deploy.py` hands the list to the bundle as the `BUNDLE_VAR_features`
environment variable rather than as a `--var` pair, because the Databricks CLI
splits `--var` values on commas. Set it the same way when you run
`databricks bundle` by hand.

See [`designs/FEATURE_FLAGS.md`](../../designs/FEATURE_FLAGS.md) for the current
inventory and rollback procedure. Runner overrides such as `-claude_osc_status`
also need to be set on separately running hosts; restart their host/runners
and launch fresh terminals.

> [!TIP]
> The generated app lock defaults to public PyPI. To use a private index or
> proxy, set `UV_INDEX_URL` before running `deploy.py`. Databricks Apps
> [supports private repositories](https://docs.databricks.com/aws/en/dev-tools/databricks-apps/dependencies#install-from-private-repositories);
> configure the matching index in the app build environment (for example,
> `UV_INDEX_URL` in `src/app.yaml`, using `valueFrom` for secret-backed values).
> The index and artifact URLs must be reachable there, with any required
> credentials provided through Databricks secrets. The local setting only
> controls lock generation; it does not configure the app's build environment.
>
> Lock generation ignores uv config files and competing index variables
> (`UV_INDEX`, `UV_DEFAULT_INDEX`, `UV_EXTRA_INDEX_URL`, `UV_FIND_LINKS`,
> `UV_CONFIG_FILE`, `UV_NO_CONFIG`) so a machine-only mirror cannot override
> the selected index. If your shell exports `UV_INDEX_URL` for local use only,
> unset it for deployment to use public PyPI. Non-index settings in config
> files are also ignored; supply TLS/timeout settings through environment
> variables such as `UV_NATIVE_TLS`, `SSL_CERT_FILE`, or `UV_HTTP_TIMEOUT`.

## Smoke check

`deploy.py` polls `/health` automatically. To check other endpoints:

```bash
TOKEN="$(databricks auth token <your-profile> --output json \
    | python -c 'import json, sys; print(json.load(sys.stdin)["access_token"])')"

curl --http1.1 -fsS \
    -H "Authorization: Bearer ${TOKEN}" \
    https://<app>.databricksapps.com/health
```

## How it works

### Authentication

The app runs as a Databricks service principal. Credentials are
managed automatically:

- **Lakebase** — OAuth tokens generated via
  `WorkspaceClient.postgres.generate_database_credential()`, injected
  into every new SQLAlchemy connection via a class-level
  `do_connect` event hook in `src/app.py`.
- **UC Volumes** — Workspace credentials used by the Databricks SDK
  (ambient in Apps).
- **TUI / API access** — Browser-based OAuth using the
  `databricks-cli` OIDC client with PKCE.

The Databricks Apps proxy injects `X-Forwarded-Email` on every
request, so the app pins `OMNIGENT_AUTH_PROVIDER=header` (see
`src/app.py`).

> [!IMPORTANT]
> Header auth trusts the `X-Forwarded-Email` header verbatim. This is
> safe **only** because the Databricks Apps platform terminates auth at
> its proxy, strips any client-supplied copy of the header, and the app
> port is never reachable except through that proxy. Don't expose the
> app process directly (e.g. a port forward or alternate ingress that
> bypasses the proxy): a caller who can set the header themselves could
> then impersonate any user. If you front the app with anything other
> than the standard Apps proxy, ensure it sanitizes the header too.

### Token lifecycle

Lakebase OAuth tokens expire after 60 minutes. The SQLAlchemy
connection pool recycles connections every 5 minutes by default
(configurable via `AP_POOL_RECYCLE_SECONDS`), ensuring fresh tokens
on new connections.

### Storage

| Component | Backend | Purpose |
|---|---|---|
| Agent specs, tasks, conversations | Lakebase (PostgreSQL) | Durable metadata |
| Agent bundles, executor snapshots | UC Volumes | Binary blob storage |
| Spaces (files and metadata) | UC Volumes (`spaces/` folder of the artifact volume) | Space files, coordinated by Lakebase advisory locks |
| DBOS workflow state | Lakebase (same DB) | Workflow recovery |
| Executor working dirs | Local ephemeral disk | Cache (restored from UC Volumes) |

Spaces keep their files in a dedicated `spaces/` folder of the artifact
volume (agent bundles are content-addressed keys, so they never collide with
it) and coordinate through transaction-scoped advisory locks on the same
Lakebase the app already uses — every app instance serving one volume root
must share that one database. This is the interim store for App deployments;
a database-backed store may replace it. With the `spaces` feature off the
store does no volume or database I/O: the routes answer 404 per request and
the store's cleanup, which reads the flag live, waits until the feature is
on. Include `spaces` in `--features` for the apps that should serve them, as
with `canvas` above.

#### Moving spaces from the database store

An app built from a release that kept spaces in its Lakebase database (tables
in the schema `omx_spaces`) serves them from the volume once it runs this
store, and no longer reads those tables. `omnigent debug
copy-spaces-to-volume` copies them over: every live space with its ID, owner,
name and creation time, its files, and each user's own space files (drafts,
pins, per-space folders). Deleted spaces, directories and files are not
copied. It only reads `omx_spaces` and only adds to the volume, create-only,
so anything already in the volume is skipped and never overwritten; a space ID
the volume holds for another owner is reported, not copied into.

It is an offline migration: run it as one process, with nothing writing
`omx_spaces` and nothing serving the volume. Before every run, stop each app or
server still on the release that kept spaces in the database (the copy reads
each scope in several transactions and would miss a write that lands
meanwhile), and don't let the upgraded app serve until the copy has succeeded:
deletions made in the upgraded app before or during the copy can be undone by
it, and an account deleted there in between gets its spaces back (delete it
again). If the app runs more than one instance, run the copy from a
workstation with the app stopped instead of inside the app.

Under `.copied-from-database/` in the volume's `spaces/` folder it marks each
space or user scope `started` once its first write is in and `done` once it is
copied whole. A later run skips done scopes, and started ones deleted in the
volume since, and a user scope deleted in the volume before its copy began, so
a whole space or user scope deleted there is not brought back. Files and
folders deleted inside a scope whose copy had not finished are copied again. A
run that stops part-way is safe to repeat. It prints how many spaces, user
scopes, files and directories it copied or skipped and lists each item it could
not copy, then exits 1 (run it again to retry them). With `--dry-run` it writes
nothing and counts what the scopes not yet marked done hold in the database,
some of which may already be in the volume.

Caveats:

- An error that repeats unchanged on every run keeps the command exiting 1 and
  its scope unmarked: a name the volume store reserves (`.p`, `.ptr`, or a
  name ending `.g<digits>`), a space ID another owner holds in the volume, an
  incomplete file in the database, or a root that isn't a user key. When only
  such errors are left, decide whether to leave those items in `omx_spaces`
  only; once you accept that, the copy is finished and the app can serve with
  its original command.
- "A retired directory is still clearing; try again" means a folder deleted in
  the volume still occupies that path. The copy doesn't clear it, and only the
  serving app's cleanup does, so it can appear only if the upgraded app served
  before the copy. Treat it like the errors above: leave that item in
  `omx_spaces` only, or accept that letting the app serve to clear it can undo
  deletions as described above, then run the copy again.
- Progress of a deleted account's pending space cleanup is not copied; that
  cleanup starts over in the volume.
- Each file costs several Files API calls (about 200 ms each), so many spaces
  take minutes.

The app's own identity can read `omx_spaces` and write the volume, so the
simplest way is to run it in the app's environment, as the upgraded build's
first start. For a dry run first, deploy the upgraded build with this command
in `src/app.yaml`; it runs the dry run and then idles without serving, so read
its counts in the app's log (the platform may report the app as unhealthy,
since it never listens on its port; that is expected):

```yaml
command: ["sh", "-c", "python -m omnigent debug copy-spaces-to-volume --app-env --dry-run; exec sleep infinity"]
```

Then copy, deploying with:

```yaml
command: ["sh", "-c", "python -m omnigent debug copy-spaces-to-volume --app-env && exec opentelemetry-instrument python app.py"]
```

The server starts only once the copy has succeeded; if it reports errors the
app does not start, and the log names them. Fix the cause, then deploy again:
the copy resumes. The copy delays start-up for as long as it runs, which can
exceed the platform's start-up window for a large set of spaces; a restart
resumes it. Once it has succeeded, deploy again with the original command.
`--app-env` reads `PGHOST`, `PGPORT`, `PGUSER`, `PGDATABASE`, `PGSSLMODE`,
`AP_LAKEBASE_ENDPOINT` and `AP_ARTIFACT_VOLUME_PATH`, mints Lakebase tokens as
`src/app.py` does, and copies into `dbfs:$AP_ARTIFACT_VOLUME_PATH/spaces`.

From a workstation, with workspace auth for the SDK (for example
`DATABRICKS_CONFIG_PROFILE`), a Lakebase role that can read the `omx_spaces`
tables, and write access to the volume:

```bash
omnigent debug copy-spaces-to-volume \
  --database-url 'postgresql+psycopg://<your Lakebase role>@<PGHOST>:5432/<PGDATABASE>?sslmode=require' \
  --lakebase-endpoint projects/<project>/branches/<branch>/endpoints/<endpoint> \
  --volume-root dbfs:/Volumes/<catalog>/<schema>/<volume>/spaces \
  --dry-run   # drop it to copy
```

Use the app's own database: the store's advisory locks are per database.
Without `--lakebase-endpoint`, put a password in the URL instead; the command
shows only the database's host and name. The tables are left as they were, so
redeploying a release that kept spaces in the database serves them again;
spaces made since in the volume are not in them.

Known limitations of the interim store: cleanup of a deleted tree runs in
bounded steps piggybacked on committed writes, so a large tree takes a while
to disappear physically after it is already gone logically (a cleanup note
the store cannot validate moves to `.trash-kept/` in the volume, bytes intact,
for an operator to inspect); each uncached
store operation costs a Files API round trip (roughly 200 ms); and a writer
can wait up to 5 s for each lock a deletion holds on its path. A rule-index rebuild retires a
fixed window of four older generations by number, so its work never grows
with the index; generations further below and pre-generation folders are not
cleaned on rebuild — lookups never read them, and the space's deletion
removes the whole index.

Measured on a deployed App, an uncached deep read pays one probe wave (about
95 ms) before its call, and a cold owner's `data.v1.list` about one call per
entry. A directory listing costs the same whatever page it asks for: the
store reads the whole directory, 1,000 entries per call and at most 50,000,
and once a directory in that space or user folder has been deleted, it
also reads one pointer per child directory and two per path segment, eight
calls at a time, repeating once if a deletion lands during the read. A
collection of 1,000 records then takes about 125 rounds of calls per listing.
The document layer's capacity probes (64 create-only slot reads per record)
make a write request take 15–40 s end to end; that cost sits above this store.

With `spaces` on, the store opens its own lazy pool of at most 16 Lakebase
connections per app instance, with no overflow, beside the app's own pool, so
R replicas hold at most 16 × R of them; the server closes it at shutdown. A record create makes about 76 short
lock statements (each file or directory operation inside it takes its locks
in a savepoint and releases them when it ends) and keeps one connection for
its whole write, about 320 Files API calls. Concurrent writes, not request
rate, set that occupancy: an instance serves up to 16 writes at once, and a
further one waits up to 15 s for a connection, then answers busy.

Writers hold their path's locks shared and deletions hold them exclusive;
each file or directory operation releases its locks when it ends, and a
record write keeps only its record lock throughout. A wait past 5 s on any
one lock answers a retryable 503 with `Retry-After: 1`; PostgreSQL times each
lock separately, so a request blocked on several path segments in turn can
wait 5 s for each. Reads take no locks: a deletion
commits by creating a generation marker, which every read consults first.
Advisory locks are not a fence: if a lock session drops mid-operation (a
database failover, say), its locks release while that operation's Files API
calls continue, so another writer or a deletion can briefly overlap it and
that operation's outcome is not guaranteed. Generation pointers are
fenced against this: a deletion commits by creating the next generation's
marker, never overwriting one, and the highest marker is live, so a deletion
whose session dropped mid-way can collide with a newer marker or add a lower
one, but never roll a directory back to an older generation. Two files are
overwritten in place and are not fenced. A rename whose session drops between
reading a space's `space.json` and overwriting it can write it back after
another replica's delete of that space committed; the space then answers a
direct lookup again but is missing from its owner's list, and its cleanup may
stop. A segment retirement whose session drops can write back an owner
index's `head.json` older than another replica's rollover, hiding that
owner's spaces in newer segments from their list. This interim store accepts
both windows; closing them needs a durable deletion record that every read
checks and a head that only moves forward. A session that fails to close is
logged.

## Configuration reference

Environment variables read by `src/app.py`:

| Variable | Source | Description |
|---|---|---|
| `PGHOST` | Databricks runtime | Lakebase hostname |
| `PGPORT` | Databricks runtime | Lakebase port (default 5432) |
| `PGDATABASE` | Databricks runtime | Lakebase database name |
| `PGUSER` | Databricks runtime | Lakebase user (service principal) |
| `PGSSLMODE` | Databricks runtime | SSL mode (default `require`) |
| `AP_LAKEBASE_ENDPOINT` | app resource `valueFrom: postgres` | Lakebase endpoint for token generation |
| `AP_ARTIFACT_VOLUME_PATH` | app resource `valueFrom: artifact_volume` | UC Volume path for artifacts |
| `DATABRICKS_APP_PORT` | Databricks runtime | App port (default 8000) |
| `AP_POOL_RECYCLE_SECONDS` | Optional | Connection pool recycle interval (default 300) |
| `OMNIGENT_CONFIG` | Optional | Path to a server config YAML. Its `sandbox:` section enables managed sandbox hosts (`host_type: "managed"`), parsed exactly as `omnigent server` parses it; a malformed section fails startup. Branding and title keys are read from the same file. The keys this entry point honours are listed under [Server config](#server-config). |
| `OMNIGENT_MCP_REGISTRY` | Optional | Path to the MCP service catalog ([MCP registry](#mcp-registry)). |
| `OMNIGENT_FEATURES` | `--features` | Release-feature overrides. |
| `OMNIGENT_SHARING_MODE`, `OMNIGENT_PUBLIC_SHARING` | Optional | Sharing defaults ([Sharing](#sharing)). |
| `OMNIGENT_DATABRICKS_CLIENT_ID`, `OMNIGENT_DATABRICKS_CLIENT_SECRET`, `OMNIGENT_DATABRICKS_REDIRECT_URI` | Optional | The per-user Databricks account connection ([Server-managed Databricks Sandboxes](#server-managed-databricks-sandboxes)). |
| `OMNIGENT_CREDENTIAL_KMS_KEY_ID`, `OMNIGENT_CREDENTIAL_KMS_UC_SERVICE_CREDENTIAL`, `AWS_DEFAULT_REGION` | Optional | The credential store's KMS key, and the Unity Catalog service credential the app reaches it with. |

Optional variables are set with a [deployment overlay](#deployment-overlay).

## Multi-app safety — one bundle, many apps

The same bundle directory can deploy many apps (one per `--app-name`).
Terraform can only delete or replace what is tracked in the state it
loads, so the blast radius of a deploy is exactly that state file.

- **Remote state is per app.** `targets.<t>.workspace.root_path` ends
  in `${var.app_name}`, so `--app-name X` reads and writes state only
  under `.bundle/omnigent/X`. A deploy of X cannot mutate app Y.
- **The app resource's `name` is `${var.app_name}`.** If the loaded
  state tracks app X but you pass `app_name=Y`, terraform sees a name
  change and plans a **destroy of X + create of Y**. Never bind the
  bundle resource to one app and then deploy with a different
  `--app-name`.
- The **local** cache at `deploy/databricks/.databricks/bundle/<target>/`
  is per-*target*. Before deploying a *different* app on a target
  you've used before, drop it: `rm -rf deploy/databricks/.databricks/bundle/<target>`
  (it's only a cache; the per-app remote state is the source of truth).

If a `bundle deploy` plan ever shows a delete or replace of a
`databricks_app`, abort and re-check the bind and `--app-name` —
routine redeploys only ever update in place.

## Common deploy modes

```bash
# Iterate without rebuilding wheels (reuses dist/; useful when you only
# changed app.py / app.yaml). Skips the clean-tree check.
uv run python deploy/databricks/deploy.py --skip-build --allow-dirty ...

# API-only deploy (drops the SPA from the main wheel).
uv run python deploy/databricks/deploy.py --skip-web-ui ...

# No-OpenTelemetry deploy: runs `python app.py` instead of under
# opentelemetry-instrument, drops OTEL_TRACES_SAMPLER, and drops the platform
# telemetry_export_destinations. Use for workspaces with no OTel collector /
# UC OTel tables -- otherwise every span export fails DEADLINE_EXCEEDED to
# localhost:4317. Selects the `prod-no-otel` DAB target (same workspace/state
# as `prod`).
uv run python deploy/databricks/deploy.py --no-otel ...
```

> [!NOTE]
> `--no-otel` auto-switches the default `--target prod` to `prod-no-otel`.
> If you deploy to a custom `--target`, add the OTel-off variable overrides
> (`app_command`, `app_env`, `otel_export_destinations`) to that target too
> — see the `prod-no-otel` block in `databricks.yml` for the template. The
> deploy warns when `--no-otel` is paired with a target that lacks those
> overrides, since OTel then stays on.

## Deployment overlay

A deployment has a handful of values that are its own and cannot be committed:
the workspace host, extra `omnigent` extras, env vars for the app, secrets, and
config files that must sit beside `app.py`. Keep them in one untracked YAML file
and pass it with `--overlay`, instead of editing `databricks.yml`, `deploy.py`
or `src/`:

```bash
uv run python deploy/databricks/deploy.py \
    --overlay deploy/databricks/deploy.local.yml ...
```

```yaml
# deploy/databricks/deploy.local.yml
host: https://<workspace-host>
extras: [kms]
env:
  OMNIGENT_CONFIG: server-config.yml
  OMNIGENT_SHARING_MODE: read_only
  OMNIGENT_PUBLIC_SHARING: "off"
secret_env:
  OMNIGENT_DATABRICKS_CLIENT_SECRET:
    scope: <secret-scope>
    key: <secret-key>
files:
  server-config.yml: server-config.local.yml
```

| Key | What it does |
|---|---|
| `host` | The workspace URL the deploy targets, in place of the placeholder in `databricks.yml`. |
| `extras` | Extras of `omnigent` installed in the app besides `databricks` and `tracing`, e.g. `kms` for the AWS KMS credential store. Each must be an extra the package declares. |
| `env` | App env vars, name to value, added after the ones the target already sets. Values are strings: quote `on`/`off`, `yes`/`no` and numbers. |
| `secret_env` | App env vars whose value comes from a secret scope: `scope` and `key`, plus an optional `resource` (the app resource's name; default: the variable name in lower case). Each adds an app `secret` resource with `READ` permission and an env entry that reads it. |
| `files` | Files copied into the app source: the name in `src/`, then the source path, relative to the overlay file. |

All five keys are optional, and any other key is an error.

**How it is applied.** The overlay is read and checked before the build starts.

- `extras` go into the generated `src/pyproject.toml`.
- For `host`, `env` and `secret_env`, `deploy.py` writes
  `overlay.generated.yml` beside `databricks.yml`, which includes it. It defines
  a target named `<target>-overlay`: a copy of the selected target (`prod`, or
  `prod-no-otel` with `--no-otel`) with your host, the target's env list
  followed by yours, and your secret resources. The deploy then binds, deploys
  and runs that target. It keeps the base target's `root_path`, so it works on
  the same deployment state. Verified on an existing deployment:
  `databricks bundle validate -t prod-overlay` shows the secret resources
  merged with the target's own (`postgres`, `artifact_volume`), and the deploy
  reuses the existing app and its state ("already bound") rather than
  creating new ones. The file is rewritten on every overlay deploy and
  removed by a deploy without one; an overlay with only `extras` or `files`
  deploys the selected target as it is.
- `files` are copied into `src/` after the dependency files are generated, are
  uploaded with the rest of the app source, and are removed again when
  `deploy.py` exits.

**Rules.**

- `env` and `secret_env` cannot name a variable the target already sets
  (`AP_LAKEBASE_ENDPOINT`, `AP_ARTIFACT_VOLUME_PATH`, `OMNIGENT_FEATURES`, and
  `OTEL_TRACES_SAMPLER` on `prod`); the feature list stays with `--features`.
  A name cannot be in both.
- A variable whose name ends in `_SECRET`, `_TOKEN`, `_PASSWORD` or `_API_KEY`
  is refused under `env`, because a plain value is readable in the bundle and
  in the app's settings; put it under `secret_env`.
- A file's name in `src/` is a plain file name. It cannot be one `deploy.py`
  writes itself (`pyproject.toml`, `uv.lock`, the wheels, the web UI archive),
  cannot already exist in `src/`, and cannot match a `.gitignore` pattern,
  because `bundle deploy` does not upload gitignored files. A source over the
  10 MB per-file cap is refused.
- Values are never printed: the deploy log names the variables only.
  `overlay.generated.yml` holds the plain `env` values, so it is gitignored and
  not uploaded.

`.gitignore` covers `deploy/databricks/*.local.yml`, so an overlay kept there,
and config files named like `server-config.local.yml` beside it, do not show
up as uncommitted changes. An `env` value is written into the bundle as it
is, so the Databricks CLI reads `${...}` inside it as a bundle substitution.

## Configuring the app

A deployed app is configured through its env vars and the files beside
`app.py`. A [deployment overlay](#deployment-overlay) supplies both, so nothing
here needs an edit to a tracked file. An overlay for an app with managed
sandboxes, the per-user Databricks connection and an MCP registry:

```yaml
# deploy/databricks/deploy.local.yml
host: https://<workspace-host>
extras: [kms]
env:
  OMNIGENT_CONFIG: server-config.yml
  OMNIGENT_MCP_REGISTRY: mcp-registry.yml
  OMNIGENT_DATABRICKS_CLIENT_ID: <oauth-client-id>
  OMNIGENT_DATABRICKS_REDIRECT_URI: https://<app-url>/v1/connections/databricks/callback
  OMNIGENT_CREDENTIAL_KMS_KEY_ID: <kms-key-arn>
  OMNIGENT_CREDENTIAL_KMS_UC_SERVICE_CREDENTIAL: <service-credential-name>
  AWS_DEFAULT_REGION: <aws-region>
  OMNIGENT_SHARING_MODE: read_only
  OMNIGENT_PUBLIC_SHARING: "off"
secret_env:
  OMNIGENT_DATABRICKS_CLIENT_SECRET:
    scope: <secret-scope>
    key: <secret-key>
files:
  server-config.yml: server-config.local.yml
  mcp-registry.yml: mcp-registry.local.yml
```

### Server config

`OMNIGENT_CONFIG` names a server config YAML; ship the file with the overlay's
`files` and set the variable to its name. A relative path resolves against the
directory the app is started in, the one `python app.py` runs from.

A missing, unreadable or malformed file does not stop the app: it logs
`server config <path> unreadable/invalid: … — falling back to env` and runs
with defaults. After a deploy, look for `loaded server config from <path>` in
the app's logs.

The Apps entry point honours these keys:

| Key | Use |
|---|---|
| `sandbox` | Managed sandbox hosts ([below](#server-managed-databricks-sandboxes)). A malformed section fails startup. |
| `llm` | The server-side model, used by policies and by the built-in routing judge. |
| `routing` | [Smart routing](#smart-routing). |
| `policies`, `policy_modules` | Default policies and the modules that provide policy code. |
| `execution_timeout` | Maximum wall-clock seconds for an agent loop (default 7200). |
| `native_hook_allow_cache_seconds` | Seconds a native policy hook's allow decision is cached; unset keeps every hook a server round trip. |
| `branding`, `default_agent_name`, `restrict_to_agent_names`, `session_title_instructions` | The web UI's branding, the New Chat picker and session titles. |
| `automation_trigger_poll_minutes`, `scheduled_task_scheduler`, `recovery_prompt`, `filesystem_attachment_allowed_extensions`, `debug_router_modules` | Passed to the server as for `omnigent server`. |
| `admins` | The first admins, by the email the Apps proxy sends in `X-Forwarded-Email`. Each is admin from their first page load; make everyone else admin under Settings > Members ([Admins](../../docs/admins.md)). |
| `allowed_domains` | Passed to the server, but only OIDC sign-in reads it, so it has no effect behind the Apps proxy. |

Not honoured here, although the Docker entry point reads them from the same
file: `database_uri`, `artifact_location`, `artifact_store_uri`, `host` and
`port` (an app takes those from its Lakebase and volume resources and from
`DATABRICKS_APP_PORT`).

An app's `~/.omnigent` does not survive a redeploy, so the `<data_dir>/admins`
file is no place for its admins: list the first ones under `admins:` and keep
the rest in the database through the Members page. A user appears there once
they have opened the app.

### Smart routing

Smart routing is off on an app until the server config says how to route.
Without a `routing:` block, the server builds the workspace router only when
it finds a `kind: databricks` provider with a CLI `profile`, which an app does
not have; and it builds the built-in judge only from an `llm:` block. With
neither, `GET /v1/info` reports `smart_routing_enabled: false`.

To route through the workspace's Unity Gateway:

```yaml
routing:
  provider: external
  base_url: https://<workspace-host>/ai-gateway/routing/v1
  router_name: task_v3
```

`router_name` picks the router version. Unset, it is `task_v1`, which picks
only from a fixed menu of older models; `task_v3` picks among the current
models offered. The workspace has no API that lists router versions, so set
`routing.router_name` to pin the version you have tested, or to move ahead
when a newer one is available.

- **Who calls the router.** With no `api_key` or `profile` in the block, the
  server authenticates with the ambient Databricks SDK credentials, which on an
  app are the app's service principal, not the user. It attaches them only
  when the router's host is the ambient workspace host, so a `base_url`
  elsewhere gets no workspace token.
- **What is sent.** Each routing request carries up to the first 4,000
  characters of the prompt and the candidate models.
- **The router's own model.** The router makes its own model call;
  `routing.selection_model` pins the model it uses, and `routing.menus`
  replaces the candidate menu the router requires.
- **The built-in judge.** An `llm:` block adds a second router, which serves
  harnesses whose inference does not run through the workspace gateway.
  `GET /v1/info` reports which of the two can answer in
  `smart_routing_sources` (`external` and `oss`).
- **The Smart Routing choice on the New Chat page** needs the external router,
  both native wrapper agents (Claude and Codex) registered, both CLIs ready on
  the selected host, and both running through the workspace gateway.
- **Off.** `routing: {provider: none}` builds neither router.

Verified on one deployment: the app's service principal may call the routing
API, and sub-agents routed through it run end to end.

### MCP registry

`OMNIGENT_MCP_REGISTRY` names the YAML catalog of MCP services the server
offers; there is no other way to supply it. Ship it with the overlay's `files`.
The format is in
[`examples/mcp-registry/README.md`](../../examples/mcp-registry/README.md#administrator-configuration).
An invalid catalog fails startup.

- `auth: databricks` calls the service with the user's own Databricks account
  connection, so it needs that connection configured (below).
- `tools` is required and is an allowlist of exact tool names, unless the
  registry in your build supports patterns (the format reference above says
  so if it does). With exact names, generate it from each endpoint's tool list
  and regenerate it when a service changes.

Reported by one deployment and not verifiable from this repository: managed MCP
URLs are `/api/2.0/mcp/functions/<catalog>/<schema>` for Unity Catalog
functions and `/ai-gateway/mcp-services/<catalog>.<schema>.<name>` for Unity
Gateway MCP services.

### Sharing

Two env vars set the sharing defaults, and neither is specific to Databricks:

- `OMNIGENT_SHARING_MODE`: `on` (default), `read_only`,
  `restricted_read_only` or `off`. It limits the grants people can create on
  their sessions.
- `OMNIGENT_PUBLIC_SHARING`: `off` stops anyone-with-the-link access; the
  default is on.

A session's agent runs as the session's owner, and with `proxy_bearer` the
sandbox holds the owner's Databricks token. For a multi-user deployment, start
from `read_only` and public sharing off unless letting collaborators drive each
other's sessions is a deliberate choice.

### Sessions need a host

The app's entry point starts the server only; sessions run on hosts. Either
configure managed sandboxes (below), or have each user attach a machine with
`omnigent host https://<app-url>`.

### Factory and inbound webhooks

**Factory.** Factory is off by default. Add `factory` to `--features` (for
example `deploy.py --features factory`); it reaches the app as
`OMNIGENT_FEATURES` through the bundle variable `features`. Its tables come
with the migrations the entry point runs at start, so there is no separate
step. The flag only makes Factory available: each project's owner then turns it
on for that project, which creates the project's Lead, and a project without a
Lead stays off. Linking a project to Slack channels only stores the link for
now; nothing is posted to Slack or relayed from it.

**Inbound webhooks.** Every request to an App goes through the Apps
authentication proxy, so a third party's webhook, such as Slack's Events API,
cannot be assumed to reach the app. Use a connection the integration opens
itself, or polling: the bundled Slack bot (`integrations/slack`) uses Socket
Mode, and the Slack and GitHub automation triggers poll
([AUTOMATIONS.md](../../docs/AUTOMATIONS.md)).

### Telemetry

The `prod` target runs the app under `opentelemetry-instrument` and has the
platform write logs, metrics and spans to `<schema>.otel_logs`,
`<schema>.otel_metrics` and `<schema>.otel_spans`; `--otel-table-schema`
chooses the schema (default `main.omnigent_logs`). The export API rejects
tables in default storage, so the workspace needs a custom storage location;
otherwise deploy with `--no-otel`. What the spans carry, and the variables that
add content or user attribution, are in
[`docs/databricks.md`](../../docs/databricks.md#4-mlflow-tracing-in-unity-catalog).

Reported by one deployment and not verified here: a catalog bound read-only to
the workspace also fails the export, so pick a schema the workspace can write.

### Deploy notes

- **uv.** The repo's `uv.toml` requires uv 0.13.4 or newer.
- **`--allow-dirty`.** The deploy refuses to run unless the tree is clean and
  `HEAD` is `origin/main`. Deploying a release tag or a branch therefore needs
  `--allow-dirty`, and so does a tree that still holds the untracked wheels a
  previous deploy left in `src/`. The overlay and its `*.local.yml` files are
  gitignored and do not count.
- **Wheels.** `deploy.py` builds its own wheels with the web UI kept outside
  them. Wheels built with the web UI inside, as for other install paths, are
  over the 10 MB per-file cap and cannot be reused with `--skip-build`.
- **Schemas of their own.** The app's database resource is
  `CAN_CONNECT_AND_CREATE`, which gives the app's role `CREATE` on the
  database, so a feature that keeps its tables in a schema of its own creates
  it on first use; `grant_sp_perms.py` covers `public` only and is not needed
  for it. Verified on one deployment.
- **`--compute-size`.** `deploy.py` resizes an existing app before
  `bundle deploy`, and the bundle itself does not declare a size. One
  deployment reports that the resize is logged on every deploy and the app
  stays at its previous size. Not verified or fixed here; check the app's size
  in the workspace after a deploy.

## Server-managed Databricks Sandboxes

The `databricks` sandbox provider runs managed sessions (`host_type: "managed"`, or
the Web UI's New Sandbox option) in [Databricks
Sandbox](https://docs.databricks.com/aws/en/compute/serverless/sandbox) over the
workspace REST API. The Sandbox preview must be enabled in the workspace.

Each Sandbox is created and driven by the user who started the session, with the
token they connected under **Settings → Connections → Databricks** (a Databricks
account connection). The token inside the Sandbox and its proxy bearer are that
user's, and the server's own identity is never used: a user who has not connected
is refused with a "Connect Databricks first" message and no Sandbox is created.
The New session host menu shows the option disabled, with a row that opens the
connect page, until the user has connected; `GET /v1/info` tells the web which
connection the provider needs in `sandbox_provider_owner_connections`. That is a
hint only: the launch is still refused on the server, for every way of starting one.
Code running in a Sandbox, including the agent, can read that token and act in
the workspace as its owner.

```yaml
sandbox:
  provider: databricks
  server_url: https://your-host        # public URL the Sandbox host dials back to
  databricks:
    workspace_host: https://<workspace>.cloud.databricks.com   # required
    proxy_bearer: true                 # only behind the Databricks Apps OAuth proxy
    inactivity_timeout_s: 3600         # optional idle stop; resumed on the next turn
    sandbox_id_prefix: omnigent        # optional
    image_uri: containers.example_catalog.example_schema.host_image:7  # optional
    bootstrap_command: uv tool install omnigent==<server version>   # optional
  # host_config: …                     # optional; the in-sandbox ~/.omnigent/config.yaml
```

These six are all the keys `sandbox.databricks` takes; any other key fails
startup. `bootstrap_command` runs in the Sandbox before every host start (the
first launch and every resume), which makes it the way to pin Sandboxes to the
server's build. `inactivity_timeout_s` must be at least twice the keepalive
interval. `sandbox.host_config` is written into the Sandbox as its host
config before the host starts; its `providers` and `inference.harnesses`
sections bind harnesses to a model provider
([MANAGED_SANDBOX_MODEL_SELECTION.md](../../designs/MANAGED_SANDBOX_MODEL_SELECTION.md)).

`workspace_host` is the workspace Sandboxes run in; a user connected to any other
workspace is refused, so their existing Sandboxes are never lost track of. With `proxy_bearer: true`,
the Sandbox's `omnigent` must include proxy-bearer support, so pin it with a
`bootstrap_command` (e.g. `uv tool install omnigent==<server version>`) if the
image's built-in copy is older than the server.

**Custom images.** `image_uri` selects a versioned Unity Catalog container image.
Bake the required Omnigent version and host dependencies into that image to avoid
installing them at every start. Omit `bootstrap_command` to run its baked
`omnigent`; an explicitly configured bootstrap command still runs on initial
launch and resume. Omitting `image_uri` keeps the default sandbox image.

**CLI bootstrap and files.** With `omnigent[databricks]` installed, run
`omnigent sandbox create --provider databricks --server https://server.example.com`
from an Omnigent checkout to build and upload its wheels through the native
sandbox Files API, then install them with the image's `uv` into a user-owned
tool environment. This requires `databricks-sdk[sandbox]>=0.159`. The CLI uses
your local Databricks SDK authentication (including `DATABRICKS_CONFIG_PROFILE`);
when the server identifies a Databricks workspace, it must match the workspace
in your local SDK configuration. The CLI refuses a mismatch rather than
redirecting your credentials to a different workspace.
`--sandbox-id <id>` attaches to an existing sandbox and resumes it if stopped.
Then run `omnigent sandbox connect --provider databricks --sandbox-id <id>
--server https://server.example.com` to start its host.

The CLI test builds real wheels and uploads them to a local simulation of the
Sandbox API. The build may access a package index. A separate shell test uses
a stand-in for `uv`. These tests do not verify live provisioning, package
installation in a sandbox, or a host connection to a running server.

Local SDK authentication is restricted to the CLI launcher: server-managed
sessions still require their owner's connected credential and never fall back
to the server identity. Port forwarding and the CLI's in-sandbox App OAuth login
remain unavailable, so the CLI automatically skips that login. Use a server
that does not require it. Native sandbox OAuth credentials and Databricks Apps
OBO integration are not enabled by this provider.

**Databricks account connection.** The server needs an account-level [custom OAuth
app integration](https://docs.databricks.com/aws/en/integrations/enable-disable-oauth)
with the redirect URL `<server_url>/v1/connections/databricks/callback` and the
scopes `all-apis offline_access` (see
[DATABRICKS_CONNECT.md](../../designs/DATABRICKS_CONNECT.md); it still shows an
older `/v1/integrations/…` callback path, and the route in the code is the one
above). Set its client id and
secret in `OMNIGENT_DATABRICKS_CLIENT_ID` and `OMNIGENT_DATABRICKS_CLIENT_SECRET`,
and a credential-store key (`OMNIGENT_CREDENTIAL_KMS_KEY_ID` or
`OMNIGENT_CREDENTIAL_VAULT_KEY`) to encrypt the stored tokens. The Apps entry
point (`src/app.py`), `omnigent server`, and the Docker entry point all read these.

The server also needs the redirect URL itself: set
`OMNIGENT_DATABRICKS_REDIRECT_URI`, or `OMNIGENT_DOMAIN` to derive it. Without
the client id, the secret and one of those two, the connection is off. The
integration needs a client secret, which belongs in a secret scope: name it
under the overlay's `secret_env` rather than `env`. There is no local-key
credential store: without a KMS or Vault key the entry point logs that the
connection is configured but disabled.

**Refresh token lifetime.** The server keeps each user's connection alive with
the integration's refresh token, and once that expires the user has to connect
again. Databricks gives a custom OAuth app a refresh token lifetime of 10,080
minutes (7 days) by default, which means a weekly reconnect; to make it longer,
edit the integration under **Settings → App connections** in the account
console.

**Credential store on an App (AWS KMS).** A Databricks App has no AWS identity,
so the KMS backend cannot find credentials on its own. Create a Unity Catalog
service credential that wraps an IAM role allowed `kms:Encrypt` and
`kms:Decrypt` on the key, grant
`ACCESS` on it to the app's service principal, and set
`OMNIGENT_CREDENTIAL_KMS_UC_SERVICE_CREDENTIAL` to its name, together with
`OMNIGENT_CREDENTIAL_KMS_KEY_ID` (the key ARN) and `AWS_DEFAULT_REGION`. The app
install also needs the `kms` extra. The server then exchanges its own identity
for short-lived AWS credentials and renews them before they expire; no helper
script, AWS config file or static key is involved. Details:
[CREDENTIAL_STORE.md](../../designs/CREDENTIAL_STORE.md#databricks-identity--kms-unity-catalog-service-credential).

**Upgrading from a hand-carried KMS setup.** An app that reached KMS through
an AWS config file and a helper script it shipped itself moves to
`OMNIGENT_CREDENTIAL_KMS_UC_SERVICE_CREDENTIAL`: set it, together with the key
and region it already had, and drop the old files and any variables only they
used. Nothing renames an earlier setting for you. If the variable is missing,
the KMS client falls back to boto3's default credential chain, which is empty
on an App, and connecting an account fails at the first encrypt or decrypt;
the server logs a warning at startup when a KMS key is set on an App with
neither the service credential nor static AWS keys. Tokens stored under the
earlier setup still decrypt as long as the key is the same.

**Stop and resume.** A Sandbox stopped by its idle timeout is started in place on
the session's next turn, and its host is re-bootstrapped. While a runner is
connected, the keepalive runs a command in the Sandbox so it does not idle-stop,
and refreshes the proxy bearer.

**Proxy bearer renewal.** The proxy bearer is the owner's OAuth access token,
which lasts about an hour. The keepalive stops once the runner has been idle for
its idle timeout, but the host stays connected until the Sandbox stops, so the
server also renews the bearer:

- while the host's tunnel is up, every 5 minutes, sending it over the tunnel. The
  host writes it to `~/.omnigent/proxy-bearer`. This runs no command in the
  Sandbox, so it does not keep an idle Sandbox from stopping.
- before it launches a runner on the host, for example when an automation fires
  on an idle session. A host too old to take the bearer over its tunnel gets the
  file written by a command in the Sandbox instead.

The server refreshes the owner's token when it is within 15 minutes of expiry,
so the bearer in the Sandbox always has at least 10 minutes left. If that
refresh fails while the current token is still valid (the token endpoint is
briefly down, say), the server keeps sending the current token. The git
credential helper and the Databricks credential broker in the Sandbox send the
bearer too, so they also reach the server through the proxy.

If the workspace rejects the owner's refresh token (it lapsed or was revoked),
or they disconnected and their token has expired, the server logs a warning,
checks again only every 15 minutes, and the next runner launch fails with the
"Reconnect Databricks" (or, with no connection, "Connect Databricks first")
message (an automation run records it as `owner_identity_unavailable`) instead
of a runner that cannot connect. The owner reconnects under
**Settings → Connections → Databricks**.

**Models in New Chat.** With the account connection configured, `GET /v1/info`
advertises `default_models` for the `databricks` provider, and New Chat lists
the models the signed-in user's workspace serves for the selected harness:
Claude Code, Claude SDK, Codex and Pi. Pi also lists the open models the
workspace serves (Llama, Qwen, Gemma, DeepSeek and others) and its own chat
serving endpoints. Listings use the user's own connection and are cached for
five minutes; a failed listing leaves "Default" selectable. Details:
[MANAGED_SANDBOX_MODEL_SELECTION.md](../../designs/MANAGED_SANDBOX_MODEL_SELECTION.md#providers-that-list-their-owners-models).

**Cleanup after a user disconnects.** Teardown also acts as the owner, so if the
owner has disconnected, their Sandbox stays after the session is deleted. With
the managed-sandbox reaper enabled (`sandbox.reaper.enabled: true`; it is off by
default), each sweep retries the delete and finishes it once the owner
reconnects. Otherwise, or to remove it sooner, a workspace admin deletes it by id
(logged as `Creating Databricks Sandbox '<id>'`):
`databricks api delete /api/2.0/sandboxes/<id>`.

**Several repositories.** A new session or a fork on a Databricks Sandbox can
clone up to 10 repositories, as on Kubernetes. Each one is cloned as a sibling
under `~/workspace/<name>` and the agent starts in `~/workspace`; with one
repository it starts in that clone. The clones run one after another before the
host starts, so each repository adds to the launch time;
[`sandbox.git_clone`](../../docs/extending/sandbox_providers.md#faster-initial-git-clones) (for example
`depth: 50`) shortens it. If any clone fails, the launch fails and the Sandbox
is deleted. The checkouts live under `$HOME`, so a stopped Sandbox keeps them
and its next turn does not clone again; a new Sandbox that replaces a lost one
clones them all again. In the parent directory, features that need a single Git
checkout (worktrees, the composer's branch, finding a pull request from the
current branch) do not apply; the Changes panel lists each repository's changes.

### Harness setup in a Databricks sandbox

What follows comes from one deployment that runs Claude Code, Codex, OpenCode
and Antigravity in Databricks sandboxes, and is not verified in this
repository; the sandbox image's contents change outside it.

- **No `inference:` binding.** Leave `sandbox.host_config.inference` out for
  `provider: databricks`. The image's harness CLIs configure the workspace
  gateway themselves, so a binding adds nothing, and it costs two things: the
  server refuses Smart Routing and Route sub-agents for a bound inference
  profile, and `GET /v1/info` advertises `inference_models` instead of
  `default_models` for the provider, so New Chat stops listing the user's
  own models.
- **Extras in the sandbox.** Antigravity's Databricks route needs
  `databricks.sdk` in Omnigent's own tool environment. Install the
  `antigravity` and `databricks` extras, and re-run the install when that
  import fails, not only when the version differs.
- **OpenCode.** If the image has no `opencode`, install a 2.0.x release
  (Omnigent requires `>=2.0.18,<2.1.0`) before the host starts. A 1.x install
  takes the same binary name. OpenCode also needs the image's gateway setup run
  for it with the sandbox's token, as the managed launcher does for the
  harnesses it sets up.
- **Antigravity.** If the image has no `agy`, install it, and give its
  Databricks route a profile that holds the sandbox's credentials (`DEFAULT`
  in the deployment above). A `providers:` entry without `inference:` is not
  a binding:

  ```yaml
  host_config:
    providers:
      databricks-gemini:
        kind: databricks
        profile: DEFAULT
        native_gemini: true
        default: gemini
  ```

- **One bootstrap for all of it.** `bootstrap_command` runs before every host
  start, so each step checks first. For example:

  ```bash
  PY="$HOME/.local/share/uv/tools/omnigent/bin/python"
  if ! { uv tool list 2>/dev/null | grep -qF "omnigent v<server version>" \
         && "$PY" -c 'import databricks.sdk, google.antigravity' 2>/dev/null; }; then
    uv tool install --force "omnigent[antigravity,databricks]==<server version>"
  fi
  opencode --version 2>/dev/null | grep -q '^2\.0\.' \
    || npm install -g --prefix "$HOME/.local" @opencode/cli@<2.0.x version>
  command -v agy >/dev/null 2>&1 || <install agy>
  ```

  Pin what the bootstrap installs: an unpinned installer fetches whatever is
  newest each time a sandbox lacks the tool.
- **Which harnesses New Chat offers.** `OMNIGENT_SEEDED_AGENTS`, a
  comma-separated list of packaged agent names, hides the other packaged
  agents and keeps the grouped menu and Smart Routing. The server config's
  `restrict_to_agent_names` flattens the menu and drops Smart Routing. Neither
  filters per sandbox provider, and a new sandbox can offer a harness it
  cannot run, because readiness is known only once its host reports.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Deploy refuses: "working tree has uncommitted changes" / "HEAD is not at origin/main" | Clean-tree assertion | Commit/stash, `git checkout main && git pull`, or pass `--allow-dirty` |
| `bundle deploy` fails: "Resource already managed by Terraform" | App already bound to another bundle directory | Run from that directory, or unbind: `databricks bundle deployment unbind omnigent` |
| `bundle deploy` fails: "An app with the same name already exists" | App exists but isn't bound to this bundle (or a stale per-target local cache from a *different* app made `deploy.py` skip the bind) | `rm -rf deploy/databricks/.databricks/bundle/<target>`, then bind: `databricks bundle deployment bind omnigent <app-name> --target <target> --auto-approve --var ...` |
| App fails "Error installing packages"; `/logz` shows "Ignoring existing lockfile due to … exclude newer …" then a PyPI fetch timeout | The Apps runtime pins a global uv `exclude-newer` cutoff; a lock generated without the matching option is re-resolved in-container, where PyPI is unreachable | Read the cutoff from `/logz` ("change of exclude newer timestamp from X to Y") and redeploy with `UV_EXCLUDE_NEWER=<cutoff>` in the environment |
| `permission denied for table agents` | Lakebase tables owned by wrong user | Connect as the owner and `DROP TABLE … CASCADE`; redeploy |
| `schema "dbos" already exists` | Same for the DBOS schema | `DROP SCHEMA dbos CASCADE` and redeploy |
| `permission denied for schema public` | App SP missing schema grants | Run `grant_sp_perms.py` (one-time) |
| `Field 'spec.role' cannot be empty` | Lakebase requires explicit role for extra databases | Use the project's default database; don't create extras |
| Deploy refuses because a wheel is over 10 MB | Workspace files cap at 10 MB and uv needs local wheel path sources | Reduce the wheel's Python payload; `--skip-web-ui` doesn't shrink it |
| App serves the API-only landing page | The `src/web-ui.tar.gz.part-*` files were not included, or deploy used `--skip-web-ui` | Redeploy without `--skip-web-ui` and without `--skip-build` |
| App starts cleanly but the first agent request 403s on the artifact volume | App SP has `WRITE_VOLUME` on the leaf but no `USE_CATALOG` / `USE_SCHEMA` on the parents | `deploy.py` grants both automatically — for a fresh catalog, redeploy or grant manually via `databricks grants update` |

## Files in this directory

| File | Purpose |
|---|---|
| `deploy.py` | Orchestrator. Single entry point. |
| `databricks.yml` | DAB bundle config. Declares the app + its resources. |
| `build.sh` | Cleans static, builds the web UI, builds three wheels. |
| `grant_sp_perms.py` | One-time Lakebase `public` schema grant for the app SP. |
| `src/app.py` | The app process. SQLAlchemy `do_connect` token hook + Alembic-on-boot + uvicorn. |
| `src/app.yaml` | App startup config — command + env-var wiring. |
| `src/pyproject.toml` / `src/uv.lock` | Regenerated per deploy; not committed (they pin the per-deploy wheel version). |
| `*.local.yml` | Yours: a [deployment overlay](#deployment-overlay) and the files it names. Gitignored. |
| `overlay.generated.yml` | Written by `deploy.py --overlay` from the overlay. Gitignored. |

## See also

- [`databricks.yml`](./databricks.yml) — DAB bundle config.
- [Databricks Apps docs](https://docs.databricks.com/aws/en/dev-tools/databricks-apps/).
- [Databricks Asset Bundles docs](https://docs.databricks.com/aws/en/dev-tools/bundles/).
