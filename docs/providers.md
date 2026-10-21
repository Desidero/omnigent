# Model providers

Omnigent routes each harness through a named provider from the `providers:`
block in `~/.omnigent/config.yaml` on the host that runs the session.
`omnigent setup` writes this block for you, and `omnigent config list` shows it.

| `kind`         | Authenticates with                                          |
| -------------- | ----------------------------------------------------------- |
| `subscription` | The `claude` / `codex` CLI's own login                      |
| `key`          | A vendor API key (`api_key_ref: env:VAR` or `keychain:...`) |
| `gateway`      | An OpenAI/Anthropic-compatible proxy                        |
| `local`        | A self-hosted endpoint such as Ollama                       |
| `databricks`   | A profile from `~/.databrickscfg`                           |
| `cli-config`   | A `[model_providers.X]` table in `~/.codex/config.toml`     |
| `bedrock`      | AWS Bedrock (native `omnigent claude` only)                 |

`default: true` makes a provider the default for the families it serves:
`anthropic` (Claude harnesses) and `openai` (Codex harnesses). Each family has
at most one default. An agent spec can pin a provider with
`executor.auth: {type: provider, name: ...}`.

## Several subscription accounts

A `claude` or `codex` subscription normally uses the CLI's single login in
`~/.claude` or `~/.codex`. There are two ways to add more accounts.

### Claude accounts that share sessions

Give each extra Claude account a token. The accounts keep using the same
`~/.claude` (sessions, settings, skills and plugins) and differ only in which
subscription pays, so a conversation started on one account can continue on
another:

```yaml
providers:
  claude-max1:
    kind: subscription
    cli: claude
    default: true
  claude-max2:
    kind: subscription
    cli: claude
    token_ref: keychain:claude-max2
```

Create the token with `claude setup-token`, signed in as that account. Then
run `omnigent setup`, open Claude, add a subscription, choose **Add another
account (token, shares sessions)** and paste it; setup stores it in the
Omnigent secret store. `token_ref` must name a stored secret
(`keychain:<name>`): an environment variable does not reach the session.
Omnigent gives the token to Claude as `CLAUDE_CODE_OAUTH_TOKEN`, which takes
precedence over the login stored in `~/.claude`, and removing the account
deletes only its token, or nothing while another entry uses the same secret.

A token pays for inference only. Claude does not fetch claude.ai connectors or
start Remote Control with it; MCP servers configured in Claude Code still work.
Use a separate login (below) for an account whose connectors you need.

### Accounts with separate logins

Give an account its own `config_dir` to keep its login, sessions and settings
apart, for example a second account next to your main one. This works for Codex
too:

```yaml
providers:
  claude-alt:
    kind: subscription
    cli: claude
    config_dir: ~/.claude-alt
  chatgpt-alt:
    kind: subscription
    cli: codex
    config_dir: ~/.codex-alt
    default: true
  databricks:
    kind: databricks
    profile: alt
```

`config_dir` accepts `~` and `$VAR`. Omnigent passes it to Claude as
`CLAUDE_CONFIG_DIR`, and to Codex as the `CODEX_HOME` that each session reads
`auth.json` and `config.toml` from. Entries without `config_dir` keep using the
CLI's default login.

Sign each account in once, on the host:

```bash
CLAUDE_CONFIG_DIR=~/.claude-alt claude auth login --claudeai
CODEX_HOME=~/.codex-alt codex login
```

Or run `omnigent setup` and choose **Add another account (own login
directory)**. Setup asks for a name and a login directory, then opens that
account's login. A name has up to 64 letters, digits, `.`, `_` or `-`.

A Codex session works in a private copy of its account's Codex home. When the
account's directory changes, a resumed session drops the previous directory's
login, MCP logins and config, and keeps its own conversation.

## Choosing the account for a session

In the web app, the **Account** section of the harness menu lists the selected
host's providers for that harness. It appears only when there is more than
one. The default provider is preselected. Accounts that are not signed in, or
that the host's Claude settings would replace, are listed but cannot be
selected. While the list cannot be read, your pick is sent as it is and the host
checks it. A pick is for the host and the kind of agent (Claude or Codex) you made
it for: after a change to another, the composer goes back to the project's or the
host's default and says so.

A project can set a default account under **Project settings › Account**. New
sessions in that project start on it, and you can still pick another. It is
stored as `provider` in the project's settings. If the selected host cannot
run the chosen harness on that account, or it is not signed in there, the
session uses the host's default account and the composer says so. The same goes
for an agent whose spec names its own credential (`executor.auth` or `profile`),
which no account can replace; picking an account for such an agent yourself is
refused. An account you or the project named stays that account when the host's default changes.

