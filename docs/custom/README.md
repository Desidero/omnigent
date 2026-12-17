# The custom patch series

This branch is upstream Omnigent plus a series of patches that are waiting to
land upstream or are kept locally. Each section below is one series, by name:
what it changes for you, how to turn it on, and where its usage docs live.
"Proposed from `<branch>`" names the contribution branch the patch goes
upstream from; "carried" means a copy of someone else's upstream pull request.
This page exists only on this branch; the build writes it from the notes of
the series it holds.

## admin-roster-ui

The config `admins:` roster names the first admins, and admins make or remove
everyone else on Settings > Members, under header, OIDC or accounts sign-in.
The page now lists users under header auth too, marks roster admins "from
config" (locked, since sign-in would promote them again), refuses to remove
the last admin, and asks before an admin removes their own role. Users appear
once the server has seen them, so under header auth a user must open the app
once before they can be made admin. The Databricks Apps entry point now passes
the config's `admins` and `allowed_domains` to the server, as `omnigent server`
and the Docker image do. Roster entries `group:<name>` are reserved for group
admins and ignored with a warning.

- **Turn on:** on by default; list the first admins under `admins:` in the server config.
- **Docs:** [admins.md](../admins.md); the Admin Roster section of
  [API.md](../../omnigent/server/API.md#admin-roster).
- **Upstream:** not proposed yet. Related upstream issues: https://github.com/omnigent-ai/omnigent/issues/12448, https://github.com/omnigent-ai/omnigent/issues/12449, https://github.com/omnigent-ai/omnigent/issues/15230, https://github.com/omnigent-ai/omnigent/issues/13067.

## agy-databricks-gateway-mode

Native agy (`omni agy`, antigravity-native) with a Databricks profile as the
Gemini default offers Auto mode, so safe commands run without asking. agy used
to reach the local Databricks adapter in its Gemini API-key mode, which has no
Auto mode: every tool call, even `echo`, needed approval. It now runs in agy's
enterprise gateway mode only: on top of upstream's gateway variables
([upstream #17810](https://github.com/omnigent-ai/omnigent/pull/17810)), the
launch lists the served models newest first, sets `AGY_LLM_GATEWAY_TIER_PRO` /
`_FLASH` / `_FLASH_LITE` (served models, so Auto mode's reviewer runs on a
model agy knows), passes no Gemini API key, and the session's `settings.json`
no longer selects `modelProvider: "gemini"`. Other agy setups are unchanged.

- **Turn on:** on by default for a `kind: databricks`, `native_gemini: true`
  provider that is the Gemini default; start a new session.
- **Docs:** "Databricks" in
  [Native agy credentials and gateways](../native-agy-gateways.md#databricks).
- **Upstream:** proposed from `fix/agy-databricks-gateway-mode`; upstream issue
  and pull request not opened yet.

## agy-gateway-model-pick

Native agy on a Databricks profile starts on a model that can run an agent turn,
and runs the model a session asks for. agy takes the first name in
`AGY_LLM_GATEWAY_MODELS` when a session names no model, and that list put the
image model `gemini-nano-banana-2.1` first, so unpinned sessions ran on it. A
session model such as `neon` reached agy's `--model` unchanged; agy rejected the
name and fell back to the same default without saying so. Gemini services whose
listing reports `function_calling: false` are now left out, and the session's
model is matched to a served name before agy starts: the exact name, its served
spelling, the newest model of a kind (`pro`, `flash`, `flash-lite`), or the
newest name with that word (`neon`). A model that matches nothing, or only
`gemini` or a number, fails the launch and lists the served names.

- **Turn on:** on by default for Databricks-backed agy; start a new session.
- **Docs:** "Databricks" in
  [Native agy credentials and gateways](../native-agy-gateways.md#databricks).
- **Upstream:** proposed from `fix/agy-gateway-model-pick` on top of
  `fix/agy-databricks-gateway-mode`; upstream issue and pull request not opened yet.

## agy-launch-workspace-trust

Native agy (`omni agy`, antigravity-native) asks "Do you trust the contents of
this project?" for each new folder. Omnigent remembers a yes per folder and host
([upstream #17743](https://github.com/omnigent-ai/omnigent/pull/17743)), but
sessions in new folders, worktrees and managed sandboxes still ask, and web
messages wait or fail until someone answers in the Terminal tab. A host can opt in to
trusting each session's launch folder in the isolated settings. Separately, a
copied onboarding marker that is not complete for every login type (for
example consumer-only) now gets every completion flag set, so the setup wizard
no longer reopens for enterprise, GCP and gateway logins.

- **Turn on:** `runner.antigravity_trust_launch_workspace: true` in the host's
  `~/.omnigent/config.yaml`; for managed sandboxes, under
  `sandbox.host_config.runner` in the server config. Off by default. Read at
  each launch; start a new session. The onboarding marker change is always on.
- **Docs:** "Startup prompts" in
  [Native agy credentials and gateways](../native-agy-gateways.md#startup-prompts).
- **Upstream:** proposed from `fix/agy-launch-workspace-trust`; upstream issue
  and pull request not opened yet. Fork issue:
  https://github.com/Desidero/omnigent/issues/134.

## antigravity-cooldown

The `antigravity` extra locks `google-antigravity` 0.1.23 instead of
upstream's 0.1.20, and the antigravity harness reads a turn's token usage from
`conversation.last_turn_usage`, which the newer SDK fills in place of
`Step.usage_metadata`.

- **Turn on:** on by default for installs that take the extra
  (`pip install "omnigent[antigravity]"` with the build's constraints).
- **Docs:** none (dependency re-lock and a fix). When a refresh conflicts in
  this patch's `uv.lock` hunk, do not merge it by hand: take the new base's
  `uv.lock` (`git checkout --ours uv.lock` during the rebase) and run
  `uv lock --upgrade-package google-antigravity`.
- **Upstream:** proposed from `fix/antigravity-cooldown` (upstream PR [#14704](https://github.com/omnigent-ai/omnigent/pull/14704)).

## antigravity-shell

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

## app-error-boundary

Upstream's render error fallback ("Unable to display …" with Try again) also
shows the error, the component stack and the path, with Copy details and
Reload.

- **Turn on:** on by default; shown only when rendering crashes.
- **Docs:** none (error screen).
- **Upstream:** drafted, not on a contribution branch yet.

## automation-compact-window

An automation can cap the context at which Claude Code auto-compacts in the
sessions it runs: `compact_window_tokens` (100,000 to 10,000,000; blank keeps
Claude's default), set in the REST API, the `sys_scheduled_task_create` and
`sys_scheduled_task_update` tools, or **Compact context at (tokens)** under the
dialog's Advanced settings. Each run's session, the continued session (such as a
trigger's polling session) and the sessions a run starts get it, on
`claude-native` (Claude Code's `autoCompactWindow` setting at launch) and
`claude-sdk` (per turn; a change relaunches the client with its history). Other
harnesses ignore it. In this build the window is kept in the `task_compact` side
store, not in a main-chain column.

- **Turn on:** on by default; nothing changes until an automation sets a window.
- **Docs:** [Automations: Creating an automation](../AUTOMATIONS.md#creating-an-automation) (Compacting Claude sessions sooner).
- **Upstream:** proposed from `feat/automation-compact-window` (issue and pull request not opened yet); patch 02 is fork-only storage and goes when the column lands upstream.

## automation-guard-shared-sessions

Automations run as their owner, so they follow the same rule as the owner's
memory, spaces and workflows: a session shared with edit or comment access can't change
its owner's automations. An agent in such a session (shared directly, through
its parent session, through the session a side chat was opened from, or
through its project) can no longer create, clone, update, run or delete an
automation, event-triggered ones included, edit the subscription of the
trigger that continues it, or set or cancel another session's timers; its own
session's timers keep working. A runner that names no calling session is
checked against every open session it serves, for automations, timers and
workflow writes, since automations run saved workflows. The proactive agent's
settings, prompt and run-now routes refuse requests sent for an agent. The web
UI and direct REST calls are unchanged.

- **Turn on:** on by default; there is no setting. `sys_reminder_set` is
  refused from such a session too, since it uses the same create route.
- **Docs:** "Sessions shared with edit or comment access" in
  [Automations](../AUTOMATIONS.md); `sys_workflow_save` in
  [Session journal](../session-journal.md).
- **Upstream:** not proposed upstream yet.

## chat-item-comments

Reply to labelled items in their cards, like comments on a document, and send
the replies together as one structured message the agent answers item by item.
A reply typed in an item's card is saved as a comment draft as it is typed and
shows there as pending; the composer's one send button takes the drafts along
with the typed message, or alone, and shows a bookmark and their count while it
does; commands and `!` shell inputs go alone.

- **Turn on:** on by default; type in the **Reply** box of an item's card.
- **Docs:** [Item labels in chat](../chat-item-labels.md) (Comment on items).
- **Upstream:** not proposed yet: there is no upstream issue or pull request.
  It is prepared on `feat/chat-item-comments`, to go up together with the
  labelled-items renderer of `chat-item-labels`.

## chat-item-labels

Bracketed labels such as `[Q2]` in chat become chips that preview the item
they refer to; `~~[Q2]~~` closes it, and an Open items bar lists what is still
open, puts the items the latest reply mentions first, and lets you dismiss
items. Agents get an instruction to label and close items.

- **Turn on:** on by default; labels render once a transcript uses them.
- **Docs:** [Item labels in chat](../chat-item-labels.md).
- **Upstream:** not proposed yet: there is no upstream issue or pull request.
  The first patch is prepared on `feat/chat-item-citations`; the latest-reply
  emphasis and dismissing items are kept here only.

## claude-code-sandbox-models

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

## claude-config-dir

claude-native and claude-sdk follow Claude Code's `CLAUDE_CONFIG_DIR` for
everything Omnigent reads and writes on Claude's behalf (settings, status line,
transcripts, trust, the sandbox's writable roots) instead of assuming
`~/.claude`.

- **Turn on:** on by default; set `CLAUDE_CONFIG_DIR` as you would for the
  Claude CLI.
- **Docs:** none of its own; the per-account login directories that rely on it
  are in [Model providers](../providers.md).
- **Upstream:** not upstream yet; tracked by issue [#7124](https://github.com/omnigent-ai/omnigent/issues/7124) (upstream PR [#9617](https://github.com/omnigent-ai/omnigent/pull/9617),
  which carried it, was closed without merging).

## claude-native-alias-pick

A Claude model picked in New Chat for a sandbox now launches. When the
sandbox's model list is not known yet, the picker offers Claude Code's
aliases (Opus, Sonnet, Haiku, Fable), while a gateway-backed session lists
only served ids such as `system.ai.claude-opus-5-5[1m]`. The pick used to
match no row, so the session started on the default model and the picker
reset it ("Opus isn't available in this sandbox"). An alias now names its
family's row: the family's default row, else the row the launch pins the
alias to, else the newest version, preferring the plain spelling over its
`[1m]` sibling.

- **Turn on:** on by default.
- **Docs:** none (a fix; the picker behaves as documented).
- **Upstream:** proposed from `fix/claude-native-sandbox-alias-pick` (pull request not opened yet).

## claude-native-capped-draft

In a short terminal a long message to Claude could be pasted but never sent: the
input box was cut off at the bottom, Omnigent no longer recognised it, and the
next message erased the text. The cut-off box is now recognised, and a message
that stays in it is reported as not delivered.

- **Turn on:** always on. Needs updated hosts.
- **Docs:** none (fix).
- **Upstream:** to be proposed from `fix/clipped-capped-composer`; not drafted yet.

## claude-native-coordinator-messages

A parent agent's follow-ups to a running Claude sub-agent appear in the
sub-agent's chat as "Message from parent agent".

- **Turn on:** on by default.
- **Docs:** none (fix).
- **Upstream:** proposed from `fix/claude-native-coordinator-messages`.

## claude-native-databricks-helper-refresh

A Claude Code session routed through a Databricks profile (a `kind: databricks`
provider, including a Databricks Sandbox's image profile) keeps working past
its first hour. Its `apiKeyHelper` was the token command ucode recorded, and
only a `databricks auth token` command was rewritten to mint for the profile;
a command that re-prints a cached token (ucode's token file, an exported
bearer) was installed as is, so after about an hour every turn failed with
"API Error: 401 Invalid Token · Please run /login". Such a command now runs
only after the profile's CLI mint, the credential broker (connect profile) and
the databricks-sdk mint all print nothing.

- **Turn on:** on by default for `claude-native` on the Databricks profile
  route.
- **Docs:** `gateway-token-refresh` in
  [Native harnesses](../../feature-map/native-harnesses.md).
- **Upstream:** proposed from `fix/claude-native-databricks-helper-refresh`;
  upstream issue and pull request not opened yet. Same failure as
  https://github.com/omnigent-ai/omnigent/issues/3970 (pi).

## claude-native-delegate-idle

A Claude lead session stops showing Working, and takes follow-ups without
Steer, once its turn ends while agent-team teammates keep running. Upstream's
background-agent hold ([#12561](https://github.com/omnigent-ai/omnigent/pull/12561)) does this for sub-agents; this series counts
teammates as background agents too.

- **Turn on:** on by default.
- **Docs:** none (fix).
- **Upstream:** proposed as an extension of upstream's [#12561](https://github.com/omnigent-ai/omnigent/pull/12561).

## claude-native-limit-menu

When a turn hits a usage limit, Claude shows an error and then a menu. The menu
made the session look as if it was working again for as long as it stayed open,
and whatever waited for the turn to end kept waiting. The session now stays
failed.

- **Turn on:** always on. Needs updated hosts.
- **Docs:** none (fix).
- **Upstream:** to be proposed from `fix/limit-menu-reads-running`; not drafted yet.

## claude-native-subagent-status

A Claude sub-agent that is still shown as working when its parent records its
result is settled then: idle for a completed result, failed for a failed one.
Without it, a sub-agent killed in the middle of a tool call stays "running"
until the forwarder's ten-minute mid-turn window runs out.

- **Turn on:** on by default.
- **Docs:** none (fix).
- **Upstream:** not proposed. Upstream fixed the other half of this series
  (a sub-agent in a long tool call stays "running") in PR [#13811](https://github.com/omnigent-ai/omnigent/pull/13811), so that half
  was dropped; the open upstream PR [#12411](https://github.com/omnigent-ai/omnigent/pull/12411) also touches this code.

## claude-native-teammates

Claude Code agent-team teammates show up as child sessions titled
"<name>: <description>", and their deliveries no longer appear as raw
`<teammate-message>` bubbles in the lead's chat.

- **Turn on:** on by default.
- **Docs:** none (fixes).
- **Upstream:** proposed from `fix/claude-native-teammate-children` and
  `fix/claude-native-teammate-delivery`.

## claude-sdk-auto-compact

Claude SDK sessions compact automatically when their context fills, even when
a user, project or local Claude setting has `autoCompactEnabled: false`.
claude-sdk now launches Claude Code with `autoCompactEnabled: true` in its
`--settings`, as claude-native already does, so a long-running session or a
continued automation no longer fails every turn with "Prompt is too long"
until someone runs `/compact`.

- **Turn on:** on by default. To keep auto-compaction off, set
  `DISABLE_AUTO_COMPACT=1` in the environment Claude Code starts with, or
  turn it off in managed policy.
- **Docs:** [Session compaction: Automatic compaction in Claude Code](../session-compaction.md#automatic-compaction-in-claude-code).
- **Upstream:** proposed from `fix/claude-sdk-auto-compact` (pull request not
  opened yet); mirrors https://github.com/omnigent-ai/omnigent/pull/14666 for
  claude-sdk.

## claude-sdk-web-tools

claude-sdk agents can use Claude Code's own WebSearch and WebFetch.

- **Turn on:** `native_tools: [WebSearch, WebFetch]` under the agent's
  `executor` (`executor.config.native_tools` in a directory bundle).
- **Docs:** [Agent YAML spec](../AGENT_YAML_SPEC.md) (Claude SDK built-in web
  tools).
- **Upstream:** not proposed yet: there is no upstream issue or pull request.
  It is prepared on `feat/claude-sdk-native-tools`.

## code-block-touch-selection

On a phone, selecting text in a chat code block or a shell command should
land on the text under the finger instead of between two lines, and drag
more smoothly in a popover (not yet confirmed on a device).

- **Turn on:** on by default.
- **Docs:** none (fix).
- **Upstream:** not proposed yet; prepared on `fix/code-block-touch-selection`, no pull request.

## codex-native-mode-instructions

A Default-mode Codex turn keeps Codex's own Default mode instructions instead
of having them replaced by the agent's developer instructions (the Plan toggle
already does this upstream).

- **Turn on:** on by default.
- **Docs:** none (fix).
- **Upstream:** proposed from `fix/codex-native-default-mode-instructions`.

## codex-persistent-effort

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

## codex-saved-sandbox-catalog

New Chat offers Codex the models its last sandbox session reported when the
server cannot list Codex models itself. The owner listing builds Codex rows
from the server's own Codex, so a server without one previewed nothing and
New Chat offered only Default. The preview now says why
(`harness_catalog_unavailable`, with the models the workspace serves), and
New Chat then uses the agent's saved sandbox session catalog, keeping only
rows the workspace still serves. A stopgap until the server can list Codex
models without a local CLI; until one Codex session has run, only Default
shows.

- **Turn on:** on by default.
- **Docs:** none (a fix; the preview's reason is in [Providers that list their owner's models](../../designs/MANAGED_SANDBOX_MODEL_SELECTION.md#providers-that-list-their-owners-models)).
- **Upstream:** not proposed; fork issue [#69](https://github.com/Desidero/omnigent/issues/69) (stopgap, not its proper fix).

## codex-ucode-profile-pin

Native Codex on a Databricks profile mints its gateway token for the profile
the provider names. Codex took its gateway URL and token command from ucode's
saved state for the workspace, and that command selects the profile ucode
chose at setup: without `--profile`, the first `~/.databrickscfg` profile for
the host, often `DEFAULT`. Codex then minted for the wrong profile, or got no
token, and failed with "The model provider's token command returned no usable
token". The recorded command is now pinned to the provider's profile the way
claude-native's is, and stays only as a fallback; ucode's gateway URL is kept.

- **Turn on:** on by default for `codex-native` on the Databricks profile route.
- **Docs:** `gateway-token-refresh` in
  [Native harnesses](../../feature-map/native-harnesses.md).
- **Upstream:** proposed from `fix/codex-ucode-profile-pin` on top of
  `fix/claude-native-databricks-helper-refresh`; upstream issue and pull request
  not opened yet.

## codex-workspace-model-catalog

A native Codex session on a Databricks profile offers, in its in-session model
picker, the models its workspace serves. Codex took its model list from the
gateway's `/models`, which can list only some of them (in one workspace, only
Kimi, GLM and DeepSeek), while Omnigent checks a launch pick against the
workspace's own listing. A session could therefore launch on a GPT model that
its picker then left out, and switching back to GPT mid-session was not
possible. The profile launch now adds each served model the gateway's list
lacks to the session's Codex catalog, with Codex's own metadata for it.
The two `codex debug models` probes this takes are cached on disk for 10
minutes, so repeat launches skip about a second each.

- **Turn on:** on by default for `codex-native` on the Databricks profile route.
- **Docs:** `model-and-effort` in
  [Native harnesses](../../feature-map/native-harnesses.md).
- **Upstream:** proposed from `fix/codex-workspace-model-catalog`; upstream issue
  and pull request not opened yet.

## creator-event-triggers

A session is told how the independent sessions it created are doing with the work it gave
them: which failed, wait for a person, came to rest, haven't started, or have ended their
turn with work still going. Nothing is set up and nothing asks for approval. Before, it had
to look for itself, and often noticed long after. A creator's message opens a request per
worker, a server-owned label on the creator; one hidden repeating session timer per creator
looks at the workers' current state and sends one short message of fixed text.

- **Turn on:** `OMNIGENT_FEATURES=creator_notices,session_timers,session_triggers` on the
  server (`creator_notices` is off by default). **Turn off:** remove it; each saved timer
  then drops its creator's requests and ends unsent. Before a rollback to a server without
  this series, turn it off and wait 5 minutes (30 if a creator is unreachable): such a
  server would send the timer's bare first line at every firing.
- **Also changes, feature on or off:** a session with a watch or a timer under 2 minutes set
  shows as having background work: the runner counts them in the report it already sends.
- **Known limits:** a server that dies right after sending tells the creator twice, one that
  dies between accepting a message and saving its request tells nothing. A worker that writes
  "started" and later ends quietly isn't told of, nor is a failed one started again after its
  request closed. One that never starts or loops is told of once, then looked at every 5
  minutes for good. Creators that are sub-agents or side chats are told nothing, no worker
  can opt out, and watches need a runner with this series. The docs list the rarer ones.
- **Docs:** [notices to a creator](../../omnigent/server/scheduled/README.md#notices-to-a-creator)
  and [session-orchestration.md](../../feature-map/session-orchestration.md).
- **Upstream:** not proposed yet. Related:
  [#19167](https://github.com/omnigent-ai/omnigent/pull/19167) (sub-agents only).

## credential-local-key

A trial or single-machine server with neither AWS KMS nor Vault can turn on
the credential store, and so the per-user connections built on it, with a key
the operator keeps in a file (AES-256-GCM). It is an explicit choice and never
a fallback. The trade-off: anyone who can read the key file and the database
can read every stored token, no decrypt is logged or revocable, and changing
the key means every user reconnects.

- **Turn on:** create the key (`(umask 077 && openssl rand -base64 32 > <file>)`),
  then set `OMNIGENT_CREDENTIAL_CIPHER=local` and
  `OMNIGENT_CREDENTIAL_LOCAL_KEY_FILE=<file>`, with no KMS or Vault key set.
- **Docs:** "Local key file (explicit opt-in)" in the
  [credential store design](../../designs/CREDENTIAL_STORE.md#local-key-file-explicit-opt-in);
  a pointer in the [MCP registry README](../../examples/mcp-registry/README.md#administrator-configuration).
- **Upstream:** not proposed, no contribution branch. Upstream's design says
  "There is no non-KMS fallback", so this needs a maintainer's agreement before
  a proposal; no open issue or pull request asks for a local key (searched
  2026-11-26). Open neighbours on the same builder:
  [#9887](https://github.com/omnigent-ai/omnigent/pull/9887) (Azure Key Vault),
  [#14901](https://github.com/omnigent-ai/omnigent/pull/14901) (KMS envelope
  encryption), [#13868](https://github.com/omnigent-ai/omnigent/pull/13868) (KMS region).

## databricks-apps-docs

Documentation only: what a Databricks App needs after the first deploy. How the
server config and the MCP registry reach the app, which config keys the Apps
entry point honours, turning on smart routing, the per-user Databricks
connection and its credential store (with an upgrade note for an app that
reached KMS through its own AWS config), sharing defaults, that sessions need
a host, telemetry, and deploy practicalities. It also gives the account
connection's refresh token lifetime and a harness setup that works in a
Databricks sandbox (no `inference:` binding, the extras, OpenCode,
Antigravity, a bootstrap, curating the picker). The routing example uses
`router_name: task_v3`. Needs `deploy-overlay` and
`kms-uc-service-credential`, whose settings it uses, and `admin-roster-ui`,
which makes the entry point honour `admins` and adds the Members page admin
actions it points to.
It also says how to turn on Factory on an App and why inbound webhooks
can't be assumed to reach one.

- **Turn on:** nothing to turn on.
- **Docs:** [Configuring the app](../../deploy/databricks/README.md#configuring-the-app)
  in the deploy guide.
- **Upstream:** not upstream yet and not proposed.

## databricks-apps-greenlet

The Databricks App's deploy-time lock now always installs greenlet, so the
OpenTelemetry SQLAlchemy instrumentor loads and SQL spans are recorded. That
lock resolves SQLAlchemy 2.1, which moved greenlet to its `asyncio` extra, and
nothing else the App installs pulls it in.

- **Turn on:** on by default for `deploy/databricks/deploy.py` deploys.
- **Docs:** none (no setting; SQL spans record as the tracing setup expects).
- **Upstream:** not proposed yet; an issue is drafted in `custom/proposals/databricks-apps-greenlet/issue.md`.

## databricks-sandbox-bearer-refresh

A Databricks Sandbox behind the Databricks Apps OAuth proxy keeps working after
it idles. Its proxy bearer (the owner's hour-long OAuth token) was renewed only
by start, resume and the keepalive, which stops one runner idle timeout after
the last work while the host stays connected; a runner launched later, such as
by an automation, presented an expired bearer and never connected. Now the
server renews the bearer before every runner launch on a managed host and every
5 minutes while its tunnel is up, over the tunnel, so the renewal is not
Sandbox activity and an idle Sandbox still stops. The git credential helper and
the Databricks credential broker send the bearer too. When the workspace
rejects the owner's refresh token, the launch says to reconnect Databricks and
an automation run records `owner_identity_unavailable`; a refresh that fails for
another reason keeps a still-valid token. Other failed automation launches
record why the runner didn't start. Cut on `databricks-token-refresh`, whose
resolver it extends.

- **Turn on:** on by default with the `databricks` sandbox provider and
  `proxy_bearer: true`.
- **Docs:** "Proxy bearer renewal" in the
  [Databricks Apps deploy guide](../../deploy/databricks/README.md);
  `current_proxy_bearer` / `refresh_proxy_bearer` in
  [Sandbox providers](../extending/sandbox_providers.md);
  [Automations](../AUTOMATIONS.md).
- **Upstream:** proposed from `fix/databricks-sandbox-bearer-refresh`; upstream
  issue and pull request not opened yet. Interim until
  https://github.com/omnigent-ai/omnigent/issues/11160 removes the
  launcher-written bearer.

## databricks-sandbox-model-catalog

With a Databricks sandbox selected, New Chat lists the models the signed-in
user's own workspace serves for the chosen harness (Claude Code, Claude SDK,
Codex, Pi; Pi with the workspace's open models and its own chat serving
endpoints), spelled as the harness's in-sandbox picker spells them, so a pick
is kept after launch instead of being reset to Default.

- **Turn on:** on with the `databricks` sandbox provider once Databricks
  account connections are configured; `GET /v1/info` then advertises
  `default_models` for that provider.
- **Docs:** [Providers that list their owner's models](../../designs/MANAGED_SANDBOX_MODEL_SELECTION.md#providers-that-list-their-owners-models),
  [Models in New Chat](../../deploy/databricks/README.md).
- **Upstream:** proposed from `feat/databricks-sandbox-model-catalog`.

## databricks-sandbox-multi-repo

A new session, a fork or a workflow session on a Databricks Sandbox can clone
up to 10 repositories, as on Kubernetes. Before, the pickers allowed one and
the server refused more for that provider. Each repository is cloned as a
sibling under `~/workspace/<name>`, one after another before the host starts,
and the agent starts in `~/workspace` (in the clone itself when there is one).
A stopped Sandbox keeps the checkouts and does not clone again on its next
turn; a Sandbox that replaces a lost one clones them all again. Features that
need a single Git checkout (worktrees, the composer's branch, finding a pull
request from the current branch) do not apply in the parent directory, as on
Kubernetes.

- **Turn on:** on by default with the `databricks` sandbox provider.
- **Docs:** "Several repositories" in the
  [Databricks Apps deploy guide](../../deploy/databricks/README.md);
  `multi_repo` under "Provider capabilities" in
  [Sandbox providers](../extending/sandbox_providers.md).
- **Upstream:** proposed from `feat/databricks-sandbox-multi-repo`; upstream
  issue and pull request not opened yet.

## databricks-token-refresh

When the workspace rejects a user's stored Databricks refresh token, a
Databricks Sandbox launch now says to reconnect Databricks instead of
"Connect Databricks first", which read as if the user had never connected.
Concurrent requests for one user share one refresh, so a token endpoint that
rotates refresh tokens no longer sees parallel refreshes invalidate each
other, and requests queued behind a rejected refresh fail at once.

- **Turn on:** on by default.
- **Docs:** [DATABRICKS_CONNECT.md](../../designs/DATABRICKS_CONNECT.md) (the Refresh paragraph).
- **Upstream:** proposed from `fix/databricks-token-refresh` (not filed yet); fork issue [#71](https://github.com/Desidero/omnigent/issues/71).

## delete-stops-runner

Deleting a session stops its host-launched runner once no remaining session
uses it.

- **Turn on:** on by default.
- **Docs:** [Sessions](../../feature-map/sessions.md) (`delete`).
- **Upstream:** proposed from `fix/delete-stops-runner`.

## deploy-features-list

`deploy/databricks/deploy.py --features a,b` deploys again. The list used to
go to the bundle as `--var features=a,b`, which the Databricks CLI splits on
commas, so any deploy naming more than one feature failed. It now travels as
`BUNDLE_VAR_features` in the environment of the `databricks bundle` commands.

- **Turn on:** on by default.
- **Docs:** none of its own (a fix); the variable is noted beside `--features`
  in [the Databricks Apps deploy guide](../../deploy/databricks/README.md).
- **Upstream:** not upstream yet and not proposed; upstream has the same bug.

## deploy-overlay

A Databricks Apps deployment keeps its own settings in one untracked YAML file
instead of hand-editing `databricks.yml`, `deploy.py` and `src/`: the
workspace host, extra `omnigent` extras for the app install (such as `kms`),
app env vars, env vars backed by a secret scope, and files for the app source.

- **Turn on:** `deploy.py --overlay deploy/databricks/deploy.local.yml`; a
  deploy without `--overlay` is unchanged.
- **Docs:** [Deployment overlay](../../deploy/databricks/README.md#deployment-overlay)
  in the deploy guide, and the quick deploy in [Databricks](../databricks.md).
- **Upstream:** not upstream yet and not proposed.

## docker-entrypoint-spaces

Spaces can turn on in the Docker image. Its entrypoint called `create_app`
without a space store, so `/v1/info` reported `spaces: false` even with
`spaces` in `OMNIGENT_FEATURES`. It now builds the same store as `omnigent
server`, in `spaces/` under the artifact directory (on the same persistent
volume) or at the config's `space_location`. A Databricks App keeps spaces in
its UC volume upstream and is not changed here.

- **Turn on:** `spaces` in `OMNIGENT_FEATURES`.
- **Docs:** [Docker: Spaces](../../deploy/docker/README.md#spaces), the
  `spaces` row of [Feature flags](../../designs/FEATURE_FLAGS.md).
- **Upstream:** proposed from `fix/docker-entrypoint-spaces` (issue and pull
  request not opened yet).

## entrypoint-stores

The Docker image and the Databricks Apps entrypoint build the Inbox, proactive
agent and shared-preference stores the way `omnigent server` does. Without
them those deployments report `inbox_items_available: false`, agents cannot
post to the Inbox, the proactive agent stays off, and the shared-preference API
(and anything stored through it, such as saved chat link rules) is never
mounted, even with `shared_preferences_authority_id` set.

- **Turn on:** on by default; the shared-preference store needs
  `shared_preferences_authority_id` in the server config, as with
  `omnigent server`.
- **Docs:** [shared-preferences-api.md](../shared-preferences-api.md) (which entrypoints mount the API).
- **Upstream:** proposed from `fix/databricks-docker-entrypoint-stores` (pull request not opened yet).

## event-trigger-line

An automation started by Omnigent events sends its prompt and the events as
JSON. The chat showed all of it as a message the user had written. It now shows
one muted line, such as "Watcher: 2 sessions stopped with an error", which opens
to what happened, the prompt and the events in full.

- **Turn on:** always on. Web app only.
- **Docs:** "Running on Omnigent events" in [AUTOMATIONS.md](../AUTOMATIONS.md).
- **Upstream:** to be proposed; not drafted yet.

## factory-role-host-picker

The project owner picks where each Factory role runs, in the role's
**Agent & model** settings: **Project default**, the sandbox option when the
server offers sandboxes, or one of the owner's online hosts with a **Folder**
there. So the Lead can run on a connected host while the other roles run in
sandboxes. Before, a role's host could be set only through the API. A role set
to the sandbox starts in a new sandbox in any project; upstream does that only
for a role without a host of its own in a project that runs on sandboxes.

- **Turn on:** on by default; the sandbox option needs managed sandboxes on the server.
- **Docs:** [Sessions](../../feature-map/sessions.md) (Factory **Team**).
- **Upstream:** proposed from https://github.com/Desidero/omnigent/tree/feat/factory-role-host-picker.

## factory-updates-ws-close

When a client drops the Factory updates websocket, the server closes it
without logging a `WebSocketDisconnect` traceback.

- **Turn on:** on by default.
- **Docs:** none (log noise only; no setting or documented behavior changes).
- **Upstream:** proposed from `fix/factory-updates-ws-close` (pull request not opened yet).

## gateway-request-tags

Requests to a Databricks Unity Gateway carry the session id and the session's
labels in the `Databricks-Ai-Gateway-Request-Tags` header, next to upstream's
CI tags and within its 4 KiB budget.

- **Turn on:** on by default for gateway providers;
  `OMNIGENT_GATEWAY_REQUEST_TAGS=0` in the host's (or CLI's) environment turns
  it off.
- **Docs:** [Databricks](../databricks.md) (Session request tags).
- **Upstream:** proposed from `feat/gateway-request-tags`.

## history-prefetch

History is read 300 items at a time, and older pages are fetched well
before a scroll-up reaches the top, so paging back through a long
transcript rarely waits. A seeking gesture keeps two pages fetched ahead
from five viewports out; a short window fetches its next page a second
after it opens. One gesture can page in at most 1,200 items with your hands
off. On a phone a fetched page waits for the pane to stop moving before it
lands, so it never stops a fling or snaps a bounce; once one lands at rest,
the next page already in memory lands too, so the next fling runs longer.

- **Turn on:** on by default.
- **Docs:** none (performance).
- **Upstream:** proposed from `fix/history-prefetch` (upstream PR [#13257](https://github.com/omnigent-ai/omnigent/pull/13257)).

## inert-history-loading

Loading an older page of history no longer moves the transcript: the row
where pages arrive keeps its place and height for as long as there is older
history, and its spinner shows only when a page is slow, so a page served
from memory flashes nothing. The Jump-to-top pill follows your own scrolling
(wheel, finger, keys, scrollbar) instead of every scroll offset change, so
it no longer blinks while the transcript holds your place.

- **Turn on:** on by default.
- **Docs:** none (fix).
- **Upstream:** proposed from `fix/inert-history-loading`.

## kms-uc-service-credential

The credential store's AWS KMS backend can sign with the short-lived AWS
credentials of a Unity Catalog service credential, so a server with no AWS
identity of its own (a Databricks App) can use KMS without static keys, an AWS
config file or a helper script. The credentials are renewed before they expire.

- **Turn on:** set `OMNIGENT_CREDENTIAL_KMS_UC_SERVICE_CREDENTIAL` to the
  service credential's name, next to `OMNIGENT_CREDENTIAL_KMS_KEY_ID` and
  `AWS_DEFAULT_REGION`; install the `kms` and `databricks` extras. Unset, KMS
  uses boto3's default credential chain as before.
- **Docs:** [Credential store](../../designs/CREDENTIAL_STORE.md)
  (Databricks identity → KMS) and the deploy guide's Databricks account
  connection.
- **Upstream:** not upstream yet and not proposed.

## lean-history-items

History pages carry only the head of long tool outputs, and expanding a tool
row fetches the full result. Needs `history-prefetch`.

- **Turn on:** on by default in the web app; API clients opt in with
  `tool_output=preview` on `GET /v1/sessions/{id}/items`.
- **Docs:** `omnigent/server/API.md` (List Session Items, Get Session Item).
- **Upstream:** proposed from `feat/lean-history-items` (upstream PR [#13259](https://github.com/omnigent-ai/omnigent/pull/13259)).

## link-chips

Links show what they point at, the way the chat would have written them: the
user's link rules, read in reverse, turn a pull request URL into `PR #84` (in
the session's repository; `owner/repo#84` elsewhere), a Jira URL into
`BST-2135`, an artifact into its title. A link label's chip shows its target
after the label, `L1 │ PR #84`, and a bare URL an open link label pins shows
as that chip. Rows in the Links list, the links of stored items and a stored
link's card show the kind's icon, the title, then the reference or host.
Links the rules know get their kind's icon in prose too, in the link colour.

- **Turn on:** on by default with the series; which links are recognised
  follows the rules in Settings → General → **Chat links**.
- **Docs:** [Chat link rules](../chat-link-rules.md) (How links show),
  [Item labels in chat](../chat-item-labels.md) (Links),
  [Open items](../open-items.md) (The item card) and
  [Preferences](../../feature-map/preferences.md) (`chat-link-rules`).
- **Upstream:** not proposed yet: it builds on `link-rules`,
  `open-items-links-compact` and the open items series, none of which is
  upstream.

## link-rules

Short references in chat messages (`BST-2135`, `PR #123`, `!123`,
`owner/repo#123`, `session:<id>`) render as links, from rules each user sets in
Settings and agents can change with approval. Git hosts are stored as `git`
rules (GitHub, GitLab, Azure DevOps, plus self-hosted ones); the session's
repository picks the one that links `issue #123`, `PR #123` and `!123`, and
GitHub links `owner/repo#123` in every session. In a git checkout, agents are
asked to say `issue #123` or `PR #123`. A bare `#123` is left to upstream's
built-in pull request links, which link it only to a pull request the session
already links; while any rule is on, the rules take the place of the built-in
`owner/repo#12` links.

- **Turn on:** GitHub, GitLab, Azure DevOps and session references are on by
  default. Edit, add (**Add git host** for GitHub Enterprise or a self-managed
  GitLab) or turn on rules in Settings → General → **Chat links**; saving needs
  `shared_preferences_authority_id` in the server config. A saved rule of the
  old `github` kind reads as the GitHub `git` rule. Agents use
  `sys_link_rules`, and each change waits for your approval.
- **Docs:** [Chat link rules](../chat-link-rules.md), [Server API](../../omnigent/server/API.md) (Chat Link Rules),
  [Shared preference operations](../shared-preferences-api.md), [Agent YAML](../AGENT_YAML_SPEC.md)
  (`tool_groups.link_rules`) and [Preferences](../../feature-map/preferences.md) (`chat-link-rules`).
- **Upstream:** not proposed yet: no pull request is open. It is to go up from
  `feat/chat-link-rules`, the git-reference part (issue and pull request
  notation, its instruction) from `feat/git-ref-notation`; the related upstream
  issue is [#11176](https://github.com/omnigent-ai/omnigent/issues/11176) (open).

## mcp-registry-icons

A service in the MCP registry file can set `icon`, an embedded SVG or PNG
(`data:image/svg+xml;base64,` or `data:image/png;base64,`, at most 16,384
characters), which the managed MCP picker shows in place of the plug. An SVG
is drawn in the muted text colour, so it follows the theme. Remote URLs and
payloads that are not an image of the named type fail registry validation.

- **Turn on:** add `icon` to a service in the `OMNIGENT_MCP_REGISTRY` file.
  Upgrade the server first, and remove the field before rolling back: a build
  without this series rejects it as an unknown key and fails startup.
- **Docs:** "Administrator configuration" in the
  [registry README](../../examples/mcp-registry/README.md#administrator-configuration);
  the picker in the [composer feature map](../../feature-map/composer.md).
- **Upstream:** not proposed from here. Upstream has its own issue for the same
  field, [#13294](https://github.com/omnigent-ai/omnigent/issues/13294) (open), and a draft pull request,
  [#13295](https://github.com/omnigent-ai/omnigent/pull/13295), that takes a wider set of values (https URLs,
  same-origin paths, and SVG, PNG or WebP data URIs, base64 or URL-encoded, up
  to 32 KB). Every value accepted here is accepted there, so this series can be
  dropped if that merges.

## mcp-registry-rpc-errors

When a registry MCP service answers with a JSON-RPC error, **Test connection**
in Settings → MCP and an agent's tool call show the service's error code and
message instead of "MCP request failed. Ask the server operator to check
diagnostics." The message is put on one line, cut to 300 characters, and
the request's own credential, bearer tokens, JWTs, `access_token`-style values
and long opaque strings are replaced by `[redacted]`. A message that reads like an authorization failure
(`invalid_grant`, a failed token exchange, `unauthorized`, ...) adds what to
do for the service's `auth`: reconnect the account, authorize the connection
with the service, or ask the operator. The server log says `failure=rpc` and
the code.

- **Turn on:** on by default wherever an MCP registry is configured.
- **Docs:** the test endpoint's errors in the
  [registry API](../../designs/MCP_REGISTRY_API.md#catalog-and-account-connections).
- **Upstream:** proposed from `fix/mcp-registry-rpc-errors`; no upstream
  issue or pull request yet. The upstream copy has its own provider-name map;
  this copy reuses `_PROVIDER_LABELS` from `mcp-sign-in-status`, which inserts
  at the same spot and is why this series needs it.

## mcp-registry-test-budget

**Test connection** in Settings → MCP no longer waits a minute or more on a
service that stalls. A service that answers a JSON-RPC request (such as
`initialize`) with an empty HTTP 202, which streamable HTTP allows only for
notifications and responses, fails at once with "MCP service accepted the …
request (HTTP 202) but never answered it", for tests and agent tool calls
alike; before, the MCP client waited out the service's whole `timeout`. Any
other stall is bounded by one budget: the service's `timeout` capped at 25
seconds, covering the credential lookup, discovery and the session close. A
test that runs out of time returns 504 saying the status is unknown. If
Settings gets no answer within 30 seconds, or gets a gateway's non-JSON 504,
it shows "Test timed out before the server answered; the result is unknown".
Agent tool calls keep the service's full timeout.

- **Turn on:** on by default wherever an MCP registry is configured.
- **Docs:** the test endpoint's statuses, budget and 202 handling in the
  [registry API](../../designs/MCP_REGISTRY_API.md#catalog-and-account-connections).
- **Upstream:** proposed from `fix/mcp-registry-test-budget`; no upstream
  issue or pull request yet.

## mcp-registry-tool-patterns

An entry in an MCP registry service's `tools` allowlist can be a pattern in
which `*` stands for any run of characters (`search_*`, `*_read`,
`get_*_by_id`), or `"*"` alone for every tool, so the registry file no longer
has to be regenerated each time a service adds a tool. The match is literal,
case-sensitive and anchored; exact names work as before. A pattern is checked
on every listing and call, not expanded once, so a tool the service adds later
is callable as soon as its name matches.

- **Turn on:** write a pattern in `tools` in the `OMNIGENT_MCP_REGISTRY` file
  and restart the server. Replace patterns with names before rolling back: a
  build without this series reads a pattern as an exact name that matches
  nothing, without an error.
- **Docs:** "Tool allowlist patterns" in the
  [registry README](../../examples/mcp-registry/README.md#tool-allowlist-patterns);
  one line in the [gateway design](../../designs/MCP_REGISTRY_GATEWAY.md).
- **Upstream:** not proposed, no contribution branch. No open upstream issue or
  pull request asks for patterns (searched 2026-11-26); upstream's design
  treats the exact allowlist as the administrator's review step. Neighbours on
  the same model: [#13295](https://github.com/omnigent-ai/omnigent/pull/13295)
  (icons, draft) and [#14064](https://github.com/omnigent-ai/omnigent/issues/14064)
  (Basic auth).

## mcp-sign-in-status

Settings → MCP and the launch picker show each managed MCP service's real
sign-in state for the signed-in user (Connected, Sign in needed, No sign-in
needed, Unavailable, Error) instead of "Connected" whenever a credential row
exists or the service needs none. The state is read from the stored account,
and an expired access token is refreshed first, so a lapsed or revoked sign-in
reads as Sign in needed; the MCP service is not contacted. Every card that
needs a sign-in has a **Sign in** button straight to the right flow (generic
OAuth, the shared GitHub connection, or the Databricks connection with a
workspace field), and a **Test connection** that fails because the credential
is missing or rejected turns into Sign in needed with that button.

- **Turn on:** on by default wherever an MCP registry is configured.
- **Docs:** "Sign-in status" in the
  [registry README](../../examples/mcp-registry/README.md#administrator-configuration);
  the catalog fields and the test failure body in the
  [registry API](../../designs/MCP_REGISTRY_API.md#catalog-and-account-connections);
  `managed-mcp-status` in the [composer feature map](../../feature-map/composer.md).
- **Upstream:** not proposed, no contribution branch. No open upstream issue
  or pull request covers the registry's status (searched 2026-12-05); the
  nearest are [#15475](https://github.com/omnigent-ai/omnigent/issues/15475)
  (a 403 state for host MCP servers) and
  [#12654](https://github.com/omnigent-ai/omnigent/pull/12654) (sign-in for
  host harness MCP servers).

## new-chat-project-prompt

Starting a new session asks which project it belongs to: the new-session hotkey,
the sidebar's New session links and ⌘K's New chat (either palette) open a
"Start a new session in…" picker with No project first, then every project.
On desktop it is shaped as the QuickPick ⌘K palette: same place and width, a
New session heading, Ctrl-N/Ctrl-P stepping. Picking one opens the composer
with that project's defaults. On a project's home page they don't ask: the
session starts in that project. Below the `md` breakpoint the prompt is a
bottom sheet without a search field.

- **Turn on:** on by default once you have a project; turn it off with
  Settings → General → Sessions → **Ask for a project when starting a session**
  (kept per device).
- **Docs:** [Composer](../../feature-map/composer.md) (`new-session-project-prompt`).
- **Upstream:** proposed from `feat/new-chat-project-prompt`,
  [#11397](https://github.com/omnigent-ai/omnigent/pull/11397) (draft, written
  when the prompt was a step of the one command palette); issue
  [#11083](https://github.com/omnigent-ai/omnigent/issues/11083). It no longer
  builds on `palette-new-chat-in-project`: the prompt is its own picker, so the
  two only meet in the feature map and the palette's test file.

## open-items-answers

Comments on stored open items join each item's thread: just before a
"Comments on N items" message is sent, the browser that sends it records each
stored item's comments as the user's replies, so the item shows as answered
in the Open items panel and to the agent in `sys_open_items_list` when its
turn starts. A stored item's chip opens a card that leads with the stored
item (title, a link item's URL as a link, detail, links), then its thread
from the store, each reply once, instead of sentences found in the chat,
with the chat excerpt folded last; a chip of a label written only in the
chat offers **Record**. The reply box and pending replies follow a stored
item's thread in its card and in its expanded panel row. **Comment and
close**, chosen per item beside Reply or in comment mode, also closes the
item, as the user, with the comment as its resolution.

- **Turn on:** on by default with `open-items-panel` and
  `chat-item-comments`, on a server that stores open items.
- **Docs:** [Open items](../open-items.md) (In the web UI: Reply in the
  thread, Comments join the thread, The item card, Record, Comment and close), [Item labels in chat](../chat-item-labels.md) (Comment on items).
- **Upstream:** not proposed yet; it follows
  https://github.com/omnigent-ai/omnigent/issues/14639, like the store.

## open-items-filters

The Open items panel gets a search box and one row of chips (Open,
Answered and Closed with counts, the kinds present, the topics in use) once
it holds five items or more, and groups items by status, topic or kind. The
grouping is remembered per browser; the search, chips and folds survive
closing the panel. On a phone the search stays first in the sheet and the
chips scroll sideways in one row; opening the panel does not focus the
search, so the keyboard stays down.

- **Turn on:** on by default with `open-items-panel`, on a server that stores
  open items; the chat-only panel is unchanged.
- **Docs:** [Open items](../open-items.md) (In the web UI: Groups, Search and
  filters).
- **Upstream:** not proposed yet; it follows
  https://github.com/omnigent-ai/omnigent/issues/14639, like the store.

## open-items-links-compact

The Open items bar of `chat-item-labels` becomes a compact button in the
session header, beside Agent info, with the number of open items as a badge;
it opens a popover on desktop and a sheet on phones. The panel also lists the
session's links: pages the agent's messages link to (first version:
`claude.ai` artifact links), collected without the agent doing anything, and
links pinned with a link label, `[L1] **Title** https://…`. A first version,
meant to be tried and revised.

- **Turn on:** on by default with the series; there is no setting, so leave
  the series out of a build to keep the bar.
- **Docs:** [Item labels in chat](../chat-item-labels.md) (Open items, Links,
  Loaded history only).
- **Upstream:** not proposed yet: there is no upstream issue or pull request,
  and `chat-item-labels`, which it extends, is not upstream either.

## open-items-panel

The Open items panel behind the session header's button, its badge and the
chat's label chips read the session's stored open items, kept live by
`session.open_items.changed`, instead of only the loaded chat text. A stored
item's label in the chat is only its anchor: the store alone decides its
state, and an expanded row shows its stored thread. A label the chat has but
the store does not is listed as "chat only", except, once a fork stores items,
one only its copied history mentions. People with edit access close
(one tap, or with a resolution), reopen and retopic stored items from the
panel, and import the chat's own labels into the store.

- **Turn on:** on by default on a server with `open-items-store`
  (`/v1/info` `open_items`); without it the panel reads the chat as before.
- **Docs:** [Open items](../open-items.md) (In the web UI, HTTP API),
  [Item labels in chat](../chat-item-labels.md) (Loaded history only).
- **Upstream:** not proposed yet; it follows
  https://github.com/omnigent-ai/omnigent/issues/14639, like the store.

## open-items-store

Open items (the questions, risks, findings, follow-ups and pinned links an agent raises) become
records of their session, in the `open_items` side store, with labels such as `Q7` that the server
allocates. Each item is a thread: the agent creates it with `sys_open_items_raise` (the only way to
create one) and writes it once in chat, where the label only points at it; the user's comments and
the agent's replies (`reply` on `sys_open_items_update`) and the resolution are stored on it. Agents
with the tools get one instruction for them in place of the text-label one. People read items
through `/v1/sessions/{id}/open-items` and may reply, close, reopen or retopic. Every write
publishes `session.open_items.changed`. Native Claude Code and Codex sessions run the three tools
without a default approval prompt. The web does not read the store yet: label chips and the Open
items bar still follow the chat text.

- **Turn on:** on by default; an agent opts out with `tool_groups.open_items: false`.
- **Docs:** [Open items](../open-items.md).
- **Upstream:** not proposed yet; it follows https://github.com/omnigent-ai/omnigent/issues/14639.

## open-items-toggle

A server-wide switch for open items and the item labels under them: the
`open_items` release feature, on by default. Turned off, agents get no item
guidance at all (neither the stored-items instruction nor the text-label one)
and no `sys_open_items_*` tools, the server serves no open-items routes, and
the web shows labels as plain text with no Open items button, bar, chips,
cards or comment drafts. Stored items are kept, so turning it back on
restores everything. Meant for trying another way to track a session's
items without these instructions in every prompt.

- **Turn on:** on by default. **Turn off:** `OMNIGENT_FEATURES=-open_items`
  on the server, then restart it (a host or a CLI launch with the same
  setting drops the tools and guidance too).
- **Docs:** [Open items](../open-items.md#turning-open-items-off),
  [Item labels in chat](../chat-item-labels.md).
- **Upstream:** not proposed: it switches off series that are not upstream.

## open-items-unread

Shows when the agent has answered in an item's thread and you have not read
it yet. The server keeps, per person and item, when they last saw the thread
(own replies count). While any item has a newer agent reply, the header's
open-items count turns blue (an empty blue dot when nothing is open).
The Open items panel leads with those items under **New replies** (dot, bold
title), offers a **New** chip and **Mark all read**, and their chat chips
get a corner dot. Expanding the row or opening the card marks it read, with
a **New** rule over its new replies until it folds or closes.

- **Turn on:** on by default with `open-items-answers` and
  `open-items-filters`, on a server that stores open items.
- **Docs:** [Open items](../open-items.md) (New replies; HTTP API).
- **Upstream:** not proposed yet; it follows
  https://github.com/omnigent-ai/omnigent/issues/14639, like the store.

## open-items-unread-sidebar

Shows, from the session list, which sessions have agent replies on open
items you have not read. A sidebar row with such items carries a small blue
dot after its title (how many in its tooltip), left off the open session's
row, and opens the session on its chat like any row; the collapsed
sidebar's button (the phone's menu button) has a blue dot while any other
session has some. The server keeps
each item's last agent reply time in plain beside its (maybe encrypted)
replies, records a person's own replies as reads, and counts per session in
SQL: `GET /v1/open-items/unread` and `open_items_unread` frames on
`WS /v1/sessions/updates`.

- **Turn on:** on by default with `open-items-unread`, on a server that
  stores open items.
- **Docs:** [Open items](../open-items.md) (New replies in the sidebar;
  HTTP API).
- **Upstream:** not proposed yet; it follows
  https://github.com/omnigent-ai/omnigent/issues/14639, like the store.

## palette-new-chat-in-project

Typing in the ⌘K command palette lists a "New chat in <project>" row for every
project; choosing one opens the new-session composer with that project's
defaults (`/?project=<name>`). Both palettes list the rows: the classic one and
the QuickPick one (`quick_pick_palette`).

- **Turn on:** on by default; the rows appear once you type in ⌘K.
- **Docs:** [Composer](../../feature-map/composer.md) (`palette-new-chat-in-project`).
- **Upstream:** proposed from `feat/palette-new-chat-in-project`,
  [#11394](https://github.com/omnigent-ai/omnigent/pull/11394) (draft, written
  before the QuickPick palette existed); its issue
  [#4409](https://github.com/omnigent-ai/omnigent/issues/4409) was closed by the
  stale bot. Upstream's
  [#14806](https://github.com/omnigent-ai/omnigent/pull/14806) (not ours),
  "New session in <name>" for the project in view only, was closed unmerged.

## pi-managed-model-match

A Pi model picked in New Chat for a sandbox is kept after launch when the
launched Pi lists the same `system.ai.` model under another provider name
(`omnigent-mlflow/system.ai.X` picked, `databricks-gemini/system.ai.X`
reported). Before, the launch check found no exact row, said the model
"isn't available in this sandbox" and reset the pick. The composer label and
the session's model picker resolve the pick to the same live row, so the
picker checks that row instead of adding the picked id as a "(current)" row.

- **Turn on:** on by default.
- **Docs:** none (a fix; the picker behaves as documented).
- **Upstream:** not proposed; fork issue [#66](https://github.com/Desidero/omnigent/issues/66) (this is its first fix only).

## pr-refresh-main-checkout

A session started in a repository's main checkout (not a worktree) keeps
looking for pull requests at every turn end, so one opened after its first,
empty refresh shows up without anyone opening the Pull Requests panel.

- **Turn on:** on by default.
- **Docs:** none (fix).
- **Upstream:** carried from another contributor's open pull request, https://github.com/omnigent-ai/omnigent/pull/14515 (closes https://github.com/omnigent-ai/omnigent/issues/12844); drop the series once it merges.

## pr-watch

A session watches its pull requests: while it is idle, the server wakes it with
one message about failed checks, comments and reviews from the repository's
owners, members and collaborators, and merge conflicts, until each PR is green,
merged or closed. Chosen from **Watch PRs** in the composer bar (all of the
session's PRs, or single ones) or **Watch until green** in the Pull Requests
panel. Upstream's new pull request page (`pull_requests_v2`) has no
**Watch until green** switch yet; the composer's **Watch PRs** works with it.

- **Turn on:** `OMNIGENT_FEATURES=pr_watch` on the server (off by default). `OMNIGENT_PR_WATCH_INTERVAL_S` (90, at least 15) and `OMNIGENT_PR_WATCH_MAX_WAKES` (10, at most 50) tune it.
- **Docs:** [PR watch](../../feature-map/pr-watch.md).
- **Upstream:** not proposed upstream yet. Upstream has the turn-end PR refresh, owner-only PR changes (https://github.com/omnigent-ai/omnigent/pull/14896), trigger automations and timers (https://github.com/omnigent-ai/omnigent/pull/14760); none of them tells a session about its own PRs.

## project-default-mcp-servers

Projects store the MCP registry services their new sessions start with, next
to their default agent, model and effort. New Chat in the project starts its
MCP picker from them, and API and agent creates filed in the project with an
explicit `project_id` get them too; services the registry no longer offers
are dropped instead of failing the create, Factory role starts included.

- **Turn on:** on by default where the MCP registry is configured; Project
  settings → **MCP services**.
- **Docs:** [MCP registry API](../../designs/MCP_REGISTRY_API.md#project-defaults),
  the composer feature map (`project-session-defaults`, `managed-mcp-picker`)
  in [Composer](../../feature-map/composer.md), and `omnigent/server/API.md`
  (Create From Existing Agent, `mcp_registry_services`).
- **Upstream:** proposed from `feat/project-default-mcp-servers`.

## queue-combine

When two or more adjacent queued messages can merge, the queue strip offers
**Combine** (one message: texts joined by a blank line, attachments kept) and,
where rows can be steered, **Send all** (combine, then steer the queue). Side
chats have the same actions.

- **Turn on:** on by default.
- **Docs:** [Queue and steer design](../QUEUE_STEER_DESIGN.md) ("Queue-wide actions") and [Composer](../../feature-map/composer.md) (`queue-combine`).
- **Upstream:** not proposed upstream yet.

## reconnect-keeps-history

Scrolled up in a conversation when the connection drops, you keep the
history you were reading: after a long gap the client reads back far enough
to reach what it had, instead of replacing everything with the newest
window of items.

- **Turn on:** on by default.
- **Docs:** none (fix).
- **Upstream:** proposed from `fix/reconnect-keeps-history`.

## relay-drain-before-wait

A terminal's program-status relay exits with its terminal on macOS instead
of staying behind forever. When the terminal closed, the relay stopped
reading the inner PTY, SIGKILLed its child and waited for it without a
limit. A child that writes through a reopened `/dev/tty` (as libuv- and
Bun-based CLIs such as Claude Code do) cannot finish exiting on macOS while
its tty output is unread and the PTY master is open, so the relay and its
child waited on each other and each pair kept a PTY and both processes until
reboot ([#14232](https://github.com/omnigent-ai/omnigent/issues/14232)). The
relay now drains the PTY during its 2 s grace period, closes it after the
SIGKILL and before waiting, and waits at most 2 s. The bounded wait follows
[#14233](https://github.com/omnigent-ai/omnigent/pull/14233), which adds only
that and so still holds the PTY open on macOS.

- **Turn on:** on by default.
- **Docs:** none (fix).
- **Upstream:** proposed from `fix/relay-drain-and-close-before-wait` (pull request not opened yet); issue [#14232](https://github.com/omnigent-ai/omnigent/issues/14232); related pull request [#14233](https://github.com/omnigent-ai/omnigent/pull/14233).

## remember-opened-parts

What you open in a reply (a tool card or tool group, the "Worked for" fold,
reasoning, a long prompt) stays open when the reply scrolls far out of view
and back. Before, the virtual transcript's remount closed it all, and the
reply came back at a different height under you.

- **Turn on:** on by default.
- **Docs:** none (fix).
- **Upstream:** proposed from `fix/remember-opened-parts`.

## routing-honors-explicit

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

## sandbox-catalog-smart-routing

New Chat offers Smart Routing and **Route sub-agents** with a sandbox whose
provider lists models (`default_models`) but has no bound inference profile.
Before, it treated that advisory catalog like a bound profile: Smart Routing
was hidden and Route sub-agents said "Not available with a bound inference
profile", although the server refuses routing only for a bound profile.

- **Turn on:** on by default.
- **Docs:** none (a fix; the menus behave as documented).
- **Upstream:** not proposed; fork issue [#67](https://github.com/Desidero/omnigent/issues/67).

## sandbox-connection-gate

On a server whose sandbox provider launches each sandbox as the signed-in user
(the Databricks provider), the New session host menu shows that provider
disabled until the user has connected the account, with a row under it that
opens Settings → Sandbox Integrations, and Start is blocked with the same
reason while that sandbox is the pick. Before, the option was offered to
everyone and the refusal arrived only after Start. The server's refusal is
unchanged; the gate is a hint in one picker.

- **Turn on:** on by default wherever a launchable provider declares an owner
  connection; nothing to configure.
- **Docs:** `sandbox-connection-gate` in the
  [composer feature map](../../feature-map/composer.md); "Sandbox" in the
  [Databricks Apps deploy guide](../../deploy/databricks/README.md).
- **Upstream:** not proposed, no contribution branch. No open upstream issue or
  pull request covers it (searched 2026-11-26); the nearest,
  [#11160](https://github.com/omnigent-ai/omnigent/issues/11160) (drop the
  Sandbox proxy bearer), is about something else.

## session-history-paging

Agents can list sessions by recent activity, and page through a session's
whole history, forward from the start or from a saved cursor.

- **Turn on:** on by default; new optional arguments on `sys_session_list`
  (`updated_after`, `order_by`) and `sys_session_get_history`, and
  `updated_after` on `GET /v1/sessions`.
- **Docs:** [Agent YAML spec](../AGENT_YAML_SPEC.md) (session read tools) and
  `omnigent/server/API.md` (List Sessions).
- **Upstream:** not proposed yet: the feature request is not opened and there
  is no pull request. It is prepared on `feat/session-history-paging`.

## session-labels-ui

View and edit a session's labels in the web UI, delete labels through the API
(a `null` value), and give projects default labels for the sessions created in
them; a `null` label on create leaves that project default off.

- **Turn on:** on by default; the Labels section of the session info popover,
  Project settings → **Default labels**, and the new-session composer's **+**
  menu → Labels.
- **Docs:** [Sessions](../../feature-map/sessions.md) (`labels`) and
  `omnigent/server/API.md` (Create From Existing Agent, Bind Session Runner).
- **Upstream:** proposed from `feat/session-labels-api` and
  `feat/session-labels-ui`.

## session-telemetry

Every span of a turn carries session metadata (title, labels, project, agent,
git branch and remote, workspace, host name), and the agent span records the
model and reasoning effort the turn asked for and ran with, falling back to
the session's and the agent's configured model when the harness reports none.

- **Turn on:** with telemetry on (`OMNIGENT_TELEMETRY_ENABLED`); the session
  title also needs `OMNIGENT_OTEL_CAPTURE_CONTENT`.
- **Docs:** `designs/OBSERVABILITY.md` (Model and effort attributes, Session
  attributes) and [Databricks](../databricks.md) (Which model and effort a
  turn ran with).
- **Upstream:** proposed from `feat/turn-model-effort` and, stacked on it,
  `feat/session-telemetry`.

## show-space-phone-menu

On a phone, **Show space…** in the session menu opened a flyout past the right
edge of the screen, so only the first letter of each space's name showed. The
list now replaces the menu's contents, with Back.

- **Turn on:** always on for phones; desktop keeps the flyout. Web app only.
- **Docs:** the space panel entry in [sessions.md](../../feature-map/sessions.md).
- **Upstream:** to be proposed; not drafted yet.

## side-schemas

Infrastructure for other series, nothing a user sees: a feature outside the
main Alembic chain can keep its own tables as a side store, with its own
revisions and version table, in the schema `omx_<name>` on PostgreSQL and
CockroachDB and as `<name>_<table>` tables on SQLite and MySQL. The store
migrates itself on first use, after the main bootstrap; deleting a
conversation tells each registered store which conversations went, and a fork
that copied history tells each store that copies rows for forks. It adds no
tables of its own.

- **Turn on:** nothing to turn on; a series registers a store.
- **Docs:** [side stores](../extending/side_schemas.md).
- **Upstream:** not proposed; upstream adds tables through its own chain.

## sidebar-updated-filter

A sidebar filter for sessions updated recently (**Updated**: 24 hours, 3, 7
or 30 days), with a chip beside the filter button while it is on.

- **Turn on:** on by default; choose a window under **Updated** in the
  sidebar's filter menu. Saved per device.
- **Docs:** [Sessions](../../feature-map/sessions.md) (`updated-filter`).
- **Upstream:** not proposed yet; no pull request or pushed branch. Upstream
  retired its unused `sidebar_saved_views` flag and has no update-time filter.

## space-action-filter

A space session reads its action list after every restart, and the list only
grows. Agents now get just their own user's unfinished actions unless they ask
for more, updating an action returns only its ID, state and version, and the
`Space action` message carries the version, so the first update needs no list.

- **Turn on:** on by default. A host on an older version keeps the long lists until it is updated.
- **Docs:** "Action ledger" in [SPACES.md](../../designs/SPACES.md) and
  "Working as a space session" in the
  [space skill](../../omnigent/resources/skills/space/SKILL.md).
- **Upstream:** proposed from `feat/space-action-filter`; pull request drafted, not opened yet.

## space-hand-over

A space's open page loads a new version by itself and keeps what the viewer
typed. The new version starts out of sight, takes the old page's state over
once the viewer pauses, and only then takes its place. If anything goes wrong
the old page stays, with everything in it, and offers Reload.

- **Turn on:** the page calls `client.page?.keepState({ save, restore })` when its
  script starts. Pages without the call keep the Reload bar. Server and web app only.
- **Known limits:** not in another person's space whose page can read the viewer's
  sessions or tickets, since their permission covered one version.
- **Docs:** "Publishing while the space is open" in [SPACES.md](../../designs/SPACES.md) and
  `keepState` in the space skill's
  [SDK reference](../../omnigent/resources/skills/space/references/sdk.md).
- **Upstream:** to be proposed from `feat/space-hand-over`; not drafted yet.

## space-item-links

A link can name one record of a space: `/space/<id>?item=<record id>`, or
`space:<id>/<record id>` in a chat message. It opens the space at that record,
in place when the space is already on screen.

- **Turn on:** the space's page listens with
  `client.navigation.onOpenItem`; other pages just open. Server and web app only.
- **Docs:** "Links to one record" in the space skill's
  [SDK reference](../../omnigent/resources/skills/space/references/sdk.md), and
  [chat-link-rules.md](../chat-link-rules.md).
- **Upstream:** to be proposed; not drafted yet.

## space-links-phone

A web link in a space no longer does nothing in the phone apps. The space's
click reaches Omnigent as a message, too late for a new window, and the call
used to report success anyway. In the phone apps, in a browser that blocks
the new tab, and when Omnigent didn't recognize the click, it now shows a bar above the space with the destination and
the full address, **Open** and **Copy address**. In the phone apps, a space's
links to Omnigent's own pages (`display: "tab"`) open in place, with Back to
the space. Desktop browsers that allow the tab and the desktop app are
unchanged. The bar was confirmed on an iPhone (2026-12-26); the missed-click cases are not yet.
A space's action (its Send button, say) failed the same way: a swipe on Omnigent's own page no longer hides
the next click in the space, and an action whose click is still missed asks in a bar with **Send** and **Don't send**. A space's link to another space on the same server opens in the app instead of a new tab.

- **Turn on:** on by default; needs only the web UI, no new phone app.
- **Docs:** "Navigation" in the space skill's
  [SDK reference](../../omnigent/resources/skills/space/references/sdk.md), and
  "Actions need a gesture" in [SPACES.md](../../designs/SPACES.md).
- **Upstream:** proposed from `fix/space-links-phone`; upstream issue and pull request not opened yet. The call came with https://github.com/omnigent-ai/omnigent/pull/16483.

## space-named-sessions

A space's page can send an action to several of the viewer's sessions by name,
each with its own params, from one click. Before, everything went to the one
space session, which had to pass it on. What can't go to its session (not
allowed, gone, offline) goes to the space session instead.

- **Turn on:** the page calls `client.agent.requestEach(action, requests)`. The viewer
  allows each session once per space; Space details takes it back. Upgrade hosts too: their
  agents need the new space skill.
- **Known limits:** one click covers one call of up to 10 sessions. A retry after a lost
  answer can bring the same session the same message twice, with the same action ID.
- **Docs:** [SPACES.md](../../designs/SPACES.md) ("One click may also send") and the space
  skill's [SDK reference](../../omnigent/resources/skills/space/references/sdk.md) and
  [named sessions](../../omnigent/resources/skills/space/references/named-sessions.md).
- **Upstream:** to be proposed from `feat/space-named-sessions`; not drafted yet.

## space-outdated-page

Publishing a new version of a space used to cut off everyone who had it open:
the server refused the old page's next record call, and the web app then refused
everything else it asked for, so typed answers could only be lost. Now the old
page keeps saving, sending actions and opening links under the new version's
rules, and is refused only for a collection the new version no longer has.

- **Turn on:** always on. Server and web app only; hosts need no update.
- **Docs:** "Publishing while the space is open" in [SPACES.md](../../designs/SPACES.md) and "When a new version is published while the page is open" in the space skill's
  [SDK reference](../../omnigent/resources/skills/space/references/sdk.md).
- **Upstream:** to be proposed from `fix/space-outdated-page`; not drafted yet.

## space-panel-safe-area

In the phone apps a space opened without a session drew its controls under the
clock and the Dynamic Island, where they can't be tapped. It now starts below
them, like a space opened over a session. **Show <space>** on New session sits
below the header there too, also on a tablet with the sidebar open.

- **Turn on:** always on in the phone apps. Web app only.
- **Docs:** none (fix).
- **Upstream:** to be proposed; not drafted yet.

## space-pinned-button

On a phone the pinned spaces were only in the sidebar, two taps away. The top bar
now has a button for them, in a session and on an open space. With one pinned it
opens that space; with several it lists them.

- **Turn on:** pin a space. Phones only; web app only.
- **Docs:** the pinned spaces entry in [sessions.md](../../feature-map/sessions.md).
- **Upstream:** to be proposed; not drafted yet.

## space-send-first

A click in a space no longer waits for its session to start. A session that has
stopped took many seconds to answer, and closing the page meanwhile could lose
the rest of the send. Now the server answers after at most a second, wakes the
session and delivers the message by itself.

- **Turn on:** nothing to do. The web app asks for it with a header on each send from a space;
  messages typed in a chat are unchanged.
- **Known limits:** a session that can't be started after the answer already has the action, so it
  doesn't go to the space session instead: that chat shows the message with an error and the action
  turns interrupted. A server that crashes in those seconds loses the message, and the action turns
  interrupted. With several servers, only the one waking the session shows the action as queued
  for longer than two minutes.
- **Docs:** [SPACES.md](../../designs/SPACES.md) ("A session that has stopped") and
  [API.md](../../omnigent/server/API.md) (`x-omnigent-answer-early`).
- **Upstream:** to be proposed after `space-named-sessions`; not drafted yet.

## spaces-sql-to-volume

A Databricks App that kept spaces in its database (the `omx_spaces` tables of
the earlier database space store) serves them from the Unity Catalog volume
store on this base and no longer reads those tables. `omnigent debug
copy-spaces-to-volume` copies every live space (same ID, owner, registration,
name and creation time), its files and each user's own space files into the
volume, once: it only reads the tables, only adds to the volume (create-only,
nothing overwritten), and records each scope copied whole so later runs skip it.

- **Turn on:** run `omnigent debug copy-spaces-to-volume --app-env` once, offline (one
  process, the old app stopped, the upgraded app not serving yet), in the
  app's environment (or with `--database-url`, `--lakebase-endpoint` and
  `--volume-root` from a workstation); `--dry-run` only counts.
- **Docs:** [Databricks Apps: Moving spaces from the database store](../../deploy/databricks/README.md#moving-spaces-from-the-database-store), [Spaces: Extension points](../../designs/SPACES.md#extension-points),
  and the command's `--help`.
- **Upstream:** not proposed; it moves data out of a store upstream never had.

## spawn-names-aliases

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

## subagent-only-routing

A Claude Code or Codex session keeps the model you picked and lets Smart
Routing choose the model of each sub-agent it starts. Before, the CLI's own
sub-agents (Claude Code's `Agent`/`Task`, Codex's `spawn_agent`) were routed
only on a session launched on Smart Routing, which also routes the session's
own model.

- **Turn on:** needs Smart Routing on the server (without it the row is hidden). In the new-session composer,
  pick a Claude Code or Codex model and check **Route sub-agents** at the top of
  the model menu, beside Smart Routing, or create the session with
  `subagent_routing_override: "on"`. The same row in the session's model menu
  turns it off and on; while it is on, the composer chip and the session header
  say **sub-agents routed**. The gate is installed
  by the host when the session launches, so hosts need this build; a session
  created without the option routes child sessions only if its switch is
  turned on later. Refused on a session with a bound inference profile.
- **Docs:** [Composer](../../feature-map/composer.md) (`route-sub-agents`) and
  `subagent_routing_override` in the [API reference](../../omnigent/server/API.md).
- **Upstream:** not upstream yet; tracked by issue [#14897](https://github.com/omnigent-ai/omnigent/issues/14897).

## subagent-results

A parent agent hears of every result its sub-agent produces for it. A
sub-agent often ends its turn to wait for something it started (a background
command, a timer, its own sub-agent), reports that, and carries on by itself
when it finishes. The parent used to get only the first report and could wait
for hours for the real one; each later result now reaches it too, under the
same request. A turn that a person or another session prompted is not sent to
the parent. The first result is sent at once; a later one that leaves a
background command running is held for at most five minutes, and only the
newest is sent. A sub-agent the server still sees working is no longer
reported as failed because its start signal was lost.

- **Turn on:** always on, no flag or setting.
- **Known limits:** covers sub-agents only (for a session started on its own, see
  `creator-event-triggers`), and not a parent whose session has stopped. Only Claude reports commands that still run, so a Codex sub-agent
  wakes its parent at once even with one running. Codex and SDK sub-agents are
  covered when they run in the parent's own runner. After a runner restart a
  result can arrive twice.
- **Docs:** the sub-agent rules in
  [session-orchestration.md](../../feature-map/session-orchestration.md).
- **Upstream:** patch 01 is carried from
  [#19167](https://github.com/omnigent-ai/omnigent/pull/19167) and patch 03,
  with fixes, from [#18636](https://github.com/omnigent-ai/omnigent/pull/18636)
  (neither ours, both open); drop each once it merges. Patch 02 is not
  proposed yet.

## subscription-accounts

Several Claude or Codex subscription accounts on one host: pick the account a
new session runs on, give a project a default account, switch a running Claude
session to another account, keep Claude token accounts that share one
`~/.claude`, and let agents start a child session on another account.

- **Turn on:** add entries to `providers:` in `~/.omnigent/config.yaml` with
  `config_dir` (own login) or `token_ref` (shared login), or run
  `omnigent setup` and add another account. The **Account** menu appears once
  a harness has more than one provider.
- **Docs:** [Model providers](../providers.md); the menu in
  [Composer](../../feature-map/composer.md) (`account`) and child accounts in
  [Native harnesses](../../feature-map/native-harnesses.md) (`child-account`).
- **Upstream:** not proposed yet: carried here while the design is discussed on
  upstream issue [#503](https://github.com/omnigent-ai/omnigent/issues/503) (open). The contribution branch is
  `feat/subscription-accounts`; no pull request is open from it.

## tanstack-virtual-3-20

Moves `@tanstack/react-virtual` to 3.14.34 (virtual-core 3.20.0), the
release with chat mode: `anchorTo: "end"` anchoring, end pins gated by
`scrollEndThreshold`, `scrollToEnd` with `onSettled`, and iOS holds for
corrections made while a finger or fling owns the scroll. No behaviour
change on its own; the transcript series use it.

- **Turn on:** on by default.
- **Docs:** none (dependency bump).
- **Upstream:** not proposed; upstream takes the release once it is past the cooldown.

## telemetry-attribution

Exported spans carry the runner (`omnigent.runner.id`), the host
(`omnigent.host.id`, a resource attribute) and, when you opt in, the acting
user (`enduser.id`).

- **Turn on:** with telemetry on (`OMNIGENT_TELEMETRY_ENABLED`), runner and
  host need nothing more; set `OMNIGENT_OTEL_CAPTURE_USER=true` for the user.
- **Docs:** `designs/OBSERVABILITY.md` (Configuration: the variable table and
  actor attribution) and [Databricks](../databricks.md) (Reference: env var
  summary).
- **Upstream:** proposed from `feat/span-attribution`.

## tolerate-retired-preferences

A stored shared preference of a kind this build doesn't know, such as one a
parked or newer series saved, no longer makes every read of that user's
preferences fail with a 500. Reads skip it and log the kind once; the row
stays stored for a build that knows it, and writing an unknown kind is still
refused.

- **Turn on:** on by default.
- **Docs:** none (fix).
- **Upstream:** not proposed upstream yet.

## transcript-anchor-fix

On an iPhone, Jump to latest (or any pin to the end) no longer leaves the
transcript flipping between two positions about 30 times a second. The row
block's minimum height reaches the virtualizer's total size, so the scroll
range and everything after the rows stay put while a commit changes which
rows are mounted, and the follow controller stops pinning when its end
commands keep settling short at the same spot.

- **Turn on:** on by default.
- **Docs:** none (fix).
- **Upstream:** not filed yet (fixes `transcript-chat-mode` and `transcript-follow`, which are not upstream).

## transcript-chat-mode

Scrolled up in a transcript, you keep your place while history pages land
above you, the header above the rows changes (the history indicator, the
session identity, the task tracker's inset), and rows above you settle to
their real heights. TanStack Virtual's chat mode anchors these changes; the
manual prepend hold and the list-offset compensation are gone.

- **Turn on:** on by default.
- **Docs:** none (fix).
- **Upstream:** not filed yet.

## transcript-follow

The transcript follows new output at its end, and a reader who scrolls away
stays where they went: nothing moves them until they reach the end
themselves, send, or press Jump to latest. Jump to latest reaches the true
end of a long session even when its rows are far from their estimated
heights. One small controller (`transcriptFollow.ts`) replaces
`use-stick-to-bottom` and the four helpers that pinned the end on their own
terms.

- **Turn on:** on by default.
- **Docs:** none (fix).
- **Upstream:** not filed yet; fixes the two-writer loop of upstream issue [#12509](https://github.com/omnigent-ai/omnigent/issues/12509) by leaving one writer.

## transcript-in-row-anchor

Inside a reply taller than the view, what you are reading stays put when
something above it in the same reply changes height (an image loading, a
diagram rendering, a fold opening), and nothing moves when the reply grows
below it (streaming).

- **Turn on:** on by default.
- **Docs:** none (fix).
- **Upstream:** not filed yet.

## transcript-scroll-diagnostics

With a switch on, the transcript quietly records what it was doing whenever
its scrolling breaks its rule (away from the end nothing moves; at the end
output follows; you leave or return only by your own input, sending or Jump
to latest): a shift, drift or flip while scrolled up (inside a long reply too),
a scrollTop jump, a follower left or painted short of the end, following that
stops or starts with no input, a blank band, a false top. Each anomaly saves
one record of the 15 seconds before it and the second after, naming the rule
and the write behind each size correction; "Save last 15 s" saves one by hand.
Records hold row keys and positions only, for Settings or the console to copy
or download into a bug report. Nothing shows while it runs.

- **Turn on:** Settings › General › Diagnostics › **Log transcript scroll jumps** (desktop app, browser and phone), or the localStorage key `omnigent.transcriptScrollDiagnostics.v1` = `on`. Off by default; one switch per device for every session.
- **Docs:** [Transcript scroll diagnostics](../transcript-scroll-diagnostics.md)
- **Upstream:** not proposed; it diagnoses the fork's transcript series.
- **Limits:** a change that fires no scroll or resize event is seen only while sampling runs; a main-thread stall over 250 ms in a fling can end the input window early; an IndexedDB open that never settles leaves saving waiting; records outlive sign-out on a shared profile.
