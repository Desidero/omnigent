# feat(codex): support Codex Persistent mode as a reasoning effort

## Related issue

None yet: Codex added Persistent mode in 0.178 (openai/codex#67312).

## Summary

Codex offers **Persistent mode**, for long-running tasks, as the reasoning effort `persistent` on models whose catalog lists it (`gpt-6.3-astra` today; `codex debug models` shows each model's levels). Omnigent rejected the value everywhere: session create and update returned 400, so an in-TUI `/persistent` (Codex 0.178+) failed to mirror to the session, and the `codex` app-server harness refused it.

This treats `persistent` as a Codex-only effort that sits **outside the ranked ladder**, so nothing ranks, clamps or cycles toward it:

- **Vocabulary.** The shared session vocabulary accepts it (create, update, fork, terminal mirror). A new `codex` effort family gives the `codex` harness the OpenAI ladder plus Persistent mode; other OpenAI-ladder harnesses never receive it, and non-Codex harnesses refuse it instead of mapping it onto their own ladder (Pi would have turned it into `max`); the PATCH then returns 400 and keeps the previous effort.
- **Catalog gate.** An explicit pick (composer, side chat, or a model and effort sent together) applies only when the model's catalog lists it; otherwise, or when the catalog or current model cannot be read, it is refused with the reason, and the public PATCH returns that reason while keeping the applied settings. A side chat's saved effort, resent every turn, is not blocked by a catalog outage. On `codex-native`, an effort inherited across a model switch, or a launch default, falls back to the listed level nearest the model's default, as Codex does for saved settings. The `codex` harness checks the catalog before the turn and fails it clearly rather than letting Codex quietly run at the default effort.
- **UI.** Effort menus show **Persistent (long-running)** with a hover note on its token cost; the pill reads `Persistent`. Ctrl+Alt+E never cycles onto it. The REPL and the sub-agent tools accept it.
- **`/goal`.** Omnigent's `/goal` keeps setting a thread goal (`thread/goal/set`). Codex 0.178 makes the TUI's `/goal` turn on Persistent mode where available and starts new TUI chats without goal tools when the provider offers Persistent mode (openai/codex#67314, openai/codex#67315). Mapping Chat's `/goal` onto Persistent mode would drop the goal's objective, status and indicator, so this PR documents the relationship in `codex-API.md` and leaves any change to a follow-up.

Compatibility: `/v1/harnesses` now reports `effort: "codex"` for the `codex` harness. A web bundle older than the server shows no effort picker for `codex` sessions until it updates.

## Test Plan

- Unit: `tests/test_reasoning_effort.py`, `tests/test_harness_capabilities.py`, `tests/harnesses/codex_native/app_server/test_reasoning_effort.py` (unranked clamp, fallback without a usable default, strict pick with an unlisted model or unreadable catalog).
- Executor: `tests/inner/test_codex_executor.py::TestCodexExecutor::test_app_server_run_turn_gates_persistent_mode_on_the_model_catalog` (listed model under a gateway spelling, unlisted model, catalog error, closed transport left to recovery; a refused fresh thread replays history next turn).
- Runner: `tests/runner/test_app_sessions_native_events_lifecycle.py::test_codex_native_persistent_mode_follows_the_models_catalog` and `::test_codex_native_persistent_pick_without_a_current_model_is_refused`, `tests/runner/test_app_sessions_native_events_options.py::test_events_effort_change_refuses_codex_persistent_mode_on_pi_native`.
- Server/runner integration: `tests/server/integration/test_codex_effort_forward_failure.py` (refused pick with and without a model change, terminal mirror of `persistent` and its reset), `tests/server/integration/test_sessions_endpoints.py::test_patch_effort_rolls_back_an_effort_another_harness_refused`.
- Side chat: `tests/harnesses/codex_native/test_codex_native_side_chat.py::test_side_persistent_effort_needs_the_models_catalog_to_list_it`.
- Web: `useComposerConfigCycleHotkeys.test.tsx`, `SessionHarnessPicker.test.tsx`, `composerModelLabel.test.ts`, `sessionCapabilities.test.ts`.

Manual check: in a Codex session on `gpt-6.3-astra`, open the composer menu, pick **Persistent (long-running)** and send a long task; the pill reads `Persistent`. Switch to a model without it: the effort drops to that model's default. Pick Persistent again on that model, or `PATCH` it: the change is refused with the model's levels and the previous effort stays.

## Demo

- [ ] Visual demo attached below
- [x] Non-visual evidence provided below or in Test Plan
- [ ] Not applicable — no behavioral change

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
- [x] Integration tests added / updated
- [ ] E2E tests added / updated
- [ ] Manual verification completed
- [ ] Existing tests cover this change
- [ ] Not applicable

## Coverage notes

The live Codex e2e suite (`tests/e2e/test_codex_native_supported_efforts_e2e.py`) needs a CLI whose catalog lists Persistent mode; it is not extended here.

## Release notes

Should this change be included in the release notes? Choose exactly one.

- [ ] No — no noteworthy user-facing change.
- [x] Yes — include the entry in the Changelog section.

## Changelog

Codex sessions can use Persistent mode (long-running) on models that offer it, from the effort menu, agent specs, or the Codex terminal's `/persistent`

