# space-keyboard

Needs: space-hand-over
Covers: 1cd4b78223b78a1f

On a phone the keyboard no longer covers the text box that was tapped in a space. iOS scrolled the
page to it only once the first letter was typed. On a small phone, or one held sideways, the end of
a space no longer disappears behind the keyboard either.

- **Turn on:** nothing to do. It's in the script every space's page loads, so pages need no change.
- **Known limits:** in a text box taller than the room above the keyboard, the line being typed
  still comes into view with the first letter only. So does a field that a page's layout moves
  far down as the keyboard opens.
- **Docs:** [SPACES.md](../../designs/SPACES.md) ("The keyboard on a phone").
- **Upstream:** to be proposed; not drafted yet.

## Must hold

- A text field, text box or editable text the keyboard covers is scrolled to right away.
- The page stays put when the field is still in view, was scrolled out of view before, isn't one for
  typing, or was left for a box of Omnigent's own, and when the page gets taller.
- A window made a little smaller scrolls no further than the field needs.
- A space is never taller than the room it is shown in.

## Key code

- `web/src/spaces/sdk/omnigentSdkRuntimeSource.ts`: `keepFieldInView`, `typedField`
- `web/src/spaces/host/SpaceFrame.tsx`

## Tests

- `web/src/spaces/sdk/omnigentSdkRuntimeSource.test.ts`
