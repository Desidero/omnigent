# automation-compact-window+claude-config-dir

Joins: omnigent/inner/claude_sdk_executor.py

Both series add an import after the `omnigent._platform` import of the Claude
SDK executor: `automation-compact-window` the compaction-window helpers from
`omnigent.claude_compact_window`, `claude-config-dir` the Claude config paths
from `omnigent.claude_paths`. Neither uses the other. The compaction-window
import comes first, which keeps the imports sorted.
