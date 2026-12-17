# remember-opened-parts

Needs: lean-history-items, transcript-in-row-anchor
Covers: aa1fb2fafcb35b70

What you open in a reply (a tool card or tool group, the "Worked for" fold,
reasoning, a long prompt) stays open when the reply scrolls far out of view
and back. Before, the virtual transcript's remount closed it all, and the
reply came back at a different height under you.

- **Turn on:** on by default.
- **Docs:** none (fix).
- **Upstream:** proposed from `fix/remember-opened-parts`.

## Must hold

- A tool card, tool group, "Worked for" fold, reasoning block or long prompt the reader opened or closed comes back in that state after its row unmounts and remounts, without an open animation (under StrictMode too).
- A part nobody toggled keeps its default (a live "Worked for" fold, streaming reasoning); reasoning that starts streaming again after mount follows the stream as before, but a remount mid-stream keeps the reader's choice.
- Reasoning, which has no item id of its own, is remembered under the item it shows; a choice made while it streams, before that item is saved, is kept once it is.
- The memory is per conversation and per transcript mount, holds at most 2,000 parts, and is not used outside the transcript.

## Key code

- `web/src/hooks/expansionMemory.tsx`: `ExpansionMemoryProvider`, `useExpansionMemory`
- `web/src/components/chat/Transcript.tsx`: `VirtualBubbleList`
- `web/src/components/blocks/ToolCard.tsx`: `useMountOnFirstOpen`, `ToolGroupSummary`
- `web/src/components/blocks/BlockRenderer.tsx`: `TurnWorkedFold`, `rememberKeyOf`
- `web/src/lib/renderItems.ts`: `reasoningItem`

## Tests

- `web/src/components/chat/Transcript.virtualList.test.tsx` ("keeps a row's opened parts open when the row unmounts and comes back")
- `web/src/lib/renderItems.test.ts` ("buildBubbles — reasoning remember keys")
- `web/src/components/ai-elements/reasoning.test.tsx` ("Reasoning — remembered state")
- `web/src/components/blocks/ToolCard.remember.test.tsx` ("brings a remembered open card back without its enter animation, in StrictMode too")
- `web/src/components/ai-elements/reasoning.test.tsx` ("keeps a collapse of streaming reasoning when the row remounts mid-stream")
