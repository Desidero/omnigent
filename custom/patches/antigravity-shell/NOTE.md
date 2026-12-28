# antigravity-shell

Needs: none
Covers: 0f30a7fc54854629

Upstream asks on an approval card before every shell command of the Gemini
(`harness: antigravity`) agent. This adds Omnigent's own rules in front of the
card: the agent's `tool_call` policies decide first (DENY refuses, ASK asks),
then `executor.config.permission_mode` `auto` or `bypassPermissions` runs what
no policy objects to without asking.

- **Turn on:** policies apply by default; set `executor.config.permission_mode:
  auto` to run commands without being asked.
- **Docs:** [Agent YAML](../AGENT_YAML_SPEC.md) (Antigravity (Gemini)).
- **Upstream:** not proposed yet. It builds on the approval card of
  [#8497](https://github.com/omnigent-ai/omnigent/pull/8497), which is
  upstream and does not apply Omnigent policies.

## Must hold

- An Omnigent `tool_call` policy that denies `run_command` refuses it in every mode, without asking.
- A policy ASK asks the user even under `auto` or `bypassPermissions`.
- Without a mode, or in any other mode, a command no policy objects to asks on the card, as upstream does.
- When the policy check fails or answers something unknown, the command does not run.
- Other SDK tools are not gated by this series.

## Key code

- `omnigent/inner/antigravity_executor.py`: `_shell_command_verdict`, `_make_run_command_confirmer`
- `omnigent/inner/antigravity_harness.py`: `_ENV_PERMISSION_MODE`
- `omnigent/runtime/workflow.py`: `_build_antigravity_spawn_env`

## Tests

- `tests/inner/test_antigravity_executor.py::test_run_command_follows_policies_then_permission_mode`
- `tests/runtime/test_antigravity_spawn_env.py::test_permission_mode_threads_into_env_var`
