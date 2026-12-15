# factory-role-host-picker

Needs: none
Covers: 2263c8e842c72d00

The project owner picks where each Factory role runs, in the role's
**Agent & model** settings: **Project default**, the sandbox option when the
server offers sandboxes, or one of the owner's online hosts with a **Folder**
there. So the Lead can run on a connected host while the other roles run in
sandboxes. Before, a role's host could be set only through the API. A role set
to the sandbox starts in a new sandbox in any project; upstream does that only
for a role without a host of its own in a project that runs on sandboxes.

- **Turn on:** on by default; the sandbox option needs managed sandboxes on the server.
- **Docs:** [Sessions](../../feature-map/sessions.md) (Factory **Team**).
- **Upstream:** proposed from https://github.com/Desidero/omnigent/tree/feat/factory-role-host-picker.

## Must hold

- Only the owner sees the **Host** select; a Manager still sees "Set by owner: Host, Workspace" and keeps them on save.
- Choosing a host, the sandbox or Project default sets or clears `session_overrides.host_id` and clears `workspace`.
- Moving a role onto a connected host needs an absolute folder there before **Add member** or **Save**; a host saved earlier without its own folder doesn't block other edits.
- A background refresh keeps or replaces `host_id` and `workspace` together, never one from each side.
- The folder is trimmed on submit, and an online host can be browsed for it.
- Starting a role whose own host is the sandbox choice launches one managed sandbox, also in a project on a connected host, with the project's saved repository (if any) and none of its host, folder or worktree; a role with a real host of its own still runs there.

## Key code

- `web/src/projectHome/FactoryIdentitySettings.tsx`: `HostSetting`, `placementIncomplete`, `PLACEMENT_OVERRIDE_KEYS`
- `web/src/projectHome/FactoryTeamDialog.tsx`: `refreshedOverrides`
- `omnigent/factory/session_overlay.py`: `uses_sandbox_placement`
- `omnigent/factory/identity_placement.py`: `effective`

## Tests

- `web/src/projectHome/FactoryTeamDialog.test.tsx`
- `tests/server/routes/test_factory_identity_sessions.py::test_a_role_in_a_sandbox_project_launches_its_own_sandbox`
- `tests/server/routes/test_factory_identity_placement.py::test_role_sandbox_choice_shows_the_sandbox`
