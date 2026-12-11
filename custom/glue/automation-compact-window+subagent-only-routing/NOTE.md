# automation-compact-window+subagent-only-routing

Joins: omnigent/runner/native/orchestration.py

Both series add a field at the end of `_ClaudeSessionLaunchMetadata`:
`automation-compact-window` the session's compaction window (`compact_window`),
`subagent-only-routing` whether the session routes only its sub-agents
(`subagent_routing`). Neither uses the other, and both fields have defaults,
so their order doesn't matter.
