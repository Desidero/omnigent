# link-chips

Needs: link-rules, open-items-answers
Covers: d3c2fa56946ab3d1

Links show what they point at, the way the chat would have written them: the
user's link rules, read in reverse, turn a pull request URL into `PR #84` (in
the session's repository; `owner/repo#84` elsewhere), a Jira URL into
`BST-2135`, an artifact into its title. A link label's chip shows its target
after the label, `L1 │ PR #84`, and a bare URL an open link label pins shows
as that chip. Rows in the Links list, the links of stored items and a stored
link's card show the kind's icon, the title, then the reference or host.
Links the rules know get their kind's icon in prose too, in the link colour.

- **Turn on:** on by default with the series; which links are recognised
  follows the rules in Settings → General → **Chat links**.
- **Docs:** [Chat link rules](../chat-link-rules.md) (How links show),
  [Item labels in chat](../chat-item-labels.md) (Links),
  [Open items](../open-items.md) (The item card) and
  [Preferences](../../feature-map/preferences.md) (`chat-link-rules`).
- **Upstream:** not proposed yet: it builds on `link-rules`,
  `open-items-links-compact` and the open items series, none of which is
  upstream.

## Must hold

- One resolver says what every link is: chips, Links rows, stored items and prose links all show a URL through `createLinkTargetResolver`, never by parsing it themselves.
- A git URL is read only through the enabled `git` rule for its host (or the session's rule on the session's own host): `PR #N` (GitHub) or `!N` (GitLab, Azure DevOps) and `issue #N` / `work item #N` in the session's repository, the provider's qualified form elsewhere. A disabled rule leaves its links as plain pages.
- A `url` rule is read back only when running it forward on the reference gives the same URL; a raw regex only through `{0}`.
- A link label's chip shows its target outside the message that pins it; in that message the label keeps the plain badge. A closed label's chip is struck and pins no bare URL.
- Prose links keep the link colour and underline with an icon only; links of no known kind look as before, and outside a transcript (no rules) nothing changes from upstream.
- Agents keep writing `[L1]`: no new syntax, no instruction or server change.

## Key code

- `web/src/lib/linkTargets.ts`: `createLinkTargetResolver`, `linkTargetText`, `linkItemPage`, `linkItemPinning`, `LinkTargetResolverContext`
- `web/src/lib/linkRules.ts`: `parseGitPagePath`, `gitReferenceForUrl`, `urlRuleReverser`
- `web/src/components/chat/LinkTarget.tsx`: `LinkTargetBadge`, `TitledLinkTarget`, `useLinkTarget`
- `web/src/components/blocks/ChatMarkdown.tsx`: `ItemLabelChip`, `PinnedRawLink`, `StoredLinkTarget`
- `web/src/components/chat/LinkRulesScope.tsx`: `LinkRulesScope`
- `web/src/components/chat/SessionItemsButton.tsx`: `LinkRow`

## Tests

- `web/src/lib/linkTargets.test.ts`
- `web/src/components/blocks/ChatMarkdown.linkChips.test.tsx`
- `web/src/components/chat/SessionItemsButton.test.tsx`
