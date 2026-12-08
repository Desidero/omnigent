# spawn-names-aliases

Needs: none
Covers: 9346901d1eeb8db9

Agents that start other sessions can pass the inputs they would naturally
try. `sys_session_create` takes a built-in agent's name in `agent_id` (exact,
then case-insensitive); an ambiguous or unknown name comes back with
`candidates` and their ids, so a retry needs no `sys_agent_list`. Claude
workers accept Claude Code's family aliases (`opus`, `sonnet[1m]`) as a
`sys_session_send` model. The `model` description of `sys_session_create`
points to `sys_list_models`, which now says it serves create as well as send.

- **Turn on:** on by default.
- **Docs:** `feature-map/session-orchestration.md` (`create`), and the tool descriptions.
- **Upstream:** proposed from `feat/spawn-accepts-names-and-aliases` (pull request not opened yet).

## Must hold

- An agent id, or any create that succeeds, works exactly as before: no extra request.
- A value the server doesn't find and that isn't shaped like an agent id is looked up among the built-in agents; a unique match is created once more under its id.
- A name several agents share returns `agent_ambiguous`; an unknown name returns `agent_not_found` (or the independent-placement error) with close candidates.
- An agent list longer than the lookup's page cap matches no name; the error says to pass the id.
- Claude family aliases pass the model family guard on Claude harnesses and are refused on Gemini-native ones.

## Key code

- `omnigent/runner/tool_dispatch.py`: `_match_agent_name`, `_lookup_agent_name`, `_post_session_create`, `_execute_session_create`
- `omnigent/models/model_override.py`: `model_family_mismatch`
- `omnigent/tools/builtins/spawn.py`: `SysSessionCreateTool`
- `omnigent/tools/builtins/list_models.py`: `SysListModelsTool`

## Tests

- `tests/runner/test_runner_dispatch.py::test_sys_session_create_accepts_agent_names`
- `tests/runner/test_runner_dispatch.py::test_sys_session_create_matches_no_name_in_a_partly_read_agent_list`
- `tests/test_model_override.py::TestModelFamilyMismatch`
- `tests/runner/test_session_orchestration.py::test_independent_creation_does_not_fall_back_on_unsupported_server`
