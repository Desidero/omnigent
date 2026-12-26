Title: [Bug] Links in a space do nothing in the phone apps, and the space is told they opened

## Description

A space opens web links with `client.navigation.openUrl(url)` (added in #16483). In the iOS app a tap on such a link does nothing: no browser opens and no error shows. The call resolves with `{ opened: true }`, so a page that handles rejections correctly has nothing to report either.

Expected: the link opens in the phone's browser, or the viewer sees that it didn't and can still get to the address.

The tap that does nothing was seen in the iOS app. The cause below was found by reading the code; it has not been confirmed on a device with a debugger.

**Cause**

`openPage` in `web/src/spaces/host/SpaceFrame.tsx` handles `openUrl` with

```ts
window.open(request.url, "_blank", "noopener,noreferrer");
return true;
```

1. The request arrives over a `MessagePort` from the sandboxed frame, so this runs in a message handler, after the tap. A browser may refuse a window opened there. `WKWebView` refuses windows a script opens without a user gesture unless `javaScriptCanOpenWindowsAutomatically` is set, and the iOS app doesn't set it (`web/ios/Omnigent/OmnigentWebView.swift`). A refused window never reaches the app's navigation or UI delegate, so the app can't show anything.
2. With `noopener`, `window.open` returns null whether or not it opened, so the result can't be checked, and the code returns `true` regardless.

The `display: "tab"` branch of the same function (`newSession`, `openSession`; `tab` is the default) uses the same call and has the same problem.

**Related**

- Browsers with a pop-up blocker that counts this as a script-opened window (likely Safari on iPhone) should fail in the same silent way.
- Android app: the shell doesn't enable multiple windows, so WebView loads a new window's address in the current one and `OmnigentWebViewClient.shouldOverrideUrlLoading` decides. That sends another site to the browser only if the request still carries the gesture; otherwise it starts a sign-in (`onLoginRequired`). An address on the server's own origin replaces the app's page. Not tried on a device.

**Possible fix**

- In a browser, open the tab so that the outcome is known (`openLinkWithOutcome` in `web/src/lib/openLinkInApp.ts` already does).
- When it was blocked, and always in the phone apps, show the address in Omnigent's own page above the space, with a real link to tap. A tap on Omnigent's own page is a user gesture, and both apps already hand such links to the system browser.
- In the phone apps, which have no tabs, open Omnigent's own pages in place for `display: "tab"`.

This needs only the web UI, no new app version. I have a branch with this and tests, and can open a pull request.

## Steps to reproduce

1. Create a space whose page has:

   ```html
   <button id="docs">Docs</button>
   <p id="result"></p>
   <script type="module">
     const client = await window.omnigent.connect();
     document.getElementById("docs").onclick = () =>
       client.navigation.openUrl("https://example.com/").then(
         () => (document.getElementById("result").textContent = "opened"),
         (error) => (document.getElementById("result").textContent = error.message),
       );
   </script>
   ```

2. Open the space in the iOS app and tap **Docs**.
3. The page says "opened", but nothing opens.
4. In a desktop browser the same click opens a new tab.

## Version

`main` at a688e04055

## OS

iOS app (the phone's iOS version was not recorded)

## Harness

Not applicable
