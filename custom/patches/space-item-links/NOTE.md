# space-item-links

Needs: space-links-phone, link-rules
Covers: dacb5a7ac052d9e1

A link can name one record of a space: `/space/<id>?item=<record id>`, or
`space:<id>/<record id>` in a chat message. It opens the space at that record,
in place when the space is already on screen.

- **Turn on:** the space's page listens with
  `client.navigation.onOpenItem`; other pages just open. Server and web app only.
- **Docs:** "Links to one record" in the space skill's
  [SDK reference](../../omnigent/resources/skills/space/references/sdk.md), and
  [chat-link-rules.md](../chat-link-rules.md).
- **Upstream:** to be proposed; not drafted yet.

## Must hold

- A link opens in place only when a page of that space is on screen; otherwise it opens the space, so a click never does nothing.
- A record waits for at most a minute, and is dropped when the viewer leaves before the space opened.
- Only the record's ID reaches the page, never the rest of the address.

## Key code

- `web/src/spaces/host/spaceItemLinks.ts`
- `web/src/spaces/host/SpaceFrame.tsx`: `openWaitingItem`, `takesItems`
- `web/src/spaces/ui/SpaceOpenPage.tsx`

## Tests

- `web/src/spaces/host/spaceItemLinks.test.ts`
- `web/src/spaces/host/SpaceFrame.test.tsx::opens the item a link named once the frame is on screen, and each later one`
- `web/src/spaces/ui/SpaceOpenPage.test.tsx`
- `web/src/components/blocks/ChatMarkdown.linkRules.test.tsx`
