# code-block-touch-selection

Needs: none
Covers: 55d78ff9214f5d94

On a phone, selecting text in a chat code block or a shell command should
land on the text under the finger instead of between two lines, and drag
more smoothly in a popover (not yet confirmed on a device).

- **Turn on:** on by default.
- **Docs:** none (fix).
- **Upstream:** not proposed yet; prepared on `fix/code-block-touch-selection`, no pull request.

## Must hold

- The `<code>` of a chat code block (Streamdown's `code-block-body`) and of the tool cards' code panels (`CodeBlockContent`, which shell commands and their output use) is `display: block`, so its per-line `display: block` spans are not blocks inside an inline, whose continuation boxes WebKit gives the caret positions between lines.
- Streamdown code blocks in a popover (`[data-slot="popover-content"]`) have `content-visibility: visible`, as the transcript's already do.
- Code blocks look the same: line numbers, the `$` prompt, soft wrap and horizontal scrolling are unchanged.

## Key code

- `web/src/index.css`: the `[data-streamdown="code-block-body"] code` and popover `content-visibility` rules
- `web/src/components/ai-elements/code-block.tsx`: `CodeBlockBody`

## Tests

- `web/src/components/ai-elements/code-block.test.tsx::makes <code> a block, so its block line spans are not blocks inside an inline`
