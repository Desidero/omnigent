# transcript-follow

Needs: tanstack-virtual-3-20
Covers: aa7d7627c8ba4b4a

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

## Must hold

- Following is one fact. A move up away from the end (more than 1 px) leaves it: upward wheel, scroll keys and the app's scrollbar thumb leave before their scroll event; a finger leaves by moving the pane up under it; any other move up leaves too (native find, focus, a move just after downward input), except onto an end the content shrank to (a clamp) and, with no reader input, while the controller's own end command is on its way.
- Nested scrollers that take the input, editable fields, Ctrl+wheel, keys a widget handles, Shift with any key but Space, and Space on a button or link do not count.
- Direction is measured from where the pane was when the reader's input began. A direct gesture (a finger and its fling, the pane's own scrollbar, middle-click autoscroll) lasts until the pane is quiet; a lifted finger with no fling ends it.
- Escaped, the reader comes back only by reaching the end with downward input (a shrink that clamps them there does not count), by sending, or by Jump to latest. Away from the end nothing moves them.
- Pins run only while following with no hold (a selection drag in the transcript, an app freeze such as the drawer drag, a pin loop). The gate is published to the virtualizer (`scrollEndThreshold` 1 or -1) in the same task as any change.
- One end command is outstanding at a time; reader input or the app cancels it, and a cancelled command is never issued again. One the library retires short of the end with no reader input since is issued again, at most three times. When the pane goes quiet while following, a pin a gesture cancelled is finished.
- Writes are bounded: the same shrink at the end (the range falling from E to A after the pin to E) three times in a row, each within 500 ms of the last, holds the gate (a pin loop, [#12509](https://github.com/omnigent-ai/omnigent/issues/12509)). Once the content has been still for 500 ms the hold lifts for one more pin; if that pin is undone the same way within 500 ms it holds again for good, and if it holds, a later shrink starts counting afresh. Any other range, reader input or Jump to latest releases it.
- `TranscriptScrollbar` works on a pane with no follow controller (`follow` unset), as upstream's diff review uses it: its thumb then only scrolls.
- A ResizeObserver on the pane and its content pins growth the virtualizer cannot see (content after the list, the viewport); with no virtualizer registered (native find) the controller writes the end itself. There is no mutation observer, timing guard or touch slop.

## Key code

- `web/src/components/chat/transcriptFollow.ts`: `nextFollow`, `gateOpen`, `TranscriptFollow` (`attach`, `registerVirtualizer`, `jumpToLatest`, `onSend`, `detach`, `pinNow`, `suspend`, `thumbDrag`, `cancelScroll`), `useFollowSnapshot`, `detachActiveTranscript`
- `web/src/components/ai-elements/conversation.tsx`: `Conversation` attaches it; `ConversationScrollButton`
- `web/src/components/chat/Transcript.tsx`: the virtualizer adapter (`registerVirtualizer`)
- `web/src/pages/TranscriptScrollbar.tsx`: `thumbDrag` with the pane's move direction
- `web/src/components/chat/chatBubbleParts.tsx`: Jump to top stops once the reader follows again
- `web/src/pages/ChatPage.tsx`: `onSend`, `pinNow`, `suspend`

## Tests

- `web/src/components/chat/transcriptFollow.test.ts` (the reducer table)
- `web/src/components/chat/transcriptFollow.scenarios.test.tsx` and `web/src/components/ai-elements/conversation.test.tsx` (the scroll harness: escapes by every input, clamps, rubber band, resting finger, selection, freeze, send, Jump to latest, composer growth, gesture lifetime, end commands that are retired, cancelled or reissued)
- `web/src/components/chat/Transcript.follow.test.tsx` (real virtual-core: Jump to latest across 3,215 mis-estimated rows, during an iOS momentum tail, escaped mid-jump; 0px rows at the end and a scroll-position-dependent pin loop, with and without virtualization; input between a pin's write and its scroll event)
