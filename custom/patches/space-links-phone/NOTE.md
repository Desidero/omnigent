# space-links-phone

Needs: none
Covers: e8ac4c79e3e252c4

A web link in a space no longer does nothing in the phone apps. The space's
click reaches Omnigent as a message, too late for a new window, and the call
used to report success anyway. In the phone apps, in a browser that blocks
the new tab, and when Omnigent didn't recognize the click, it now shows a bar above the space with the destination and
the full address, **Open** and **Copy address**. In the phone apps, a space's
links to Omnigent's own pages (`display: "tab"`) open in place, with Back to
the space. Desktop browsers that allow the tab and the desktop app are
unchanged. The bar was confirmed on an iPhone (2026-12-26); the missed-click cases are not yet.
A space's action (its Send button, say) failed the same way: a swipe on Omnigent's own page no longer hides
the next click in the space, and an action whose click is still missed asks in a bar with **Send** and **Don't send**. A space's link to another space on the same server opens in the app instead of a new tab.

- **Turn on:** on by default; needs only the web UI, no new phone app.
- **Docs:** "Navigation" in the space skill's
  [SDK reference](../../omnigent/resources/skills/space/references/sdk.md), and
  "Actions need a gesture" in [SPACES.md](../../designs/SPACES.md).
- **Upstream:** proposed from `fix/space-links-phone`; upstream issue and pull request not opened yet. The call came with https://github.com/omnigent-ai/omnigent/pull/16483.

## Must hold

- A space's link that didn't open, or that Omnigent can't tell about, always leaves its address on screen with a way to use it; it never fails silently.
- In the phone apps no script opens the link: the viewer's tap on the bar does, so the app's page is never replaced and no sign-in starts.
- The Android app loads its server's own addresses, and any of the Databricks workspace it is signed in to, over the app even from a tap (and signs out on `/auth/logout`), so there the bar offers only Copy address. The workspace domains are those of `WORKSPACE_DOMAINS` in the Android app's `Origins.kt`.
- The bar shows the whole host and the full address, one link at a time, above the space rather than over it. A template preview shows none.
- A web link the gesture gate refuses goes to the bar instead of failing: the gate infers clicks from focus and misses real ones. Such a link never opens by itself, takes no focus, can't replace the link shown, and can't bring the bar back for three seconds after it is closed. Omnigent's own pages still need the gate.
- An action the gate refuses asks in a bar that shows its name and params, only for viewers who can run it, under the same limits as a link. It is sent only by the viewer's tap on Send, and never after the space's call stopped waiting. A click Omnigent sees in the space takes the place of the question.
- The bar can't change under the viewer's finger: one bar (link or action) at a time, three seconds of rest however it went away, and a Send that waits half a second and answers only the request it shows.
- A gesture on Omnigent's own page moves focus out of the frame, so the next click in the space is always one the gate can see.
- However long the host, Open and Copy address stay on screen, and the link's accessible name says which host it opens.
- Focus moves to the bar when it appears, and once it is dismissed to the frame's container (unless the viewer moved on to another field); neither lets the space act again without a new click in it.
- After a tap on Open the bar stays until the page goes out of sight, so a tap that opened nothing still leaves the address.
- Links stay https only without credentials, and open with `noopener noreferrer`.

## Key code

- `web/src/spaces/host/SpaceLinkBar.tsx`: `SpaceLinkBar`, `staysInAndroidApp`
- `web/src/lib/openLinkInApp.ts`: `openLinkAfterClick`
- `web/src/spaces/host/SpaceActionBar.tsx`: `SpaceActionBar`
- `web/src/spaces/host/spaceGestureGate.ts`: `onHostGesture`
- `web/src/spaces/host/SpaceFrame.tsx`: `tapBar`, `showTapBar`, `answerTapBar`, `askToSend`, `canAskForTap`, `openTab`
- `web/src/spaces/sdk/spaceProtocol.ts`: `actionDeadlineMs`

## Tests

- `web/src/spaces/host/SpaceLinkBar.test.tsx`
- `web/src/spaces/host/SpaceFrame.test.tsx::offers a link to tap when the browser blocks the new tab, for one request at a time`
- `web/src/spaces/host/SpaceFrame.test.tsx::moves focus to the link, and to the frame's container once it is dismissed`
- `web/src/spaces/host/SpaceFrame.test.tsx::leaves a web link for the viewer to tap`
- `web/src/spaces/host/SpaceFrame.test.tsx::offers a link whose click it missed without taking focus, and not again right after it is closed`
- `web/src/spaces/host/SpaceFrame.test.tsx::still refuses Omnigent's own pages when it saw no click`
- `web/src/spaces/host/SpaceFrame.test.tsx::opens a session in place, since the app has no tabs`
- `web/src/spaces/host/SpaceFrame.test.tsx::refuses navigation.v1.openUrl in template preview mode`
- `web/src/spaces/host/SpaceFrame.test.tsx::when it missed the click`
- `web/src/spaces/host/spaceGestureGate.test.ts::refuses a click elsewhere that kept focus in the space, and sees the next one inside`
- `web/src/lib/openLinkInApp.test.ts::never tries from a script in the %s app`
- `tests/spaces/test_space_skill.py`
