# entrypoint-stores+docker-entrypoint-spaces

Joins: omnigent/cli.py

Each series adds type-only imports at the same place in the CLI's
`TYPE_CHECKING` block, before `_InstalledWheelInfo`: `entrypoint-stores` the
Inbox, preference and proactive-agent store types its shared store builder
returns, `docker-entrypoint-spaces` `LocalSpaceStore` for `_create_space_store`.
Neither uses the other. The `entrypoint-stores` imports come first, which keeps
them sorted.
