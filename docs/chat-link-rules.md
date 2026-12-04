# Chat link rules

Link rules turn short references in chat messages, such as `BST-2135` or
`PR #123`, into links. Each user has one list of rules, saved as a shared
preference, so every session and device shows the same links.

## Setting them up

Settings → General → **Chat links** lists the rules (Settings search finds it
under "Chat links"). Each one can be turned on
or off, renamed, edited (pattern and URL for a `url` rule, provider and host
for a `git` rule) or deleted; **Add rule** adds a `url` rule, **Add git host**
a `git` rule (for GitHub Enterprise or a self-managed GitLab, say), and a
removed Sessions rule can be added back. A rule that fails a check shows why
under it, and **Save** stays off until every rule passes. **Reset to
defaults** removes the saved list. The **Preview** box renders its text with
the rules being edited, before they are saved. The preview has no session, so
only GitHub's `owner/repo#123` links there.

A saved rule applies to messages as soon as the transcript refetches the
rules, in every open session.

## In the chat

Rules apply to agent and user messages alike, after file links
have been found, and never inside links, inline code, code blocks
or raw HTML. Where two rules match overlapping text, the match that starts
first wins, then the rule listed first. A link's tooltip names its rule and
its address.
A bare `#1234` is not a rule's to link: it stays with Omnigent's built-in
pull request links, which link it only to a pull request the session already
links (one on its Pull Requests panel, when exactly one has that number) and
never guess a repository for it. That is the same with the rules on or off. A
`url` rule of your own that matches a bare `#1234` still links it. While any
rule is on, the rules do take the place of the built-in `owner/repo#12` links
(in github.com sessions), so the `git` rules decide where a qualified
reference goes; with every rule off or removed, those built-in links apply
again.

