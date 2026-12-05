# sandbox-catalog-smart-routing

Needs: subagent-only-routing
Covers: 368f9f72201c0746

New Chat offers Smart Routing and **Route sub-agents** with a sandbox whose
provider lists models (`default_models`) but has no bound inference profile.
Before, it treated that advisory catalog like a bound profile: Smart Routing
was hidden and Route sub-agents said "Not available with a bound inference
profile", although the server refuses routing only for a bound profile.

- **Turn on:** on by default.
- **Docs:** none (a fix; the menus behave as documented).
- **Upstream:** not proposed; fork issue [#67](https://github.com/Desidero/omnigent/issues/67).

## Must hold

- With an unbound default-models sandbox, New Chat's model menu shows Smart Routing, and Route sub-agents can be checked for a Claude Code or Codex pick; a create then sends `subagent_routing_override: "on"` with the picked model.
- With a bound inference profile, Smart Routing stays hidden and Route sub-agents still says "Not available with a bound inference profile".

## Key code

- `web/src/shell/NewChatDialog.tsx`: `smartRoutingEligible`, `subagentRoutingUnavailableReason`

## Tests

- `web/src/shell/NewChatDialog.test.tsx` ("offers Smart Routing and Route sub-agents beside unbound gateway models", "offers Smart Routing when the gateway")
