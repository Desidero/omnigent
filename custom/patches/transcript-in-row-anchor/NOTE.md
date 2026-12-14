# transcript-in-row-anchor

Needs: transcript-chat-mode
Covers: f61a887a4a58ebb5

Inside a reply taller than the view, what you are reading stays put when
something above it in the same reply changes height (an image loading, a
diagram rendering, a fold opening), and nothing moves when the reply grows
below it (streaming).

- **Turn on:** on by default.
- **Docs:** none (fix).
- **Upstream:** not filed yet.

## Must hold

- The anchor is the deepest element or text at the top of the view inside the row crossing it, when no later row fits the view; text is measured whole, so an inline element above the reading point counts and one below does not; a decoration that spans content (a fold's guide line, anything `aria-hidden`, absolute or fixed) is never the anchor.
- It is captured on scroll events and after each batch of measurements, and kept across a scroll event that lands between a growth and its measure.
- A height change of that row is held when the anchor moved inside it by at least half the change, the same way.
- Accepted limits: changes above and below the reading point in one frame are held by the larger part (the error is the smaller part); a zero-net change inside the row is never measured, so the reader moves by the part above.

## Key code

- `web/src/components/chat/transcriptInRowAnchor.ts`: `innerAnchorAt`, `captureInnerAnchor`, `innerAnchorShift`, `changedAboveReader`
- `web/src/components/chat/Transcript.tsx`: rule 6 of `adjustForReader`, `captureInRowAnchorRef`, `laterRowFitsView`

## Tests

- `web/src/components/chat/transcriptInRowAnchor.test.ts` ("inner anchor inside a row taller than the view")
- `web/src/components/chat/Transcript.position.test.tsx` ("inside a row taller than the view")
- `web/src/components/blocks/BlockRenderer.test.tsx` ("anchors a reader inside an open fold to the work they read, not the fold's guide line")
