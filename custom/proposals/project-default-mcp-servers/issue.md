Title: [Feature] Projects: default MCP registry services for new sessions

Template: feature_request.yml

### Problem or use case

Project settings already store the defaults a new session in the project starts with: host, working directory, agent, worktree and base branch, and (since #11372) a model and reasoning effort. The MCP registry services a session starts with are not among them. New Chat seeds its **MCPs** picker only from the browser's last picks (`omnigent:last-mcp-services`), which are global, so:

- A team whose project always needs the same services (an issue tracker, an internal docs server) has to pick them for every session, and the picks from one project carry over to the next.
- Sessions created without the composer don't get the project's services: `POST /v1/sessions` with `project_id` starts without MCP services unless the caller lists them, and `sys_session_create` with `project_id` / `project_name` only inherits the calling session's selection.

Factory roles can already set `mcp_services` in their session overrides, and those are layered over `project.config` (`omnigent/factory/session_overlay.py`), so a project-level `mcp_services` key would already reach role sessions. Nothing outside Factory writes or reads it.

### Proposed solution

Store the default as `mcp_services` (a list of registry service ids) in the project's config, the same vocabulary Factory roles use.

- **Project settings**: an **MCP services** field, shown only when the server has an MCP registry (`enabled_connections` includes `mcp`), using the existing `McpRegistryPicker`. Turning every service off removes the key.
- **New Chat**: the MCP selection starts from an unsent draft of the same project, then the project's services, then the browser's last picks. It waits for the project config like the other project prefills. Until the user toggles a service, switching projects or saving the project's settings reseeds it; after a toggle the user's choice stays. Seeding does not overwrite the remembered last picks.
- **Server**: `resolve_project_session_create` fills `mcp_registry_services` from `config.mcp_services` when the create sets `project_id` explicitly and omits the field, the same presence rule it uses for `agent_id`, `workspace` and `git`. Child sessions (`parent_session_id`, which already inherit their parent's selection), nested agents (`sibling_source_id`) and named sub-agents (which orchestration refuses MCP services for) are skipped. Saved ids the registry no longer offers the caller are dropped instead of failing the create, so removing a service from the registry doesn't fail the creates that take the project's list. A client that wants none sends `[]`. Factory role sessions keep taking the role's services over the project's, and drop unoffered ids the same way, so a removed service doesn't block a role start either.

### Alternatives considered

- **Web-only (like #11372)**: simpler, but API and `sys_session_create` sessions filed in the project would still start without the services.
- **Remember last picks per project in localStorage**: per browser and per user, not something a project owner can set, and invisible to the server.

Related: #11372 (default effort in Project settings), #1352 (centralized MCP configuration), #14617 / #14630 (pin registry services to Slack sessions), #14181, #13755.

### Expected reach

Teams using the MCP registry with projects.
