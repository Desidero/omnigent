<!-- Draft PR body for fix/databricks-sandbox-private-repo-clone (fallback if #15426 stalls); title: fix(databricks): clone private GitHub repositories with the owner's credentials. Not filed. -->

## Related issue

Closes #11257 (for the Databricks Sandbox provider; #15426 covers the other exec-model providers)

## Summary

ELI5: a Databricks Sandbox clones the session's repositories before `omnigent host` starts, and the host is what sets up git's per-user GitHub credentials. So a private repository failed with `could not read Username` even when the owner had connected GitHub. Now the launcher sets up those credentials for the clones first, the way Kubernetes workspace prep does.

- **Where:** `DatabricksSandboxLauncher.start_host` calls `_prepare_workspace_as_owner`. With repositories, it first runs `_render_clone_credentials_command` in the sandbox, then the shared `prepare_workspace` with the clone environment, then removes the temporary config.
- **Same rules as Kubernetes:** `configure_clone_credentials` writes the broker into a temporary `GIT_CONFIG_GLOBAL`. Exit 10 (the server confirms the owner has not linked GitHub) clones with the sandbox's own credentials. An inconclusive probe installs the broker. The helper chain is read back. Any other failure fails the launch with the token redacted.
- **Global settings kept:** the temporary config first `include`s the usual global config (`${XDG_CONFIG_HOME:-~/.config}/git/config`, then `~/.gitconfig`), so proxies, URL rewrites and other hosts' credential helpers still apply to the clones. Only the github.com helper chain is reset and replaced by the broker.
- **Fail-closed probe:** `_fetch` now treats a 200 whose `connected` is not a boolean as inconclusive. Only an explicit `connected: false`, or the server's no-provider 404, allows the fallback to the sandbox's own credentials.
- **Which Python:** a Databricks Sandbox is not the host image, and `bootstrap_command` often installs omnigent into its own environment (`uv tool install`), so the system `python3` may not import it. The step uses the Python the host runs under: `python3` or `python` beside the resolved `omnigent` script, else the script's `#!` interpreter, the first that imports the broker under `-I`. The recorded helper runs under that same interpreter. When none can, the step exits 11, the clones run without the broker as before (public repositories still clone), and the server logs `Cloning in Databricks Sandbox <id> without the GitHub credential broker: <reason>`.
- **In-session git:** the helper the host records for later git (fetch, push), `_install_broker_helper` in `omnigent/git_credential_github.py`, was `!python3 -m omnigent.git_credential_github …` and had the same problem. It now runs under the host's own interpreter (shell-quoted `sys.executable`; `python3` only when that is unknown). Where the host already runs under the system `python3`, as in the Kubernetes and Agent Sandbox images, nothing changes. The Kubernetes init container records its own helper and is unaffected.
- **Token handling:** the launch token and `GIT_CONFIG_GLOBAL` ride in the exec request's `envs`, never in argv. The recorded helper reads the token from its environment, so it is not in the config file either. Only the clone commands get these variables (a `ContextVar` scoped to the clone phase); the host launch does not.
- **Cleanup and replays:** the config is removed after the clones, after a failed clone, and after a lost or timed-out wiring response. The Databricks exec API can replay a command, so each run of the step writes its own `mktemp` file (mode 600) and publishes it by rename only after the read-back passes. A failing replay never truncates or deletes a config the clones are using.
- **Several repositories:** every clone of the launch uses the same config, so this works unchanged if the provider declares `multi_repo`.
- **Docs:** a "Private GitHub repositories" paragraph in `deploy/databricks/README.md`, and Databricks Sandbox added to the initial-clone credentials paragraph in `docs/extending/sandbox_providers.md`.

Relation to #15426: that PR wires the same credentials for every exec-model provider through `ExecModelHostLauncher.prepare_workspace`, running the system `python3`. On a Databricks Sandbox whose omnigent was installed by `bootstrap_command`, that `python3` cannot import omnigent, so every launch with a repository fails, public ones included. This change is limited to Databricks. Its interpreter lookup could move into #15426's shared command.

## Test Plan

- `tests/onboarding/sandboxes/test_databricks_sandbox.py`, launcher level (fake exec API):
  - the wiring runs before the clone and the removal after it, both before the host launch; the token is only in `envs`; the clone gets `GIT_CONFIG_GLOBAL`, the host launch does not;
  - exit 10 and exit 11 clone without the config, and exit 11 logs the reason;
  - any other exit fails the launch before cloning with the token redacted;
  - a lost wiring response and a failed clone still remove the config; a failed removal is logged and the launch continues.
- Same file, the rendered command run by a local `bash` against real `git`:
  - with an `omnigent` linked to a script beside its own `python3`, and a `python3` earlier on `PATH` that cannot import omnigent, the step picks the one beside `omnigent`, writes a mode-600 config whose helper runs under it, and the token is not in the file;
  - with no sibling Python it uses the `#!` interpreter; with neither it exits 11 and writes nothing;
  - an `omnigent` package in the working directory is not imported;
  - a confirmed "not linked" leaves no config;
  - with a URL rewrite and a generic credential helper in `~/.gitconfig`, the rewrite still applies and the helper still answers another host, while for github.com only the broker answers;
  - a replayed run that fails leaves the published config intact.
- `tests/test_git_credential_github.py::test_fetch_treats_a_200_without_a_boolean_connected_as_inconclusive`: `{}`, `{"connected": null}`, `{"connected": "false"}` and `{"error": …}` are inconclusive, and the clone wiring installs the broker.
- `tests/test_git_credential_github.py::test_broker_helper_runs_under_the_hosts_own_python`: the in-session helper starts with the quoted `sys.executable`, and falls back to `python3` when it is empty. `tests/e2e/test_sandbox_git_clone.py` runs real `git credential fill` through it.
- `pytest tests/onboarding/sandboxes/test_databricks_sandbox.py tests/test_git_credential_github.py tests/e2e/test_sandbox_git_clone.py tests/e2e/test_managed_clone_shared_token_survives_no_provider_e2e.py tests/server/integration/test_warm_pool_credentials.py tests/onboarding/sandboxes/test_kubernetes.py tests/onboarding/sandboxes/test_base.py`: 280 passed.

Not run against a live Databricks workspace. Manual check: with `sandbox.databricks.bootstrap_command: uv tool install omnigent==<server version>`, connect GitHub under Settings → Connections, start a Databricks sandbox session with a private repository you can read, and expect it to clone and the agent to start in it; `git fetch` and `git push` in the session should work too. Then start one with a public repository as a user who has not connected GitHub; it clones as before.

## Demo

- [ ] Visual demo attached below
- [x] Non-visual evidence provided below or in Test Plan
- [ ] Not applicable — no behavioral change

## Type of change

- [x] Bug fix
- [ ] Feature
- [ ] UI / frontend change
- [ ] Refactor / chore
- [ ] Docs
- [ ] Test / CI
- [ ] Breaking change

## Test coverage

- [x] Unit tests added / updated
- [ ] Integration tests added / updated
- [ ] E2E tests added / updated
- [ ] Manual verification completed
- [ ] Existing tests cover this change
- [ ] Not applicable

## Release notes

- [x] Yes
- [ ] No

## Changelog

Databricks Sandbox sessions now clone private GitHub repositories at launch with the owner's connected GitHub account.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
