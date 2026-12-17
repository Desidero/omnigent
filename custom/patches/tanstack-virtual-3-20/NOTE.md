# tanstack-virtual-3-20

Needs: none
Covers: 7d9b9cd7290ab748

Moves `@tanstack/react-virtual` to 3.14.34 (virtual-core 3.20.0), the
release with chat mode: `anchorTo: "end"` anchoring, end pins gated by
`scrollEndThreshold`, `scrollToEnd` with `onSettled`, and iOS holds for
corrections made while a finger or fling owns the scroll. No behaviour
change on its own; the transcript series use it.

- **Turn on:** on by default.
- **Docs:** none (dependency bump).
- **Upstream:** not proposed; upstream takes the release once it is past the cooldown.

## Must hold

- `web/package.json` and `pnpm-lock.yaml` change only `@tanstack/react-virtual` and `@tanstack/virtual-core`.
- `pnpm-workspace.yaml` is not touched: both releases are past the `minimumReleaseAge` cooldown, so they need no `minimumReleaseAgeExclude` entries.
- `pnpm install --frozen-lockfile` passes.

## Key code

- `web/package.json`
- `pnpm-lock.yaml`

## Tests

- The existing virtualizer tests pass unchanged: `web/src/components/chat/Transcript.windowing.test.tsx`
