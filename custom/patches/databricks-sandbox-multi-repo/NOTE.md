# databricks-sandbox-multi-repo

Needs: none
Covers: 7dea8dcbe24237be

A new session, a fork or a workflow session on a Databricks Sandbox can clone
up to 10 repositories, as on Kubernetes. Before, the pickers allowed one and
the server refused more for that provider. Each repository is cloned as a
sibling under `~/workspace/<name>`, one after another before the host starts,
and the agent starts in `~/workspace` (in the clone itself when there is one).
A stopped Sandbox keeps the checkouts and does not clone again on its next
turn; a Sandbox that replaces a lost one clones them all again. Features that
need a single Git checkout (worktrees, the composer's branch, finding a pull
request from the current branch) do not apply in the parent directory, as on
Kubernetes.

- **Turn on:** on by default with the `databricks` sandbox provider.
- **Docs:** "Several repositories" in the
  [Databricks Apps deploy guide](../../deploy/databricks/README.md);
  `multi_repo` under "Provider capabilities" in
  [Sandbox providers](../extending/sandbox_providers.md).
- **Upstream:** proposed from `feat/databricks-sandbox-multi-repo`; upstream
  issue and pull request not opened yet.

## Must hold

- `GET /v1/info` reports `multi_repo: true` for the `databricks` provider, so New Chat, Fork and workflow sessions offer up to 10 repositories for it.
- With several repositories, each clones into its own `~/workspace/<name>` before the host starts, and the session's workspace is `~/workspace`; with one, the workspace is that clone, unchanged.
- A failed clone of any of them fails the launch before the host starts; the launch path then deletes the Sandbox, leaving no partial workspace.
- Waking a stopped Sandbox clones nothing; a replacement Sandbox re-clones every recorded repository.
- Private GitHub repositories fail to clone at launch exactly as a single one does (no credentials before the host starts); this series does not change that.
- TODO(owner): on a real workspace, a session with two public repositories starts in `~/workspace` with both checked out, and still has both after an idle stop and its next turn (not checked: no workspace here).

## Key code

- `omnigent/onboarding/sandboxes/databricks_sandbox.py`: `DatabricksSandboxLauncher`, `capabilities`

## Tests

- `tests/onboarding/sandboxes/test_databricks_sandbox.py::test_capabilities_declare_managed_resumable_terminable`
- `tests/onboarding/sandboxes/test_databricks_sandbox.py::test_start_host_clones_several_repos_as_siblings_before_the_host`
- `tests/onboarding/sandboxes/test_databricks_sandbox.py::test_start_host_stops_before_the_host_when_one_of_several_clones_fails`
