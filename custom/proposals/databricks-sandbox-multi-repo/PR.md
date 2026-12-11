<!-- Draft PR body for feat/databricks-sandbox-multi-repo; title: feat(sandbox): clone several repositories into a Databricks Sandbox -->
> Status: not filed. There is no upstream issue yet, so open one first ("[Feature] Several repositories in a Databricks Sandbox session") and put its number below.

## Related issue

Closes #TODO (issue to be opened)

## Summary

ELI5: Kubernetes and Agent Sandbox sessions can start with up to 10 repositories, but Databricks Sandbox sessions could have only one. The Databricks launcher already clones through the shared code that handles several, so this change just declares the capability.

- **What changes:** `DatabricksSandboxLauncher.capabilities` now sets `multi_repo=True`. `GET /v1/info` reports it in `sandbox_provider_capabilities.databricks`. New Chat, Fork and workflow sessions then offer up to 10 repositories for the provider, and the create guard in `routes_core.py` ("clones only one repository") stops refusing them.
- **Why nothing else is needed:** `DatabricksSandboxLauncher.start_host` already calls the exec-model `prepare_workspace`. It clones each repository into `~/workspace/<name>`, one after another, before the host starts (`clone_dir_names` handles colliding names). With several repositories it returns `~/workspace` as the session's workspace; with one, it returns the clone, as before.
- **Stop and resume:** the checkouts live under `$HOME`, which survives a Databricks stop. `resume_managed_host` passes no repositories to non-Agent-Sandbox providers, so a wake never clones again. A replacement Sandbox re-clones every repository from the session's `omnigent.sandbox.repo.N` labels, as on the other providers.
- **Failure:** any failed clone raises `failed to clone repository '<url>'` before the host starts. The launch path then deletes the Sandbox, so a session never runs with a partial set.
- **Docs:** a "Several repositories" paragraph in `deploy/databricks/README.md` covers the layout, the launch-time cost (clones are serial on exec-model providers) and `sandbox.git_clone` as the way to shorten it. A `multi_repo` row in the capabilities table of `docs/extending/sandbox_providers.md` names the providers that declare it.

What stays as on Kubernetes multi-repo sessions: in the parent directory, worktrees, the composer's branch and finding a pull request from the current branch do not apply. The Changes panel lists each repository's changes (`MultiRepositoryFilesystemRegistry`). Private GitHub repositories still fail to clone at launch, with one repository or several, because exec-model clones run before the host installs the per-user credential broker. #15426 fixes that for every exec-model provider, Databricks included, and this change does not touch it.

## Test Plan

- `tests/onboarding/sandboxes/test_databricks_sandbox.py`:
  - `test_capabilities_declare_managed_resumable_terminable` now asserts `multi_repo`.
  - `test_start_host_clones_several_repos_as_siblings_before_the_host`: two repositories clone into `/home/u/workspace/api` and `/home/u/workspace/web` (the second keeps `--branch dev`), both before the host launch, and the returned workspace is `/home/u/workspace`.
  - `test_start_host_stops_before_the_host_when_one_of_several_clones_fails`: a failing second clone raises `failed to clone repository '…/web.git'`, and the host is never launched.
  - The fake answers each exec by its command instead of by position, so the tests do not depend on how many setup commands run.
- `pytest tests/onboarding/sandboxes/ tests/server/test_managed_hosts_databricks.py`: 1,093 passed. `pytest tests/server/test_managed_hosts.py -k "databricks or multi_repo or capabilit"` passed.
- Pre-commit hooks (ruff, pyrefly, the docs and custom lints) pass on the changed files.

Manual check on a workspace with Databricks Sandbox enabled: in New Chat, pick the Databricks sandbox and add two public repositories (the picker now allows more than one). After the launch, `pwd` in the agent's shell prints `~/workspace`, and both clones are there. Let the Sandbox idle-stop, then send a message: the session resumes with both checkouts and nothing is cloned again.

## Demo

- [ ] Visual demo attached below
- [x] Non-visual evidence provided below or in Test Plan
- [ ] Not applicable — no behavioral change

## Type of change

- [ ] Bug fix
- [x] Feature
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
- [x] Existing tests cover this change
- [ ] Not applicable

## Coverage notes

The shared clone, label, relaunch and picker paths are already covered for Kubernetes and Agent Sandbox (`tests/server/test_managed_hosts.py::test_provider_ui_capabilities_reports_multi_repo_per_provider`, `tests/server/integration/test_agent_sandbox_wake_repo_workspace.py`). The new tests cover the Databricks launcher's own `start_host` with several repositories. This was not run against a live Databricks workspace.

## Release notes

Should this change be included in the release notes? Choose exactly one.

- [ ] No — no noteworthy user-facing change.
- [x] Yes — include the entry in the Changelog section.

## Changelog

Databricks Sandbox sessions can clone up to 10 repositories, as Kubernetes sessions can

🤖 Generated with [Claude Code](https://claude.com/claude-code)
