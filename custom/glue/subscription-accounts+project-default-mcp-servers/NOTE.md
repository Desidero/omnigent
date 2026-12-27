# subscription-accounts+project-default-mcp-servers

Joins: web/src/shell/NewChatDialog.tsx, web/src/shell/ProjectSettingsDialog.test.tsx, web/src/shell/ProjectSettingsDialog.tsx, web/src/shell/projectPrefill.ts

Both series add a per-project default that New Chat reads from the stored
config (`provider`, `mcp_services`): a field of the composer's prefill config
and the line that fills it, both after `repository`. In Project settings each
adds a field after the agent's, and their tests add an import and a block at
the same lines.
Neither uses what the other adds.
The account's lines come first.
