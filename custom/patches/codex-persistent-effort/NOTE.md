# codex-persistent-effort

Needs: none
Covers: ac2c64cb84fab0f2

Codex's Persistent mode (the reasoning effort `persistent`, for long-running
tasks) works in Omnigent on Codex models whose catalog lists it
(`gpt-6.3-astra` today): pick **Persistent (long-running)** in the effort menu
of a Codex session, set `reasoning_effort: persistent` on a `codex` or
`codex-native` agent, or run `/persistent` in the Codex terminal (Codex 0.178+),
which now mirrors to the session. A pick for a model without it is refused with
the model's levels.

- **Turn on:** on by default; pick it per session.
- **Docs:** [AGENT_YAML_SPEC.md](../AGENT_YAML_SPEC.md#executor) (executor effort), [composer.md](../../feature-map/composer.md) (`effort-picker`), [codex-API.md](../../omnigent/server/codex-API.md#codex-goal) (`/goal` and Persistent mode).
- **Upstream:** proposed from `feat/codex-persistent-effort`.

## Must hold

- `persistent` is outside the ranked effort ladder: nothing ranks, clamps or hotkey-cycles onto it.
- An explicit pick (codex-native picker, side chat, model and effort together, or a `codex` harness turn) applies only when the model's catalog lists it; otherwise it is refused with the model's levels and nothing changes.
- On codex-native, an effort inherited across a model switch or used as a launch default falls back to the listed level nearest the model's default.
- A terminal `/persistent` is stored on the session; non-Codex harnesses refuse it instead of mapping it onto their own ladder.

## Key code

- `omnigent/util/reasoning_effort.py`: `UNRANKED_EFFORTS`, `codex_advertised_efforts`, `unadvertised_unranked_effort_message`
- `omnigent/harnesses/codex_native/app_server.py`: `clamp_codex_effort_for_model`, `resolve_codex_effort_for_model`
- `omnigent/runner/native_controls.py`: `_apply_codex_native_settings_update`
- `omnigent/inner/codex_executor.py`: `_require_advertised_effort`
- `omnigent/server/routes/sessions/routes_core.py`: `_refused_effort_detail`
- `web/src/lib/composerModelLabel.ts`: `effortChoiceLabel`, `effortChoiceHint`, `UNRANKED_EFFORTS`

## Tests

- `tests/test_reasoning_effort.py::test_persistent_is_a_codex_only_unranked_effort`
- `tests/harnesses/codex_native/app_server/test_reasoning_effort.py::test_explicit_persistent_pick_is_refused_for_a_model_without_it`
- `tests/runner/test_app_sessions_native_events_lifecycle.py::test_codex_native_persistent_mode_follows_the_models_catalog`
- `tests/server/integration/test_codex_effort_forward_failure.py::test_persistent_mode_on_a_model_without_it_is_refused_with_the_reason`
- `tests/inner/test_codex_executor.py`
- `web/src/hooks/useComposerConfigCycleHotkeys.test.tsx`
