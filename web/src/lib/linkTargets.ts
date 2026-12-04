// What a link points at, for showing it: the link rules read in reverse, so a
// pull request URL shows as `PR #84` and a Jira URL as `BST-2135`, the way the
// chat would have written them. Item chips (`[L1]`), the Links list, stored
// link items and rule links in prose all show a link through this one
// resolver. See docs/chat-link-rules.md (How links show).

import { createContext } from "react";
import type { ItemLabelEntry, ItemLabelIndex } from "@/lib/itemLabels";
import {
  GIT_PROVIDERS,
  gitReferenceForUrl,
  parseSessionReference,
  urlRuleReverser,
  type LinkRule,
  type SessionGitRepository,
} from "@/lib/linkRules";
import { MESSAGE_QUERY_PARAM } from "@/lib/messageDeepLink";
import { storedItemOf } from "@/lib/openItems";
import { parseHttpUrl } from "@/lib/openLinkInApp";
import { sessionIdAtPath } from "@/lib/sessionRoutes";
import { isLinkItemLabel, pinnedLink, matcherFor, shortLinkName } from "@/lib/sessionLinks";

/**
 * - `request`, `issue`: a git host's pull request or issue, by a `git` rule.
 * - `session`: an Omnigent session, by the `session` rule.
 * - `rule`: a page a `url` rule links to.
 * - `artifact`: a page published with Claude.
 * - `web`: anything else.
 */
export type LinkTargetKind = "request" | "issue" | "session" | "rule" | "artifact" | "web";

export interface LinkTarget {
  kind: LinkTargetKind;
  href: string;
  /** Who serves the page: GitHub, GitLab, Azure DevOps, the rule's name, or the host. */
  provider: string;
  /**
   * The short form: `PR #84`, `acme/app#84`, `!12`, `BST-2135`,
   * `session:3f9c2a1b…`, `Artifact`, or for any other page its host and the
   * start of its path.
   */
  reference: string;
  /** The page's host, without `www.`. */
  host: string;
}

/** Shows a link: null for an href that is not an http(s) URL or a session reference. */
export type LinkTargetResolver = (href: string) => LinkTarget | null;

const MAX_CACHED_TARGETS = 500;

function shortSessionReference(sessionId: string, messageId: string | null): string {
  const id = sessionId.length > 12 ? `${sessionId.slice(0, 8)}…` : sessionId;
  return `session:${id}${messageId ? "/…" : ""}`;
}

/**
 * A resolver for one user's rules in one session.
 *
 * @param rules - The user's link rules, in priority order.
 * @param session - The session's repository: `PR #84` rather than
 *   `owner/repo#84` for its own pull requests.
 * @param appOrigin - This app's origin, whose `/c/<id>` links are sessions.
 */
export function createLinkTargetResolver(
  rules: readonly LinkRule[],
  session: SessionGitRepository | null,
  appOrigin: string | null = null,
): LinkTargetResolver {
  const reversers = new Map<LinkRule, (href: string) => string | null>();
  for (const rule of rules) {
    const reverser = urlRuleReverser(rule);
    if (reverser) reversers.set(rule, reverser);
  }
  const sessionRule = rules.find((rule) => rule.kind === "session" && rule.enabled) ?? null;
  const cache = new Map<string, LinkTarget | null>();

  const resolve = (href: string): LinkTarget | null => {
    const reference = parseSessionReference(href);
    if (reference) {
      return {
        kind: "session",
        href,
        provider: sessionRule?.name ?? "Session",
        reference: shortSessionReference(reference.sessionId, reference.messageId),
        host: "",
      };
    }
    const url = parseHttpUrl(href);
    if (!url) return null;
    const host = url.hostname.replace(/^www\./, "");
    const target = (kind: LinkTargetKind, provider: string, text: string): LinkTarget => ({
      kind,
      href: url.href,
      provider,
      reference: text,
      host,
    });
    // The rules in their order; the git rules, at the first one, speak for their hosts.
    let gitChecked = false;
    for (const rule of rules) {
      if (!rule.enabled) continue;
      if (rule.kind === "git" && !gitChecked) {
        gitChecked = true;
        const git = gitReferenceForUrl(url, rules, session);
        if (git) {
          const kind = git.page.kind === "request" ? "request" : "issue";
          return target(kind, GIT_PROVIDERS[git.provider].label, git.text);
        }
      } else if (rule.kind === "url") {
        const text = reversers.get(rule)?.(url.href);
        if (text) return target("rule", rule.name, text);
      }
    }
    if (sessionRule && appOrigin !== null && url.origin === appOrigin) {
      const sessionId = sessionIdAtPath(url.pathname);
      if (sessionId) {
        const messageId = url.searchParams.get(MESSAGE_QUERY_PARAM);
        return target("session", sessionRule.name, shortSessionReference(sessionId, messageId));
      }
    }
    if (matcherFor(url)?.kind === "artifact") return target("artifact", host, "Artifact");
    return target("web", host, shortLinkName(url));
  };

  return (href) => {
    const cached = cache.get(href);
    if (cached !== undefined) return cached;
    if (cache.size >= MAX_CACHED_TARGETS) cache.clear();
    const resolved = resolve(href);
    cache.set(href, resolved);
    return resolved;
  };
}

/**
 * Whether `target` is named by its reference (`PR #84`, `BST-2135`) rather
 * than by a title: an artifact or another page is named by what it is about.
 */
export function isReferenceTarget(target: LinkTarget): boolean {
  return target.kind !== "artifact" && target.kind !== "web";
}

/** What a chip shows for `target`: its reference, or the page's title when that names it better. */
export function linkTargetText(target: LinkTarget, title?: string | null): string {
  if (isReferenceTarget(target)) return target.reference;
  return title?.trim() || target.reference;
}

/** The tag a titled row shows beside its title: the reference, or the host of another page. */
export function linkTargetTag(target: LinkTarget): string {
  return target.kind === "web" ? target.host : target.reference;
}

/**
 * Resolves links under it. The default knows no rules: artifacts and other
 * pages only, so a link outside a transcript shows as before.
 */
export const LinkTargetResolverContext = createContext<LinkTargetResolver>(
  createLinkTargetResolver([], null),
);

/**
 * The page a link label pins: a stored link item's URL and title, else the
 * first link in the block that defines the label. Null for other labels.
 */
export function linkItemPage(item: ItemLabelEntry): { href: string; title: string } | null {
  if (!isLinkItemLabel(item.label)) return null;
  const stored = storedItemOf(item);
  const storedUrl = stored?.url ? parseHttpUrl(stored.url) : null;
  if (stored && storedUrl) return { href: storedUrl.href, title: stored.title.trim() };
  return pinnedLink(item);
}

const pinnedByIndex = new WeakMap<ItemLabelIndex, ReadonlyMap<string, ItemLabelEntry>>();

/** The open link label that pins `href` in `index`, or null when none does. */
export function linkItemPinning(index: ItemLabelIndex, href: string): ItemLabelEntry | null {
  let byHref = pinnedByIndex.get(index);
  if (!byHref) {
    const pins = new Map<string, ItemLabelEntry>();
    for (const item of index.items.values()) {
      const page = linkItemPage(item);
      if (page && item.closedBy === null && !pins.has(page.href)) pins.set(page.href, item);
    }
    byHref = pins;
    pinnedByIndex.set(index, byHref);
  }
  const url = parseHttpUrl(href);
  return url ? (byHref.get(url.href) ?? null) : null;
}
