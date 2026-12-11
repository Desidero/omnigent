# project-default-mcp-servers

Needs: none
Covers: 83b3e6574934cc61

Projects store the MCP registry services their new sessions start with, next
to their default agent, model and effort. New Chat in the project starts its
MCP picker from them, and API and agent creates filed in the project with an
explicit `project_id` get them too; services the registry no longer offers
are dropped instead of failing the create, Factory role starts included.

- **Turn on:** on by default where the MCP registry is configured; Project
  settings → **MCP services**.
- **Docs:** [MCP registry API](../../designs/MCP_REGISTRY_API.md#project-defaults),
  the composer feature map (`project-session-defaults`, `managed-mcp-picker`)
  in [Composer](../../feature-map/composer.md), and `omnigent/server/API.md`
  (Create From Existing Agent, `mcp_registry_services`).
- **Upstream:** proposed from `feat/project-default-mcp-servers`.

## Must hold

- Project settings show **MCP services** only when `/v1/info` lists `mcp` in `enabled_connections`; saving stores `config.mcp_services`, and turning every service off removes the key. Without a registry a saved list is kept as it is.
- New Chat's MCP selection starts from an unsent draft of the same project, then the project's services, then the browser's remembered selection; a draft from another project gives way. While the project's config loads, launch waits. `sys_session_create`'s description says a project's MCP services apply.
- Until the user toggles a service, switching projects or saving the project's settings reseeds the selection; after a toggle the user's selection stays. Seeding never writes the remembered selection.
- A project create from New Chat with the registry on always sends `mcp_registry_services`, `[]` when the user turned everything off.
- A create with an explicit `project_id` and no `mcp_registry_services` takes the project's list; one that sends the field (even `[]`), a scope-filed create, a child (`parent_session_id`), a nested agent (`sibling_source_id`) and a named sub-agent do not.
- Saved services that are malformed or that the registry does not offer the caller are dropped and logged at info with the project or role they came from; with none left, or no registry, the field stays empty. This holds for the project's list and for a Factory role start's (the role's `mcp_services`, or the project's through Factory's overlay) on both the role-start route and `POST /v1/sessions` with `project_identity_id`. Services a request lists itself are still refused when not offered.
- A restored draft's selection holds only while its project stays in view.

## Key code

- `omnigent/server/routes/_session_create_validation.py`: `resolve_project_session_create`, `_fill_saved_mcp_services`, `without_unoffered_role_mcp_services`, `offered_mcp_services`
- `omnigent/server/routes/_sessions/orchestration.py`
- `omnigent/server/routes/sessions/routes_core.py`
- `omnigent/tools/builtins/spawn.py`
- `web/src/hooks/useMcpRegistry.ts`: `useMcpRegistrySelection`
- `web/src/shell/ProjectSettingsDialog.tsx`: `ProjectSettingsDialog`
- `web/src/shell/NewChatDialog.tsx`
- `web/src/shell/projectPrefill.ts`: `projectMcpServices`, `ProjectPrefillConfig`
- `web/src/lib/projectsApi.ts`: `ProjectConfig`

## Tests

- `tests/server/routes/test_session_create_project_consistency.py::test_saved_mcp_services_fill_only_offered_services`
- `tests/server/routes/test_session_create_project_consistency.py::test_scope_filed_create_takes_no_saved_mcp_services`
- `tests/server/routes/test_factory_identity_sessions.py::test_a_role_start_drops_saved_mcp_services_the_registry_does_not_offer`
- `web/src/hooks/useMcpRegistry.test.tsx`
- `web/src/shell/ProjectSettingsDialog.test.tsx`
- `web/src/shell/NewChatDialog.flow.test.tsx`
- `web/src/projectHome/FactorySmokeJourneys.test.tsx`
