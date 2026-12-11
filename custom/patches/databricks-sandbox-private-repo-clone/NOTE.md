# databricks-sandbox-private-repo-clone

Needs: none
Covers: 4200c541cfa00375

A session on a Databricks Sandbox can start with a private GitHub repository.
Before, the repositories were cloned before the host started, with no GitHub
credential, so a private one failed with "could not read Username" even when
the owner had connected GitHub. Now the launcher wires the owner's GitHub
credential broker first, as Kubernetes workspace prep does, into a temporary
git config that only the clones use and that is deleted afterwards. It runs the
broker with the Python of the Sandbox's `omnigent` (the one the host runs
under, such as a `bootstrap_command`'s `uv tool install`), not the image's
`python3`; when no such Python can import omnigent, the clones run without the
broker as before, and the server logs why. The helper the host records for
in-session git (fetch, push) also runs under the host's own Python instead of
`python3`. With `databricks-sandbox-bearer-refresh` the broker also sends the
proxy bearer (glue).

- **Turn on:** on by default with the `databricks` sandbox provider; the owner
  connects GitHub under Settings → Connections.
- **Docs:** "Private GitHub repositories" in the
  [Databricks Apps deploy guide](../../deploy/databricks/README.md); the
  initial-clone credentials paragraph in
  [Sandbox providers](../extending/sandbox_providers.md).
- **Upstream:** proposed from `fix/databricks-sandbox-private-repo-clone`;
  issue https://github.com/omnigent-ai/omnigent/issues/11257, overlapping
  https://github.com/omnigent-ai/omnigent/pull/15426 (which runs the image's
  `python3`); upstream pull request not opened yet.

## Must hold

- With repositories, the broker is wired before the first clone, and every clone of the launch (one or several) runs with it as `GIT_CONFIG_GLOBAL`; the host launch does not.
- The launch token travels only in exec `envs`: never in a command line, never in the git config.
- Only a server-confirmed "not linked" (exit 10: `connected: false`, or the no-provider 404) clones with the Sandbox's own credentials; an inconclusive probe, including a 200 without a boolean `connected`, installs the broker.
- The clone config includes the Sandbox's usual global git config (XDG, then `~/.gitconfig`), so proxies, URL rewrites and other hosts' helpers still apply; only the github.com helper chain is replaced.
- When no Python beside the Sandbox's `omnigent` (sibling `python3`/`python`, else its `#!` interpreter) can import the broker, the clones run as before and a warning names the reason; public repositories still clone.
- Any other wiring failure, or any failed clone, fails the launch before the host starts, with the token redacted.
- The helper `omnigent host` records for in-session git runs under the host's own interpreter (`sys.executable`, `python3` only when unknown); where that is the system `python3`, as in the Kubernetes image, nothing changes.
- The temporary config is removed after the clones, also after a failed clone or a lost wiring response; a replayed wiring exec never truncates or deletes a published config.
- TODO(owner): on a real workspace with a `uv tool install` bootstrap, a session with a private repository of a GitHub-connected owner clones it (not checked: no workspace here).

## Key code

- `omnigent/onboarding/sandboxes/databricks_sandbox.py`: `_render_clone_credentials_command`, `_wire_clone_credentials`, `_prepare_workspace_as_owner`, `_clone_envs`
- `omnigent/git_credential_github.py`: `_helper_python`, `_install_broker_helper`, `_fetch`

## Tests

- `tests/onboarding/sandboxes/test_databricks_sandbox.py::test_start_host_wires_the_github_broker_for_the_clone_then_removes_it`
- `tests/onboarding/sandboxes/test_databricks_sandbox.py::test_without_a_python_for_the_broker_the_clone_runs_as_before_and_says_why`
- `tests/onboarding/sandboxes/test_databricks_sandbox.py::test_credential_step_runs_the_broker_with_the_python_beside_omnigent`
- `tests/onboarding/sandboxes/test_databricks_sandbox.py::test_a_replayed_credential_step_that_fails_keeps_the_published_config`
- `tests/test_git_credential_github.py::test_broker_helper_runs_under_the_hosts_own_python`
- `tests/test_git_credential_github.py::test_fetch_treats_a_200_without_a_boolean_connected_as_inconclusive`
- `tests/onboarding/sandboxes/test_databricks_sandbox.py::test_the_clone_config_keeps_global_settings_but_only_the_broker_answers_github`
