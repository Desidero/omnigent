# routing-honors-explicit

Needs: subagent-only-routing
Covers: 06aaaf2fe91e6a28

With sub-agent routing on, a model or agent a session names for a sub-agent
wins over Smart Routing, so a Claude Code coordinator can start a Codex
reviewer, or a sub-agent on a model it needs. A spawn that names only an
agent still gets its model from Smart Routing, within that agent's harness.
The server setting `routing.explicit_model: route` keeps the old behaviour,
where Smart Routing replaces a named model and spawns stay in the session's
model family.

- **Turn on:** on by default (`routing.explicit_model: honor`); set
  `routing.explicit_model: route` in the server config's `routing:` block to
  turn it off.
- **Docs:** [Composer](../../feature-map/composer.md) (`route-sub-agents`) and
  `model_requested` in the [API reference](../../omnigent/server/API.md).
- **Upstream:** not proposed yet; builds on the switch tracked by issue
  [#14897](https://github.com/omnigent-ai/omnigent/issues/14897).

## Must hold

- `routing.explicit_model` defaults to `honor`, and an unknown value falls back to it; under `route` every path behaves as before this series.
- Under `honor`, a native spawn's own `model` that is one of its harness's candidates runs as asked; the router is still called once and its pick is recorded with `applied: false`, the ask in `attempted_override`, and a rationale saying the ask was honored.
- A child create's model counts as requested only when `model_requested` is true, or is absent on a child without `sub_agent_name`; `sys_session_send` sends false for a parent model it copies. Only a requested model is stamped in `omnigent.routing.requested_model`, which clients cannot set.
- Under `honor`, an SDK or native child with a requested model keeps it (no pin, no in-band switch, no harness change), its first message records the router's pick as not applied, and a native child's later messages are not routed; an inherited model is routed as before.
- Under `honor`, an auto-harness parent's child that named a model, or picked another agent than the parent's with a harness of its own, is not forced to the auto sentinel.
- Under `honor`, a session routing its sub-agents may create a child of another model family, `sys_agent_list` lists every family, and such a child that named no model is routed within its own harness.
- The runner takes the setting from the session-init envelope (an older server, or no envelope yet, reads as `route`); a sub-agent-only session's routed-spawn note says, under `honor`, to leave `model` out to let Smart Routing choose, that a named one will be used, and that agents of another family may be started; under `route` it keeps the old wording.
- The routing card shows an honored ask (`applied: false`) without strike-through.

## Key code

- `omnigent/server/smart_routing.py`: `RoutingSettings`, `explicit_model_honored`, `EXPLICIT_MODEL_HONOR`
- `omnigent/cli.py`: `parse_routing_settings`
- `omnigent/runner/subagent_routing.py`: `REQUESTED_MODEL_LABEL_KEY`, `_decision_from_result`, `_offered_request`, `_ask_note`
- `omnigent/server/routes/_sessions/orchestration.py`: `_requested_child_model`, `_names_another_agents_harness`, `_honored_child_request`, `_request_wins`, `_honored_request_verdict`, `_pinned_spawn_family`, `_out_of_family_spawn_notice`
- `omnigent/runner/tool_dispatch.py`: `_spawn_family`
- `omnigent/runner/session_init_protocol.py`: `routing_explicit_model`
- `omnigent/runtime/__init__.py`: `set_remote_explicit_model`
- `omnigent/runner/app.py`: `_server_explicit_model_known`
- `omnigent/inner/hook_scripts/subagent_router.py`: `subagent_routing_spawn_note`
- `web/src/components/blocks/StatusBlocks.tsx`: `RoutingDecisionCard`

## Tests

- `tests/server/test_subagent_routing.py::test_an_offered_ask_wins_under_honor`
- `tests/server/integration/test_routing_integration.py::test_a_named_child_model_wins_only_under_honor`
- `tests/server/integration/test_routing_integration.py::test_an_inherited_child_model_is_still_routed_under_honor`
- `tests/server/integration/test_routing_integration.py::test_a_native_pane_keeps_its_named_model_only_under_honor`
- `tests/server/integration/test_routing_integration.py::test_a_pinned_parents_cross_family_pane_is_routed_in_its_own_harness_under_honor`
- `tests/server/integration/test_routing_integration.py::test_pinned_parent_may_create_a_child_in_another_family_under_honor`
- `tests/server/integration/test_routing_integration.py::test_an_auto_parents_child_keeps_a_named_model_only_under_honor`
- `tests/server/integration/test_routing_integration.py::test_an_auto_parents_child_on_another_agent_keeps_its_harness_only_under_honor`
- `tests/runner/test_agent_list_spawn_family.py::test_a_pinned_session_sees_every_family_when_explicit_picks_are_honored`
- `tests/runner/test_app_claude_native_launch_args.py::test_the_subagent_only_note_follows_the_servers_explicit_model_setting`
- `tests/runner/test_session_init_smart_routing.py::test_the_servers_explicit_model_setting_reaches_the_runner`
- `tests/runner/test_runner_dispatch.py::test_the_explicit_model_setting_comes_only_from_an_init_envelope`
- `web/src/components/blocks/StatusBlocks.test.tsx` ("an honored ask")