- `url` and `git` links open in a new tab like any other web link.
- `git` references link as described in [Git references](#git-references).
- A `session` reference opens the session in the app, scrolled to the message
  when one is named (`/c/<session id>?message=<message id>`, the same link
  as an item's **Show in conversation**).

A message that rendered before the rules or the session's repository loaded
renders again once they arrive.

### How links show

The rules also work in reverse, to show what a link points at. Wherever the
chat shows a link, a URL one of your rules would produce is shown as the
reference the rule links, with an icon for its kind:

| Link | Shows as |
| --- | --- |
| A pull or merge request in the session's repository | `PR #84` (GitHub), `!12` (GitLab, Azure DevOps), with a pull request icon |
| An issue or work item in the session's repository | `issue #7`, or `work item #5` on Azure DevOps, with an issue icon |
| A pull request or issue elsewhere | `owner/repo#84` (GitHub), `group/project!12` or `group/project#3` (GitLab), `repo!12` (Azure DevOps) |
| A page a `url` rule links | The reference it was written as, such as `BST-2135`, with a `#` icon |
| A session (`session` rule) | `session:<first characters of the id>…`, with a message icon |
| `https://claude.ai/artifact/…` | The page's title, else `Artifact` |
| Anything else | The page's title, else its host and the start of its path |

Only the `git` rule for the link's host (or the session's rule, on the
session's own host) and enabled `url` rules are read this way; with a rule off,
its links show as any other page. A `url` rule is read back only when running
it forward on the reference gives the same URL, and a raw regex only through
`{0}`. The tooltip says who serves the page and its full address.

- **In messages**, a link the rules know (whether a rule made it or it was
  written out) keeps the link colour and gains its kind's icon; written as a
  bare URL, it shows the reference instead of the address. Other links are
  left as written.
- **Link labels** (`[L1]`, see [item labels](chat-item-labels.md#what-the-chat-shows))
  show as chips with the label as a small tag and the target after it:
  `L1 │ PR #84`, `L2 │ Release checklist`. A bare URL that an open link label
  pins shows as that label's chip, except in the message that pins it.
- **The Links list** and stored link items show the kind's icon, the title,
  then the reference or the host, unless the title already says it.

### Git references

The session's repository comes from its git info (the Pull Requests panel's
query): the provider the server resolved, the repository path and its host,
taken from the repository URL or a known pull request's, never assumed from
the provider.

**Which rule a session uses.** The `git` rule whose host is the repository's
host owns the session's references; a disabled one turns them off. With no
rule for that host, the first enabled rule for the provider the server
resolved does (so a GitHub Enterprise or self-managed GitLab host links with
nobody listing it, on its own host). A session with no repository, or one on
a host no rule or provider covers, leaves `issue #123`, `PR #123` and `!123`
as text. Projects carry no repository of their own (only a default workspace
path), so there is no project fallback.

| In the session's rule | Links to |
| --- | --- |
| `#123` | Nothing from the rule, on any provider: a number alone could be any repository's. The built-in links take it to the pull request the session links with that number, if there is one |
| `issue #123`, `work item #123` | The issue (GitLab, GitHub) or work item (Azure DevOps) |
| `PR #123`, `pull #123`, `pull request #123`, `MR #123`, `merge request #123` | The pull or merge request |
| `!123` (GitLab, Azure DevOps only) | The merge or pull request |
| `owner/repo#123`, `group/sub/project!123` | That repository on the session's host (not on Azure DevOps, which has no notation for another repository). On GitHub, `owner/repo#123` is the pull request when it is the session's repository and the session knows one by that number, else `/issues/123`, which GitHub redirects for pull requests |

**GitHub links qualified references everywhere.** GitHub is referenced often
even from private repositories elsewhere, so the first enabled GitHub rule
(`github.com` by default) links `owner/repo#123` in every session, including
sessions on GitLab or Azure DevOps and sessions with no repository. GitLab
writes `group/project#123` the same way, so when the session's repository is
on another host, a qualified reference stays with the session's host if

- its path has more than two segments (`group/sub/project#123`: GitHub
  repositories are always `owner/repo`), or
- its first segment is the session repository's top-level owner or group
  (`acme/web#4` in a session on `acme/backend/api`), or
- it uses the provider's `!` marker;

and goes to GitHub otherwise (`facebook/react#7`). Comparing the top-level
group rather than the full namespace keeps sibling subgroups
(`acme/frontend/web#7`) on the session's host. Turning the GitHub rule off
turns this off: qualified references then stay with the session's host, and
link nowhere in a session without a repository.

References never link inside a path, URL or entity (after `/`, `.`, `:`, `#`,
`!` or `&`), and a number has at most seven digits.

## Rules

A rule has a `name` (unique, up to 64 characters), a `kind`, a `pattern`, a
`url` and `enabled`; a `git` rule also has a `provider` and a `host`. There
are three kinds:

| Kind | Matches | Links to |
| --- | --- | --- |
| `url` | The rule's `pattern` | The rule's `url` template, filled from the match |
| `git` | `issue #123`, `PR #123`, the provider's `!123` and `owner/repo#123` (not a bare `#123`) | The issue or pull request on the host, in sessions whose repository is there (see [Git references](#git-references)) |
| `session` | `session:<session id>` and `session:<session id>/<message id>` | That Omnigent session, scrolled to the message |
| `session` | `space:<space id>` and `space:<space id>/<record id>`, also as a Markdown link's address: `[N7](space:<space id>/n7)` | That space, at the record when its page supports it |

The `git` and `session` kinds take no `pattern` or `url`. A `git` rule's
`provider` is `github`, `gitlab` or `azure_devops`, and its `host` is a bare
host name with an optional port (`gitlab.example.com`,
`git.example.com:8443`): no scheme, path or credentials. Hosts are stored
lower-cased, and a list holds one `git` rule per host and at most one `session`
rule. A list holds up to 32 rules.

```json
{"name": "Our GitLab", "kind": "git", "provider": "gitlab",
 "host": "gitlab.example.com", "enabled": true}
```

With nothing saved, these defaults apply: GitHub (`github.com`), GitLab
(`gitlab.com`), Azure DevOps (`dev.azure.com`) and Sessions on, and two
example `url` rules off, a Jira-style short form (`ABC-{num}`) and a raw
regex (`/(ENG-\d+)/`). Edit an example's pattern and URL before turning it on.

A rule saved with the old `github` kind (before `git` rules) is read as the
GitHub `git` rule for `github.com`, and stored in the new form the next time
the list is saved. Input no longer takes the old kind: `PUT /v1/link-rules`
and `sys_link_rules` refuse a `{"kind": "github"}` rule; send a `git` rule with
`provider` `github` instead.

### Patterns

A `url` rule's pattern is either a short form or a raw regex.

A **short form** is literal text with placeholders:

| Placeholder | Matches |
| --- | --- |
| `{num}` | 1 to 10 digits |
| `{key}` | An uppercase letter, then 1 to 9 uppercase letters or digits |
| `{id}` | 1 to 64 letters, digits, `_` or `-` |

For example `BST-{num}` matches `BST-2135`, and `{key}-{num}` matches any
Jira-style key. A short form has no spaces and at most four placeholders.

A **raw regex** is written between slashes, such as `/(ENG-\d+)/`. It may use
only a subset that Python and every supported browser read the same way:

- Groups are `( )` or `(?: )`, at most nine capturing. No lookahead,
  lookbehind, named groups, inline flags or backreferences; older Safari
  can't parse named groups or lookbehind.
- Escapes are `\d \w \s \b` and their capitals, plus escaped punctuation. A
  literal `{`, `}` or `[` inside a class is escaped.
- A repeated group can't contain another repeat or `|` (no `(a+)+`), there are
  at most three repeats, and every repeat stops at 64 characters (`+` reads as
  `{1,64}`).
- The pattern can't match empty text, and is at most 200 characters.

Every pattern matches whole words only: the match must start at the beginning
of the text or after a character other than a letter, digit or `_`, and must
not be followed by one. Matching is case-sensitive.

### URL templates

A `url` template is an `https:` or `http:` link of up to 500 characters with
placeholders for the match: a short form's placeholder names (`{num}`,
`{key}`, `{id}`; a repeated name means its first use), or `{1}` to `{9}` for a
regex's groups, and `{0}` for the whole match. Each value is percent-encoded
before it goes in. Everything before the first placeholder must be a complete
scheme and host followed by `/`, `?` or `#`, so a match can never choose where
the link goes:

```json
{"name": "Jira", "kind": "url", "pattern": "BST-{num}",
 "url": "https://jira.example.com/browse/BST-{num}", "enabled": true}
```

## Where rules are checked

Rules run in every viewer's browser on every message, and agents can write
them, so the server checks a rule when it is saved (the shared-preference
operation and `PUT /v1/link-rules` both run the same validator,
`omnigent/link_rules.py`) and the web client checks it again when it compiles
the rule.

## Saving rules

Rules are the `{"kind": "link_rules", "name": "default"}` shared preference:
a JSON array in a string, stored compactly. `null` removes the saved list so
the defaults apply, and `"[]"` turns every rule off. Saving needs shared
preferences on the server (`shared_preferences_authority_id` in the server
config); without them the defaults apply and can't be changed.

- [`GET` and `PUT /v1/link-rules`](../omnigent/server/API.md#chat-link-rules-v1link-rules)
  read the rules in effect (saved or default) and replace the whole list with
  a version check.
- The [shared preferences API](shared-preferences-api.md) reads and writes the
  same value, with its conflict handling.

## Agents

### The `sys_link_rules` tool

Agents can read and change the rules with `sys_link_rules`:

| `action` | Arguments | Effect |
| --- | --- | --- |
| `list` | none | Returns the rules in effect and whether they are saved |
| `add` | `name`, then `kind` (default `url`), `pattern` and `url` or `provider` and `host`, `enabled` (default true) | Appends a rule |
| `update` | `name`, then any of `new_name`, `kind`, `pattern`, `url`, `provider`, `host`, `enabled` | Changes one rule |
| `remove` | `name` | Deletes one rule |

Names match case-insensitively. The tool checks the changed list with the
server's validator before saving it, and saves it with the version it read, so
a change made meanwhile from Settings is refused rather than overwritten.

Every `add`, `update` and `remove` parks on an approval prompt in the session,
showing the rule's name, pattern, URL, provider and host, even when no other policy applies
(the built-in `__ask_on_link_rule_change` policy, like the one for scheduled
tasks). `list` is not gated. Agents get the tool unless their spec sets
`tool_groups.link_rules: false` ([agent YAML](AGENT_YAML_SPEC.md#tool-groups)),
and native Claude and Codex sessions get it through the tool relay.

### What agents are told

Agents are told which references the chat links, so they write them as plain
text instead of code: one short framework instruction listing each enabled
`url` and `session` rule's syntax, such as `` `ABC-123` (Jira) ``. With every
rule off there is no instruction.

When the session's workspace is a git checkout (a `.git` directory or file in
it or an ancestor), a second sentence asks for `issue #123` or `PR #123`
rather than a bare `#123` (which links only to a pull request the session
already links), and for `owner/repo#123` for another repository.
It names only the notations that link in that session: the provider's own
`!123` only when the workspace's remote is on a host whose `git` rule uses it
(GitLab, Azure DevOps), and `owner/repo#123` only when the GitHub rule is on
or the session's provider links it. The runner picks the rule as the chat
does, from the provider and host of the workspace's first remote. Outside a
checkout, or with every `git` rule off, there is no such sentence.

A rule saved mid-session renders in the chat right away. SDK harnesses read
the rules again for a later turn (the runner keeps them for up to a minute).
The runner looks up each workspace's remote in the background: a turn waits
at most a second for the first lookup, and a lookup older than a minute is
used once more while a fresh one runs.
Native Claude and Codex sessions get their instructions once, at launch, so
they see a changed rule in their prompt only after their next launch.
