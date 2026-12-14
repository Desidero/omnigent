# tanstack-virtual-3-20

Needs: none
Covers: a1e62dbd8d71f1dd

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
- `pnpm-workspace.yaml` adds exactly `@tanstack/virtual-core@3.20.0` and `@tanstack/react-virtual@3.14.34` to `minimumReleaseAgeExclude`; both go once they are older than the cooldown (after 2026-12-17 11:32 UTC).
- `pnpm install --frozen-lockfile` passes.

## Key code

- `web/package.json`
- `pnpm-lock.yaml`
- `pnpm-workspace.yaml`

## Tests

- The existing virtualizer tests pass unchanged: `web/src/components/chat/Transcript.windowing.test.tsx`
