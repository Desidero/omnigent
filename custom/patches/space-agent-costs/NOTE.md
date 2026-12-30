# space-agent-costs

Needs: space-named-sessions
Covers: e819a70290972fdd

Agents working on a space read and send much less: they change single fields of
a record, list only the records and fields they need, edit a page as a file
instead of reading its HTML, and add a collection without sending the others.
Uploading a revision warns when it can't be published or leaves out records.

- **Turn on:** always on with spaces. Upgrade hosts: the runner does it, and
  agents need the new space skill. An older server works too; a new one also says what
  a refused ID may contain.
- **Known limits:** a name that only an earlier version used, now with another schema, is
  refused at the publish, without a warning before. A repeated `change` is recognised
  among the record's last 16 changes.
- **Docs:** [SPACES.md](../../designs/SPACES.md) ("Where it runs") and the space skill's
  [records](../../omnigent/resources/skills/space/references/records.md) and
  [revisions](../../omnigent/resources/skills/space/references/revisions.md).
- **Upstream:** to be proposed from `feat/space-agent-costs`; not drafted yet. Should fit
  with <https://github.com/omnigent-ai/omnigent/pull/18758> (HTML file to space).

## Must hold

- `change` always sends a conditional replace, also when nothing would change: only then
  is a repeat recognised, and only one of two sessions gets a claim.
- An operation ID the agent gives for `change` counts only within its session.
- The runner reads and writes only `.html` files inside the session's workspace; a symlink
  that leads elsewhere is refused. A hard link is refused when read, replaced when written.
- A check after a revision is saved never hides the revision's ID.
- The tools' descriptions stay under the size in `test_space_skill.py`: every turn carries them.

## Key code

- `omnigent/runner/space_tools.py`: `_change_record`, `_list_records`, `_fill_in_revision`,
  `_html_file`, `_publish_warning`
- `omnigent/tools/builtins/upload_file.py`: `safe_write`
- `omnigent/tools/builtins/spaces.py`: the tools' descriptions

## Tests

- `tests/runner/test_space_tool_dispatch.py`
- `tests/spaces/test_space_skill.py`