Over the API, pass the provider name when creating a session on a host:

```http
POST /v1/sessions
{"agent_id": "...", "host_id": "...", "workspace": "/repo", "provider_override": "claude-max2"}
```

`GET /v1/hosts/{host_id}/providers?harness=claude-native` returns the choices.
It returns names and labels only, never credentials.

How the choice applies:

- The host checks it when it launches the session's runner. If the provider is
  not configured on the host, cannot run the harness, or is a subscription that
  is not signed in, the launch fails. The error names the account and the
  command that signs it in. Omnigent never falls back to another account, nor
  from a chosen gateway or key provider whose credential is missing to the
  CLI's own login.
- A session on a chosen Claude account, or on one with its own `config_dir` or
  `token_ref`, ignores Claude credentials in the host's environment, such as
  `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN`. Claude's settings files beat
  an account's login, so the session refuses to start while they set
  `apiKeyHelper` or a credential under `env`. For a token account that includes
  an empty `CLAUDE_CODE_OAUTH_TOKEN`, which would drop its token. The error names
  the file. An agent that pins a login without `config_dir` or `token_ref` keeps
  the host's `CLAUDE_CODE_OAUTH_TOKEN`.
- Only the Claude and Codex harnesses, and `openai-agents` on a provider that
  serves it, accept a choice. The API rejects one for Pi, Antigravity and the
  others.
- A host whose Omnigent version predates this feature refuses the session and
  asks for an update instead of starting it on the default account.
- `/clear` in the terminal keeps the session's account. So does a fork, unless
  the fork request names another one in `provider_override` (`null` is the host
  default).
- A claude-native session also fails to start if the agent's `env:` or the
  host's claude-native startup command (an `env` wrapper, for example) sets
  `CLAUDE_CONFIG_DIR` or `HOME` so that Claude would sign in from a directory
  other than the chosen account's, or replaces a token account's token.
- Sub-agents inherit the choice when they run in the same family, for example
  a Claude sub-agent of a Claude session, and follow the parent when it
  switches. A Codex sub-agent of a Claude session uses the parent's provider if
  that serves Codex too, as Databricks does, otherwise the Codex default.
- It overrides the family default only. An agent whose spec pins
  `executor.auth` or a legacy `executor.profile` keeps its own credential, and
  the API rejects a different choice for it. A host whose `inference:` config
  binds the harness to another provider refuses the session.
- Titles that Omnigent writes for a native Claude session run on the session's
  or the pinned account. When that account cannot be used, the title is skipped.
- An agent uploaded with the session takes `provider_override` in `metadata`,
  together with `host_id` and `workspace`.
- Only sessions on a connected host can choose. Managed sandboxes use their
  deployment's inference settings.
- Smart Routing never asks the workspace router for a session on a chosen
  provider, because a host reports gateway backing for its default provider
  only. The built-in routing model picks from the models the session's own
  runner lists; a server without one leaves the session unrouted. A native
  session is routed on its first prompt instead of at create, and a sub-agent
  on another account than its parent is offered its own runner's models, not
  the parent's.

## Child sessions an agent starts

An agent with `spawn: true` can start a child session on one of its host's
providers by passing `provider` to `sys_session_create`, for example a Claude
session on Databricks starting one child on a Claude subscription and another
on a Codex subscription:

```json
{"agent_id": "ag_...", "provider": "claude-max2", "message": "..."}
```

`sys_list_models` lists the choices under `host_providers`, with each
provider's kind, the CLIs it serves (`claude` for claude-native and claude-sdk
agents, `codex` for codex-native and codex agents), which CLIs use it by default
and whether it is signed in. Without `provider` the child runs on the parent's
provider when that serves the child's CLI, otherwise on the host default.

The tool checks the choice before the child starts. It returns
`provider_not_found` when the host has no such provider, `provider_not_ready`
when the account is not signed in (with the command that signs it in),
`provider_not_for_harness` when the provider cannot run the child's agent
(listing the ones that can), and `provider_unavailable` when the parent is not
on a connected host. `provider` works only with `agent_id`, not `config_path`.

A child given a `provider` gets its own runner on the same host and workspace,
even when its parent is on that provider at the time, so it stays there when the
parent switches. An agent whose spec pins `executor.auth` to something else is
refused rather than run on its pin. Sub-agents of that child follow it, not its
parent: while its runner is stopped, a message to one of them fails and names the
session to start first.

