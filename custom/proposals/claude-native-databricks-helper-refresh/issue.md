# claude-native on a Databricks profile 401s after about an hour when the recorded token command serves a cached token

Template: Bug report

### Description

For a `claude-native` session routed through a `kind: databricks` provider, Omnigent installs the workspace's recorded Claude token command as Claude Code's `apiKeyHelper` (`_profile_pinned_auth_command` in `omnigent/harnesses/claude_native/main.py`). Only a command containing `databricks auth token` is rewritten into the refreshing helper from `databricks_bearer_token_command`. Any other command is installed as is.

Some recorded commands only re-print a token someone else cached, for example `jq -r .access_token ~/.databricks/model-serving-token.json`, or a command that prints an exported `DATABRICKS_BEARER`. They cannot renew the token. Once it expires (about an hour for an OAuth access token), every turn fails with:

```
API Error: 401 Invalid Token · Please run /login
```

Re-running the helper on a 401 (the forwarder does this) does not help, because it prints the same expired token. The session's profile could mint a fresh token, but the helper never asks it.

This is the claude-native counterpart of #3970 (pi-native). #3973 proposed a fix for pi and was closed without merging.

Expected: as long as the named profile (or, on a managed connect host, the credential broker) can mint a token, the helper returns a current one, however long the session runs.

### Steps to reproduce

1. Configure a `kind: databricks` provider for Claude Code whose recorded token command is a cached-token read, e.g. `jq -r .access_token <token file>`, with a profile that can mint (`databricks auth token --profile <p>` works).
2. Start a `claude-native` session and send a message: it works.
3. Let the cached token expire (or edit the token file to hold an expired token) and send another message: `401 Invalid Token` on every turn.

### Version

`upstream/main` at 788c49e719

### OS

Linux
