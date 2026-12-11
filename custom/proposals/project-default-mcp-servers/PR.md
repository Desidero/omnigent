Title: feat(projects): default MCP registry services per project

## Related issue

Closes #<issue number once opened>

## Summary

A project can now say which MCP registry services its new sessions start with, the way it already says which agent, model and effort they start with.

- **Project settings** gain an **MCP services** field (shown only when the server has an MCP registry), built on the existing `McpRegistryPicker`. It is saved as `config.mcp_services`, the key Factory roles already use for their own services; turning every service off removes it.
- **New Chat** in the project starts its MCP selection from an unsent draft of the same project (kept only while that project stays in view), then the project's services, then the browser's last picks. It waits for the project config like the other prefills. Until the user toggles a service, switching projects or saving the settings reseeds it; after a toggle the user's selection stays. Seeding never overwrites the remembered last picks. A project create always sends `mcp_registry_services` (`[]` when the user turned everything off), so the server doesn't fill it in.
- **Server**: `resolve_project_session_create` fills `mcp_registry_services` from `config.mcp_services` when the create sets `project_id` explicitly and omits the field, the same presence rule as `agent_id`, `workspace` and `git`. API and `sys_session_create` sessions filed in the project therefore get the services. Child sessions (which already inherit their parent's selection), nested agents and named sub-agents are skipped. Saved ids that are malformed or that the registry no longer offers the caller are dropped instead of failing the create. Factory role sessions already take `mcp_services` from the role layered over the project config; they now drop unoffered ids the same way, on both the role-start route and `POST /v1/sessions` with `project_identity_id`, instead of failing the start with a 403. Each dropped id is logged at info with the project or role it came from. The `sys_session_create` tool description now says a project's MCP services apply.
- Docs: `designs/MCP_REGISTRY_API.md` (Project defaults), `feature-map/composer.md`, `omnigent/server/API.md` (`mcp_registry_services`).

Scheduled tasks are unchanged: they create sessions directly from their own saved `mcp_services`.

## Test Plan

- `uv run --no-sync pytest tests/server/routes/test_session_create_project_consistency.py`: the fill, explicit `[]` and explicit lists, sub-agent, child, no registry, services not offered to the user, scope-filed creates (59 passed).
- `tests/server/routes/test_factory_identity_sessions.py::test_a_role_start_drops_saved_mcp_services_the_registry_does_not_offer`: project default, role picks and none offered, through the in-process and HTTP role starts and `POST /v1/sessions` (fails with a 403 before this change).
- Factory and selection regressions: `tests/server/routes/test_factory_identity_sessions.py`, `test_factory_identity_routes.py`, `test_factory_identity_placement.py`, `tests/server/test_session_mcp_selection.py`, `tests/server/routes/test_sessions_fork.py` (431 passed); `tests/tools/builtins/test_spawn.py`, `test_sys_session.py`, `tests/tools/test_manager.py`.
- `pnpm vitest run src/hooks/useMcpRegistry.test.tsx src/shell/ProjectSettingsDialog.test.tsx src/shell/NewChatDialog.flow.test.tsx src/shell/NewChatDialog.projectPrefill.test.tsx src/shell/projectPrefill.test.ts`: seeding order, waiting for the project config, reseeding until a toggle, a restored draft held only for its project, the settings field (hidden without a registry, save, clear), and the create payload with the project's services or `[]`.
- `tsc -b` clean.
- Manual: with a registry configured, set **MCP services** in a project's settings, open **New session in project** and check **MCPs** shows them; turn them off and launch, and check the session has none. `POST /v1/sessions` with `project_id` and no `mcp_registry_services` starts with the project's services.

## Demo

- [ ] Visual demo attached below
- [x] Non-visual evidence provided below or in Test Plan
- [ ] Not applicable — no behavioral change

Screenshots of the Project settings field and the seeded New Chat picker are pending.

## Type of change

- [ ] Bug fix
- [x] Feature
- [x] UI / frontend change
- [ ] Refactor / chore
- [x] Docs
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

The server rule is covered at `resolve_project_session_create`, where the defaults are applied. The orchestration and multipart routes only pass the registry in. The web seeding order is covered in the hook, and the composer payload in the existing New Chat flow suite.

## Release notes

Should this change be included in the release notes? Choose exactly one.

- [ ] No — no noteworthy user-facing change.
- [x] Yes — include the entry in the Changelog section.

## Changelog

Project settings can set the MCP services new sessions in the project start with, from New Chat or the API

🤖 Generated with [Claude Code](https://claude.com/claude-code)