The account also decides which of the user's MCP servers and settings the child
gets, so a child is the way to use tools that only one account has:

- **Claude with its own `config_dir`:** the MCP servers in that directory's
  `.claude.json`, their logins, and that account's claude.ai connectors. None
  of the parent's.
- **Claude with a `token_ref`:** the ones in the host's shared
  `~/.claude.json`, the same as on the host's default login, but no claude.ai
  connectors.
- **Codex:** the `mcp_servers` in the `config.toml` of the account's directory,
  with the MCP logins stored there.

Add a server to an account with `CLAUDE_CONFIG_DIR=~/.claude-alt claude mcp add
--scope user ...` or `CODEX_HOME=~/.codex-alt codex mcp add ...`. MCP servers in
the child's agent spec come on top, and so does the project's `.mcp.json` for
Claude.

The server relays the child's status to the parent's runner, so the parent sees
it start, gets its result in its inbox and is woken, once per message, like for
any child; a confirmed stop of the child (`sys_cancel_task` on a Claude child)
reports it cancelled. Known limit: after an interrupt that leaves the child's
process running (Esc in its terminal, or interrupting it from the web UI), a
Claude child's parent hears nothing until the child's next turn ends, and a
Codex child's interrupted turn is reported as completed with its partial output.

## Switching a running session

A Claude session (claude-native or claude-sdk) can move to another provider
from the same **Account** menu while it runs, for example from one Max account
to another when the first runs out, or to Databricks. Only the session's owner
can switch it.

Omnigent saves the choice and restarts the session's runner on the new
provider. If the session or one of its sub-agents is mid-turn, or a question
is waiting on you, the restart waits until they finish. It then waits a few
seconds more, until their last replies are saved and a finished sub-agent's
result has reached its parent; if that takes longer than 30 seconds, for example
because a reply can't be sent, the switch goes ahead. A tool call the agent left
running in the background (`sys_call_async`) holds the switch until it is done,
however long that takes. A claude-native
session's terminal then comes back and resumes the conversation; a claude-sdk
session resumes with its next message. The first turn after a switch starts
without the old account's prompt cache.

Background shells, such as a dev server or a test run the agent started and did
not wait for, do not hold the switch, because they may never end: they stop with
the old runner. So do watches, and timers the server doesn't save (under two
minutes, for example). When a session has background tasks running, the
**Account** menu and the message after a switch say that they stop.

Claude keeps the conversation in its config directory, so a session can only
move between providers that use the same one: token accounts and gateway
providers such as Databricks share the host's `~/.claude`, while an account
with its own `config_dir` keeps its own conversations. The menu lists those
accounts but does not offer them for a running session; start a new session on
one instead.

If the host does not stop the old runner, the session is still on its previous
account: a new message fails and says so, and picking the account again
retries. A switch that was waiting when the server restarted resumes.

While a switch waits, work in progress finishes on the old account and nothing
new starts there, in any session on that runner:

- **Goes through:** input for a turn that is running, answers to its questions and
  approvals, timers and reminders the session set, and what the sessions on the
  runner send each other: a finished sub-agent wakes its parent, a parent gives a
  sub-agent more work.
- **Refused** (`409`): a new message from you, also to a session whose own turn
  has ended while its sub-agents still work, `/compact`, and a message from a
  session on another runner. The error names the account and what the switch waits
  for. Send it again when that is done, or pick the previous account, by name or as
  the default, to cancel the switch.
- **Later:** a message saved while its session was starting is delivered after the
  switch.
- **Missed:** an automation that continues such a session fails that run. Its
  retries follow at once, so they help only when the switch is done by then.

Text typed in the Claude terminal does not pass through this check.

A session whose account was renamed or removed on the host cannot switch,
because Omnigent no longer knows where its conversation is. Restore the entry,
or fork the session onto another account.

Over the API:

```http
POST /v1/sessions/{session_id}/provider
{"provider": "claude-max2"}
```

`{"provider": null}` goes back to the host default. On a sub-agent it saves the
name of today's default, because a sub-agent without a choice follows its parent,
and so it does when that default is the account a waiting switch would leave.
The response says whether the switch applied at once (`"applied": "now"`) or
waits for the work in progress (`"applied": "after_turn"`).
`stops_background_tasks` counts the background tasks the restart stops, as last
reported by the sessions on that runner.
