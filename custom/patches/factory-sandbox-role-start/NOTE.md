# factory-sandbox-role-start

Needs: none
Covers: 6f991d75273930d3

In a project that runs on sandboxes, Factory roles start in a new sandbox, as
the project's new chats do. Before, the Lead and every other role of such a
project were created with no host and no runner, so they never ran, and
**Start** kept joining that idle session.

- **Turn on:** on by default.
- **Docs:** [Sessions](../../feature-map/sessions.md) (Factory **Team**).
- **Upstream:** proposed from https://github.com/Desidero/omnigent/tree/fix/factory-sandbox-role-start; issue to be filed.

## Must hold

- Starting a role whose own saved host is the sandbox choice, or that has none in a project whose host is the sandbox choice (`host_id: "__sandbox__"` or `host_type: "managed"`), schedules one managed sandbox launch for the project owner, in process and over the HTTP role-session plane.
- That launch clones the project's saved repository and uses its saved provider when the server offers it, and takes none of a connected host's directory, worktree or base branch.
- A role with its own connected host is placed on it, also in a sandbox project.
- A second Start joins the role's session rather than launching another sandbox.

## Key code

- `omnigent/factory/identity_sessions.py`: `start_identity_session`
- `omnigent/factory/session_overlay.py`: `runs_on_sandbox`
- `omnigent/planes/inprocess.py`: `_ROLE_CREATE_FIELDS`
- `omnigent/server/routes/_session_create_validation.py`: `saved_sandbox_fields`

## Tests

- `tests/server/routes/test_factory_identity_sessions.py::test_a_sandbox_projects_roles_start_in_a_new_sandbox`
- `tests/server/routes/test_factory_identity_sessions.py::test_role_start_distinguishes_an_absent_agent_from_a_deleted_selection`
