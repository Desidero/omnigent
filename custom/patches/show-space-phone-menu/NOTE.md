# show-space-phone-menu

Needs: none
Covers: a7032de72dfa3a39

On a phone, **Show space…** in the session menu opened a flyout past the right
edge of the screen, so only the first letter of each space's name showed. The
list now replaces the menu's contents, with Back.

- **Turn on:** always on for phones; desktop keeps the flyout. Web app only.
- **Docs:** the space panel entry in [sessions.md](../../feature-map/sessions.md).
- **Upstream:** to be proposed; not drafted yet.

## Must hold

- On a phone no part of the list lies outside the screen, and Back returns to the menu.
- The menu opens on its own items again after it closed or the session changed.

## Key code

- `web/src/shell/HeaderConversationMenu.tsx`

## Tests

- `web/src/shell/HeaderConversationMenu.test.tsx`
