# transcript-follow

Needs: none
Covers: 50d83a6dfa9b9598

The transcript follows new output at its end with one controller of its
own, instead of use-stick-to-bottom and four helpers that each pinned the
bottom. A reader who scrolled up stays exactly where they are until they come
back to the end, send, or press Jump to latest; and the bottom no longer
oscillates when a list renders shorter at its end.

- **Turn on:** on by default.
- **Docs:** none (fix).
- **Upstream:** not proposed yet. It replaces the bottom lock behind upstream issue [#12509](https://github.com/omnigent-ai/omnigent/issues/12509) (the bottom oscillates).

## Must hold

- One fact, following, decides every pin. Following, a scroll away from the end escapes when the reader's input is behind it (wheel, touch, keys, the app's thumb, a pointer on the pane's own scrollbar), and an upward wheel, finger, key or thumb drag escapes before its scroll event, unless a nested scroller takes the move. A finger counts only past a 10 px, mostly vertical slop (a tap's drift or a sideways swipe on a wide block does not); a zoom (Ctrl+wheel) and a key a widget handles (`preventDefault`) never count. A move up without upward input escapes too (native find), unless the scroll range shrank since the previous scroll event: that is the browser clamping, under a wheel down or a resting finger too (also when that input lands between the clamp and its scroll event), and the view is pinned back.
- Escaped, nothing the controller does moves the reader: not growth, not a shrink within reach of the end, not the composer growing. Following resumes only on reaching the end with downward input (not when a shrink clamped the reader there; downward input at that clamped end does, and a shrink before the input does not count, even one no observer has reported yet), on a send (before its message renders, so the optimistic row is followed in the same commit), or on Jump to latest. A send or Jump to latest also ends a mid-history restore that is still settling and forgets the reader's upward gesture.
- Following, growth at the end (a reply, an approval card, the Working row, the spacer) is pinned before paint: a MutationObserver for rendered rows, a ResizeObserver on the pane and its content for the rest, and the composer pins in the same task as its growth. Pins go through the virtualizer's `scrollToEnd` while one is registered.
- Pins wait while a finger is down (iOS stops or fights a fling under a script write; a resting finger at the end delays following until lift) and while a selection drag is in progress, and catch up after; so do the pins of Jump to latest and a send. A selection drag starting drops a pending virtualizer scroll. While the iOS drawer drag freezes the pane, following is suspended: no pins (a pending virtualizer scroll is dropped), and neither the freeze's writes nor a finger still moving escape or resume.
- Two clamps away from the same height within 500 ms, each within 100 ms or three frames of a pin, mark a loop: pins back to that geometry are then skipped (and a pending virtualizer scroll dropped) until a pin to another height or the reader asks for the end, so content that renders shorter at the end settles instead of looping, also when a later mutation (a timer tick) changes no height; one clamp alone, or a block that collapses on its own later, is followed.
- A history page landing stops following only when the reader's last request was upward (also one the pane could not scroll for yet); a page that lands after they sent, jumped back or scrolled down leaves them following.
- `useTranscriptScroll` gives the scroll element and the controller to everything inside the conversation; `detachActiveTranscript` stops the open transcript following before a message jump. No code outside the controller writes the bottom.
- On TanStack Virtual 3.19.2 the virtualizer's own end pins stay off (`anchorTo: 'start'`); the controller does not push its gate to the virtualizer yet.

## Key code

- `web/src/components/chat/transcriptFollow.ts`: `TranscriptFollow`, `nextFollow`, `nestedScrollerTakes`, `useTranscriptScroll`, `useFollowSnapshot`, `detachActiveTranscript`
- `web/src/components/ai-elements/conversation.tsx`: `Conversation`, `ConversationContent`, `ConversationScrollButton`
- `web/src/components/chat/Transcript.tsx`: `VirtualBubbleList` (virtualizer registration, restore and handoff through the controller)
- `web/src/pages/ChatPage.tsx`: `pinScrollOnComposerGrowth`, `handleSend`, the iOS drawer-drag freeze
- `web/src/components/chat/testing/scrollHarness.ts`: `createScrollHarness`

## Tests

- `web/src/components/chat/transcriptFollow.test.ts` ("nextFollow")
- `web/src/components/chat/Transcript.windowing.test.tsx` ("ends a mid-history restore when the reader jumps to the latest", "a history page the reader went up for %s")
- `web/src/components/chat/transcriptFollow.scenarios.test.tsx` ("following", "escaped", "pins that wait", "issue 12509: content whose height depends on the scroll position")
- `web/src/components/ai-elements/conversation.test.tsx`
- `web/src/components/chat/testing/scrollHarness.test.tsx` ("scroll harness")
