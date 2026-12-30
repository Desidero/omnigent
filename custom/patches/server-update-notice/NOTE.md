# server-update-notice

Needs: none
Covers: 7b81ae289eab394a

After a server update an open window, or the phone app coming back from the
background, keeps running the old page and nothing says so. The page now shows a
toast, **Omnigent was updated**, with **Reload**.

- **Turn on:** always on. Web app only, on the pages the server itself serves.
- **Known limits:** the server's version is read when the viewer comes back to the page or
  it reconnects, at most every five minutes, so a window that stays in view can learn of
  an update late. While servers of two versions answer, the older one can be announced
  for a moment.
- **Docs:** `server-update-notice` in [sessions.md](../../feature-map/sessions.md).
- **Upstream:** to be proposed; not drafted yet.

## Must hold

- The page never reloads by itself. **Reload** asks first while something only the page
  holds would be lost: an unsent message, a draft's attachment, unsaved work.
- The page's own version comes from the tag the server writes into it, not from the
  first answer: an update between the two is noticed. Without the tag nothing shows.
- A version the viewer closed the toast for stays closed.
- A failed read of `/v1/info` doesn't count as fresh: an app back from the background
  often asks before its network is up. A `Retry-After` is heeded.

## Key code

- `web/src/components/ServerUpdateNotice.tsx`
- `web/src/shell/AppShellOverlays.tsx`: mounts it beside the toaster
- `web/src/lib/capabilities.ts`: `readServerInfo`
- `omnigent/server/app.py`: `_rewrite_web_ui_index`

## Tests

- `web/src/components/ServerUpdateNotice.test.tsx`
- `web/src/lib/capabilities.test.ts`, "refresh"
- `tests/server/integration/test_base_path.py`
