# claude-code-sandbox-models

Needs: none
Covers: f21b8fa71167760f

Claude Code in a sandbox whose provider lists gateway models offers only
Claude models in the session's model menu, side chats and New Chat. A
gateway-managed Claude Code fills its own picker with every model the
gateway serves (OpenAI, Google, Moonshot, Z.ai...), and picking one it
cannot run there left the turn spinning. The server filters the list, so an
editor viewing someone else's shared session sees the same rows as its
owner.

- **Turn on:** on by default; applies to `claude-native` sessions on a
  sandbox provider that advertises `default_models` without a bound profile.
- **Docs:** [Default model options](../../designs/MANAGED_SANDBOX_MODEL_SELECTION.md#default-model-options),
  [composer model picker](../../feature-map/composer.md).
- **Upstream:** proposed from `fix/claude-code-gateway-models` (not opened;
  upstream lists every row the CLI offers on purpose, [#7459](https://github.com/omnigent-ai/omnigent/pull/7459));
  fork issue [#68](https://github.com/Desidero/omnigent/issues/68).

## Must hold

- For `claude-native` on a managed host whose provider advertises `default_models`, without a bound inference profile, the session snapshot's `model_options` and `GET /v1/hosts/{id}/harnesses/claude-native/model-options` (`models` and `routable_models`) keep only rows whose `id` or `model` has a `claude`, `fable`, `opus`, `sonnet` or `haiku` segment (`sonnet_5`, `opus[1m]`, `system.ai.claude-opus-5-5[1m]`).
- The filter does not depend on the viewer: owner and shared-session editors get the same rows, from every route that returns a session snapshot (GET, PATCH, create), and a child without its own host is judged by the host it inherits.
- External (laptop) hosts, providers without `default_models`, bound profiles and other harnesses keep their full catalogs.
- New Chat's saved sandbox catalog for `claude-native` drops non-Claude rows on read, and reads as absent when none is left.
- `/v1/info`'s `inference_models` / `default_models` flags are unchanged.

## Key code

- `omnigent/models/claude_model_vocabulary.py`: `names_claude_model`, `claude_model_rows`
- `omnigent/server/managed_hosts.py`: `host_lists_default_models`, `_model_catalog_capability`
- `omnigent/server/routes/_sessions/orchestration.py`: `_get_session_snapshot`
- `omnigent/server/routes/hosts.py`: `get_host_model_options`
- `web/src/hooks/useSandboxSessionCatalog.ts`: `useSavedSandboxSessionCatalog`
- `web/src/lib/claudeNativeModels.ts`: `isClaudeModelOption`

## Tests

- `tests/test_claude_model_vocabulary.py::test_names_claude_model`
- `tests/server/routes/test_sessions_snapshot.py::test_claude_session_snapshot_offers_only_claude_rows_behind_a_sandbox_gateway`
- `tests/server/routes/test_sessions_snapshot.py::test_claude_child_snapshot_filters_rows_on_its_inherited_sandbox_host`
- `tests/server/integration/test_hosts_filesystem.py::test_host_model_options_keep_claude_rows_behind_a_sandbox_gateway`
- `web/src/hooks/useSandboxSessionCatalog.test.ts` ("from a saved Claude Code catalog")
