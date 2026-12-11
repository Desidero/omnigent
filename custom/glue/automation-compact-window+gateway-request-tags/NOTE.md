# automation-compact-window+gateway-request-tags

Joins: omnigent/runner/native/orchestration.py

Both series add a last argument to the two places that build a Claude
session's launch metadata (from the snapshot envelope and from the legacy
snapshot): `automation-compact-window` the compaction window read from the
session's labels, `gateway-request-tags` a copy of the labels themselves.
Neither uses the other, and keyword arguments don't depend on their order.
