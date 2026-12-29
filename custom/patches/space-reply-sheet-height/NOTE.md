# space-reply-sheet-height

Needs: none
Covers: 0f284a818a71bdcf

On a phone the sheet that **Reply** opens over a space grew with the draft and
its attachments, so its top buttons could end up under the status bar. The text
and the attachments now scroll inside it, and **Send** stays in view.

- **Turn on:** always on with spaces, on phones. Web app only.
- **Known limits:** in a phone's browser (not the apps) the keyboard can still cover the
  sheet's lower part, as before. A very small phone in landscape with the keyboard open has
  less room than the fixed rows need.
- **Docs:** none (fix).
- **Upstream:** to be proposed; not drafted yet.

## Must hold

- The room runs from the status bar to the sheet's bottom edge, which is the
  keyboard's top edge in the iOS app; it is measured again when that changes.
- The home indicator's space is left once: by the session page's composer
  itself, and by the sheet around a composer shown outside a session.
- The desktop popover keeps its place and its limit.

## Key code

- `web/src/spaces/host/SpaceComposerPopover.tsx`: `sheetRoom`, `PopoverFrame`

## Tests

- `web/src/spaces/host/SpaceComposerPopover.test.tsx`, "Send stays"
