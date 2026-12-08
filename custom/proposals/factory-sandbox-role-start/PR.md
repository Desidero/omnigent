# fix(factory): start a sandbox project's roles in a new sandbox

## Related issue

Closes #<to be filed>

## Summary

ELI5: in a project that runs on sandboxes, a new chat gets a sandbox, but the Factory Lead (and every other role) was created with nowhere to run, so it never did anything.

- **Cause.** The web client saves a project's Sandbox choice as `host_id: "__sandbox__"` (or `host_type: "managed"`). A new chat asks for a sandbox itself (`host_type: "managed"`), and `resolve_project_session_create` adds the project's saved repository and provider. The role start (`start_identity_session`) built its create request without `host_type`, `_ROLE_CREATE_FIELDS` would have dropped it anyway, and role creates skip `resolve_project_session_create`. The role session was created with `host_id: null`, `runner_id: null`, and **Start** kept joining it.
- **Fix.** A role runs on sandboxes when its own saved host is the sandbox choice, or it has none and the project's is (`runs_on_sandbox`). Its start then asks for a managed host: `managed=True` through `identity_session_settings`, no host directory or worktree, `host_type: "managed"`, and the project's saved repository and launchable provider from `saved_sandbox_fields`, which reads them as `resolve_project_session_create` does for a new chat. `_ROLE_CREATE_FIELDS` forwards `host_type`, `sandbox_provider` and `workspaces`, so the shared session create schedules the managed launch, in process and over the HTTP role-session plane.
- **Owner.** The launch runs as the project owner, who makes every role start, so the sandbox uses the owner's connected credentials through the same path an automation's sandbox uses; no browser request is needed.
- A role with its own connected host keeps it. The agent check that already treated these projects as sandboxed uses the same rule, so a role's own host wins there too.

## Test Plan

- New `tests/server/routes/test_factory_identity_sessions.py::test_a_sandbox_projects_roles_start_in_a_new_sandbox` (in process and over the HTTP plane; `host_type: "managed"` and `host_id: "__sandbox__"` projects): starting the Lead schedules one managed launch for the owner with the project's agent, saved repository and provider; a role with its own connected host is placed there; a role saved on sandboxes in a connected-host project gets a sandbox without the project's directory or worktree, and a second Start joins it.
  - Fails on `main`: no managed launch is scheduled.
- `test_role_start_distinguishes_an_absent_agent_from_a_deleted_selection` now configures a sandbox provider, since its managed project's roles start in sandboxes.
- `uv run pytest tests/server/routes/test_factory_identity_sessions.py tests/factory tests/server/routes/test_factory_identity_routes.py tests/planes tests/server/routes/test_session_create_project_consistency.py` pass.

## Demo

- [ ] Visual demo attached below
- [x] Non-visual evidence provided below or in Test Plan
- [ ] Not applicable — no behavioral change

N/A: server change; covered by the route tests above.

## Type of change

- [x] Bug fix
- [ ] Feature
- [ ] UI / frontend change
- [ ] Refactor / chore
- [ ] Docs
- [ ] Test / CI
- [ ] Breaking change

## Test coverage

- [ ] Unit tests added / updated
- [x] Integration tests added / updated
- [ ] E2E tests added / updated
- [ ] Manual verification completed
- [ ] Existing tests cover this change
- [ ] Not applicable

## Coverage notes

N/A

## Release notes

- [ ] No — no noteworthy user-facing change.
- [x] Yes — include the entry in the Changelog section.

## Changelog

Factory roles in a project that runs on sandboxes now start in a new sandbox instead of being created with no host.
