# fix(web): show a space's link to tap where the app can't open it

## Related issue

Not filed yet; the draft is in `issue.md`.

## Summary

In the iOS app, tapping a web link in a space does nothing, and the space is told the link opened.

- **Cause** (read from the code): `client.navigation.openUrl` reaches the web app as a message from the space's frame, after the tap. The iOS web view refuses a window that a script opens without a gesture, and `window.open` with `noopener` answers null either way, so the refusal is never noticed. A browser's pop-up blocker is as silent.
- **In a browser**, the tab is opened with the existing `openLinkWithOutcome`, so a refusal is noticed.
- **When the tab is refused, and always in the phone apps**, a bar above the space shows the destination host and the full address, with **Open** and **Copy address**. The viewer's tap on Omnigent's own page is a real gesture, which both apps already hand to the system browser. The bar goes away when the page goes out of sight after that tap, or with its ×.
- **`display: "tab"`** for Omnigent's own pages used the same call. The phone apps have no tabs, so they now open those pages in place, with Back to the space.

Why the phone apps don't try to open it in one tap: Android's shell starts a sign-in for another site's address that arrives without a gesture, and a scripted same-tab link would replace the app for an address on the server's own origin. Android does the latter from a real tap too, also for the other addresses of the Databricks workspace it is signed in to, where `/auth/logout` even signs out. The page can't tell which hosts belong to that workspace, so for the server's own origin, and for any Databricks workspace host when the server is on one, the bar offers only **Copy address** on Android.

The gesture gate, https-only check, `noopener noreferrer` and the refusal in template previews are unchanged. The bar holds one link at a time and takes a gesture like any navigation. It comes before the space, so focus moves to it, and once dismissed to the frame's container, where the gesture gate leaves it. The call still resolves with `{ opened: true }`; the SDK reference now says what that means.

## Test Plan

- `web/src/lib/openLinkInApp.test.ts`: the desktop shell takes the link, a refused tab is reported, and the phone apps never call `window.open`.
- `web/src/spaces/host/SpaceFrame.test.tsx`: the bar on a refused tab, its replacement only by a new gesture, its removal when the space is parked or a later link opens, focus on appearing and on dismissal with the gate still closed, both phone apps, and the preview refusal.
- `web/src/spaces/host/SpaceLinkBar.test.tsx`: host and address, staying until the page is hidden after a tap, copying, and which addresses each app offers to open.
- `tests/spaces/test_space_skill.py`: SDK reference parity.

Not tried on a phone yet. To check: open a space with an `openUrl` button in the iOS and Android apps, tap it, then tap **Open**. The phone's browser opens, and the bar is gone when you return to the app.

## Demo

Phone screenshots to follow.

- [ ] Visual demo attached below
- [ ] Non-visual evidence provided below or in Test Plan
- [ ] Not applicable — no behavioral change

## Type of change

- [x] Bug fix
- [ ] Feature
- [x] UI / frontend change
- [ ] Refactor / chore
- [ ] Docs
- [ ] Test / CI
- [ ] Breaking change

## Test coverage

- [x] Unit tests added / updated
- [ ] Integration tests added / updated
- [ ] E2E tests added / updated
- [ ] Manual verification completed
- [ ] Existing tests cover this change
- [ ] Not applicable

## Coverage notes

What the web views do with the tap is native behaviour that unit tests can't show; it needs the phone check above.

## Release notes

Should this change be included in the release notes? Choose exactly one.

- [ ] No — no noteworthy user-facing change.
- [x] Yes — include the entry in the Changelog section.

## Changelog

Links in a space open from the phone apps, and a link the browser blocks is shown to tap instead of failing silently.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
