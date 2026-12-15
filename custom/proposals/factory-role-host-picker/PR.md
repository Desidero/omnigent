# feat(web): pick a Factory role's host in its settings

Branch: `Desidero:feat/factory-role-host-picker` → `omnigent-ai/omnigent:main`.

## Related issue

Closes #<to be filed>

## Summary

ELI5: the project owner can now choose where each Factory role runs (the project's host, a new sandbox, or one of their own computers) from the role's settings, instead of only through the API.

- **Why.** The server already reads `session_overrides.host_id` and `workspace` for each role, owner-only, and `"__sandbox__"` starts the role in a new sandbox (#17557). The web role settings offered only Agent and Permission mode, plus **Remove** for other owner keys. An owner who wanted the Lead on a connected host (for example to keep host-only integrations working) and the other roles in sandboxes had to `PATCH /v1/projects/{id}/identities/{identity}` by hand.
- **Host.** **Agent & model** gets an owner-only **Host** select: **Project default**, the sandbox option when the server has managed sandboxes (labelled as in Project settings), or one of the owner's online hosts from `useHosts`. A saved host that is offline stays listed as "(offline)". Managers still see "Set by owner: Host, Workspace" and keep both on save.
- **Folder.** A connected host needs an absolute **Folder** there, typed or picked with the shared `WorkspacePickerDialog`, because a role on another host inherits the project's folder, which rarely exists there (and in a sandbox project there is none, so the start fails with "workspace required when host_id is set"). **Add member** and **Save** stay off until a newly chosen host has one. A host saved earlier without its own folder keeps inheriting the project's and doesn't block other edits.
- **Consistency.** Changing the host clears the folder. A background refresh keeps or replaces `host_id` and `workspace` together, so a local folder is never paired with a host someone else chose. The folder is trimmed on submit, like Model and Effort. Host and folder leave the generic list of other owner settings, where a folder without a host stays removable.
- **Server.** A role whose own host is the sandbox choice now starts in a new sandbox in any project (`uses_sandbox_placement`); #17557 did that only for a role without its own host in a project that runs on sandboxes, so the picker's sandbox option would otherwise start a hostless session.
- **Relation to #16734.** Upstream's role placement picker is for non-owner Managers, who can copy the project's placement or another role's owner-approved placement. This control is the owner's own choice of any of their hosts or the sandbox; the two don't render together.

## Test Plan

- `web/src/projectHome/FactoryTeamDialog.test.tsx`:
  - `placementIncomplete` rules: no host, the sandbox, a stored host without a folder, a new host with a relative, trimmed or Windows folder.
  - `IdentitySessionSettings` alone: the Host options (project default, sandbox, online hosts, a stored offline host; sandbox hosts hidden), the folder clearing on a host change, and the overrides each choice writes.
  - Team dialog: a stored host without a folder still saves a Model change; a new host disables Save until it has a folder; a background refresh that changes the host keeps the local host and folder together; Enter saves the trimmed folder; **Browse…** opens the folder picker for an online host.
  - The decorative agent-icon test now expects the Host select's `/v1/hosts` read.
- `pnpm exec vitest run src/projectHome/FactoryTeamDialog.test.tsx` and `tsc -b` pass.

## Demo

- [x] Visual demo attached below
- [ ] Non-visual evidence provided below or in Test Plan
- [ ] Not applicable — no behavioral change

TODO before opening: attach screenshots of Team → a role → Agent & model with (1) the Host select open, showing Project default, the sandbox option and a host; (2) a host chosen with the Folder field, Browse… and the folder alert; (3) the saved role. Redact host names and paths.

## Type of change

- [ ] Bug fix
- [x] Feature
- [x] UI / frontend change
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

## Coverage notes

Component tests cover the control and the Team dialog's save and refresh paths. Server behaviour for the chosen host or sandbox is covered by the role-start route tests in `tests/server/routes/test_factory_identity_sessions.py`.

## Release notes

Should this change be included in the release notes? Choose exactly one.

- [ ] No — no noteworthy user-facing change.
- [x] Yes — include the entry in the Changelog section.

## Changelog

Project owners can choose each Factory role's host (the project default, a new sandbox, or one of their hosts with a folder) in the role's Agent & model settings.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
