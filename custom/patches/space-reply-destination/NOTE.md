# space-reply-destination

Needs: transcript-follow
Covers: 44f63c941ad295aa

The box that **Reply** opens over a full-screen space covers its session, so nothing
told where the message went. It now names the session, and after a send that goes
there a toast names it again, with **Open session**.

- **Turn on:** always on with spaces. Web app only.
- **Known limits:** a message that fails later comes back as a draft; the toast isn't
  taken back.
- **Docs:** the full-screen space entry in [sessions.md](../../feature-map/sessions.md).
- **Upstream:** to be proposed; not drafted yet.

## Must hold

- The toast shows only when the message goes to this session, now or from its queue: not
  for a Codex side chat, or a message held for a folder or a host.
- It says where the message goes, not that it arrived.
- It goes away with its session's page, where its button works.

## Key code

- `web/src/lib/spaceSentToast.ts`
- `web/src/lib/spaceComposerDock.ts`: `thenCloseSpaceComposerDock`
- `web/src/spaces/host/SpaceComposerPopover.tsx`: `PopoverFrame`
- `web/src/pages/ChatPage.tsx`: `onSend`, `sendFromDock`

## Tests

- `web/src/lib/spaceSentToast.test.tsx`
- `web/src/lib/spaceComposerDock.test.ts`
- `web/src/spaces/host/SpaceComposerPopover.test.tsx`, "names the session"
- `web/src/pages/ChatPage.warmSwitch.test.tsx`, "from the box over a space"
