# history-prefetch+transcript-hold-position

`history-prefetch` has the history loader fetch and land older pages by the
reader's distance to the top of the loaded history; `transcript-hold-position`
holds the reader's place during a touch scroll by shifting the list with a
top margin and folding it into scrollTop once the pane settles. Neither needs
the other, and they build together without a join.

With both present, scrollTop is off from that distance by the margin while a
touch scroll moves. The patch has the transcript publish its margin per scroll
element (`setTranscriptScrollDeviation`) and the loader compare scrollTop plus
the margin (`readerScrollTop`) with its prefetch and landing distances.
