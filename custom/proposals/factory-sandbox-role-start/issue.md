# [Bug] Factory roles of a project that runs on sandboxes start with no host and never run

## What happens

Create a project whose host is **Sandbox** on a server with a sandbox provider, turn Factory on, and start the Lead from **Team** (or let anything start a role).

- The Lead's session is created idle with `host_id: null` and `runner_id: null`. No sandbox is provisioned.
- Ticket activity routed to the Lead produces no turn.
- `GET /v1/sessions/{lead}/resources/environments/default` returns 409: `conversation ... is not bound to a runner; resume the session to bind a registered runner`.
- **Start** again joins the same hostless session.

A new chat in the same project runs in a sandbox as expected. On a deployment where sessions run only in managed sandboxes, Factory can't be used at all.

## Cause

- The web client saves the Sandbox choice in the project config as `host_id: "__sandbox__"` (or `host_type: "managed"`). `with_project_defaults` drops that host because it names none (`omnigent/factory/session_overlay.py`).
- A new chat asks for a sandbox itself: the client sends `host_type: "managed"`, and `resolve_project_session_create` passes `managed=True` to `identity_session_fields` and adds the project's saved repository and provider.
- A role start never does. `start_identity_session` (`omnigent/factory/identity_sessions.py`) resolves the role's settings without `managed` and sends no `host_type`; `_ROLE_CREATE_FIELDS` (`omnigent/planes/inprocess.py`) would drop one anyway, and role creates skip `resolve_project_session_create`, so the create asks for neither a connected host nor a sandbox.

The role start's agent check already treats these projects as sandboxed (it doesn't ask for a connected host), so the session gets an agent but nowhere to run.

## Expected

Starting a role whose host is the sandbox choice (its own saved host, or the project's when it has none) launches its session in a new sandbox, like a new chat in the project: as the project owner, with the project's saved repository and provider, and none of a connected host's directory or worktree settings. A role with its own connected host keeps it.

## Notes

- The sandbox is provisioned for the project owner through the same owner-credential path automations use, so a start without a browser request works as long as the owner's provider account is connected; otherwise the launch fails with the provider's "not connected" message on the session.
- After a sandbox idles out, **Start** already wakes or relaunches it (the managed branch of `ensure_runner_connected`). A ticket update delivered to the Lead while its sandbox is stopped is not delivered until something wakes it; that is the same gap as #16118 for connected hosts.
