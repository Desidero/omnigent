<!-- Draft PR body for fix/claude-code-gateway-models; title: fix(server): offer Claude Code only Claude models behind a sandbox gateway -->
> Status: not filed. Open an issue first: #7459 made the Claude Code menu list every row the CLI's picker offers on purpose (it switched to `system.ai.glm-5-3` without sending inference), and this narrows that for `default_models` sandboxes. The issue should carry the evidence that a non-Claude pick there never answers. Codex-reviewed; its two findings (PATCH/create snapshots and inherited-host children served unfiltered rows) are fixed.

## Related issue

Closes #TODO (issue to be opened)

## Summary

In a managed sandbox whose provider lists gateway models (`default_models`), a gateway-managed Claude Code fills its own `/model` picker with every model the gateway serves: OpenAI, Google, Moonshot, Z.ai and others. The session's model menu, side chats and New Chat offered all of them. Picking a non-Claude one, a Kimi model for example, left the turn spinning, because Claude Code cannot run it through that gateway.

- **Server filter.** For a `claude-native` session on such a host without a bound inference profile, the session snapshot's `model_options` and `GET /v1/hosts/{host_id}/harnesses/claude-native/model-options` (`models` and `routable_models`) keep only rows whose `id` or `model` names Claude or a family alias (`opus`, `sonnet_5`, `opus[1m]`, `system.ai.claude-opus-5-5[1m]`). `names_claude_model` / `claude_model_rows` hold the rule, and `host_lists_default_models` is the gate.
- **Every viewer.** The filter runs on the server. An editor viewing someone else's shared session gets the same rows as its owner, although `/v1/hosts` does not list the owner's host to them. Every snapshot route (GET, PATCH, create) resolves the stores from the app when the caller passes none. A child without its own host, such as a side chat or sub-agent, is judged by the host it inherits.
- **New Chat.** A Claude Code catalog that New Chat saved from an earlier session drops its non-Claude rows when read.
- **Unchanged.** Laptop hosts, providers without `default_models`, bound profiles, other harnesses and the `/v1/info` flags (`provider_ui_capabilities` now reads them through `_model_catalog_capability`).

Related: #11857 covers the same symptom in the pre-launch preview behind a LiteLLM gateway. This PR covers the in-session list that Claude Code's own picker reports.

## Test Plan

- `tests/test_claude_model_vocabulary.py::test_names_claude_model` and `test_claude_model_rows_keeps_rows_naming_claude_in_id_or_model`: test the rule on gateway, Bedrock-style and alias spellings, and on GPT, Kimi and GLM ids.
- `tests/server/routes/test_sessions_snapshot.py::test_claude_session_snapshot_offers_only_claude_rows_behind_a_sandbox_gateway`: covers a default-models sandbox (filtered), a sandbox without default models (unchanged) and an external host (unchanged).
- `tests/server/routes/test_sessions_snapshot.py::test_claude_child_snapshot_filters_rows_on_its_inherited_sandbox_host`: a child without a host, read through a caller that passes the stores only on the app state.
- `tests/server/integration/test_hosts_filesystem.py::test_host_model_options_keep_claude_rows_behind_a_sandbox_gateway`: tests the host route for a sandbox and for an external host.
- `web/src/hooks/useSandboxSessionCatalog.test.ts` ("from a saved Claude Code catalog"): New Chat's saved catalog.
- `pytest` on the files above, `tsc -b`, and the pre-commit hooks.

Human check: on a server with a `default_models` sandbox provider, start a Claude Code session in a sandbox and open the model menu. It lists Claude models only. Share the session with edit access and open it as the other user; their model menu shows the same list. A Codex session in the same sandbox still lists its full catalog.

## Demo

- [ ] Visual demo attached below
- [x] Non-visual evidence provided below or in Test Plan
- [ ] Not applicable — no behavioral change

## Type of change

- [x] Bug fix
- [ ] Feature
- [ ] UI / frontend change
- [ ] Refactor / chore
- [ ] Docs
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

## Release notes

Should this change be included in the release notes? Choose exactly one.

- [ ] No — no noteworthy user-facing change.
- [x] Yes — include the entry in the Changelog section.

## Changelog

Claude Code sessions in a sandbox that lists gateway models offer only Claude models, so a pick can no longer leave the turn hanging
