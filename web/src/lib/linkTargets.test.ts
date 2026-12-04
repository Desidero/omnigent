import { describe, expect, it } from "vitest";
import { buildItemLabelIndex, itemLabelsIn, type ItemLabelSource } from "@/lib/itemLabels";
import type { LinkRule, SessionGitRepository } from "@/lib/linkRules";
import {
  createLinkTargetResolver,
  linkItemPage,
  linkItemPinning,
  linkTargetTag,
  linkTargetText,
} from "@/lib/linkTargets";
import { mergeStoredOpenItems, type StoredOpenItem } from "@/lib/openItems";

const git = (name: string, provider: LinkRule["provider"], host: string): LinkRule => ({
  name,
  kind: "git",
  provider,
  host,
  pattern: "",
  url: null,
  enabled: true,
});
const GITHUB = git("GitHub", "github", "github.com");
const GITLAB = git("GitLab", "gitlab", "gitlab.com");
const AZURE = git("Azure DevOps", "azure_devops", "dev.azure.com");
const JIRA: LinkRule = {
  name: "Jira",
  kind: "url",
  pattern: "BST-{num}",
  url: "https://jira.example.com/browse/BST-{num}",
  enabled: true,
};
const SESSIONS: LinkRule = {
  name: "Sessions",
  kind: "session",
  pattern: "",
  url: null,
  enabled: true,
};
const RULES = [JIRA, GITHUB, GITLAB, AZURE, SESSIONS];

const repository = (origin: string, name: string, provider: string): SessionGitRepository => ({
  provider,
  origin,
  repository: name,
  pullNumbers: new Set(),
});
const IN_GITHUB = repository("https://github.com", "acme/app", "github");
const IN_GITLAB = repository("https://gitlab.com", "group/sub/app", "gitlab");
const IN_AZURE = repository("https://dev.azure.com", "org/proj/app", "azure_devops");

const resolve = (href: string, session: SessionGitRepository | null, rules = RULES) =>
  createLinkTargetResolver(rules, session, "https://omnigent.example.com")(href);

describe("createLinkTargetResolver", () => {
  it("writes a GitHub pull request as PR #N in its own repository, owner/repo#N elsewhere", () => {
    const own = resolve("https://github.com/acme/app/pull/84", IN_GITHUB);
    expect(own).toMatchObject({ kind: "request", provider: "GitHub", reference: "PR #84" });
    expect(resolve("https://github.com/acme/app/pull/84/files", IN_GITHUB)?.reference).toBe(
      "PR #84",
    );
    expect(resolve("https://github.com/other/lib/pull/84", IN_GITHUB)?.reference).toBe(
      "other/lib#84",
    );
    // Without a repository, every reference is qualified.
    expect(resolve("https://github.com/acme/app/pull/84", null)?.reference).toBe("acme/app#84");
    expect(resolve("https://github.com/acme/app/pull/84", IN_GITLAB)?.reference).toBe(
      "acme/app#84",
    );
  });

  it("writes a GitHub issue as issue #N in its own repository", () => {
    expect(resolve("https://github.com/ACME/App/issues/7", IN_GITHUB)).toMatchObject({
      kind: "issue",
      reference: "issue #7",
    });
    expect(resolve("https://github.com/other/lib/issues/7", IN_GITHUB)?.reference).toBe(
      "other/lib#7",
    );
  });

  it("uses GitLab's !N for merge requests, qualified with the project elsewhere", () => {
    expect(
      resolve("https://gitlab.com/group/sub/app/-/merge_requests/12", IN_GITLAB),
    ).toMatchObject({ kind: "request", provider: "GitLab", reference: "!12" });
    expect(resolve("https://gitlab.com/group/sub/app/-/issues/3", IN_GITLAB)?.reference).toBe(
      "issue #3",
    );
    expect(
      resolve("https://gitlab.com/group/other/-/merge_requests/12", IN_GITLAB)?.reference,
    ).toBe("group/other!12");
    expect(resolve("https://gitlab.com/group/other/-/issues/3", null)?.reference).toBe(
      "group/other#3",
    );
  });

  it("uses Azure DevOps' !N for pull requests and work item #N for its project's work items", () => {
    expect(
      resolve("https://dev.azure.com/org/proj/_git/app/pullrequest/12", IN_AZURE),
    ).toMatchObject({ kind: "request", provider: "Azure DevOps", reference: "!12" });
    expect(resolve("https://dev.azure.com/org/proj/_workitems/edit/5", IN_AZURE)).toMatchObject({
      kind: "issue",
      reference: "work item #5",
    });
    expect(
      resolve("https://dev.azure.com/org/proj/_git/other/pullrequest/12", IN_AZURE)?.reference,
    ).toBe("other!12");
  });

  it("reads a self-hosted host through its own git rule", () => {
    const rules = [git("Our GitLab", "gitlab", "git.example.com:8443")];
    const session = repository("https://git.example.com:8443", "team/app", "gitlab");
    expect(
      resolve("https://git.example.com:8443/team/app/-/merge_requests/4", session, rules),
    ).toMatchObject({ kind: "request", provider: "GitLab", reference: "!4" });
  });

  it("reads the session's host through the rule for its provider when no rule lists the host", () => {
    const enterprise = repository("https://github.example.com", "acme/app", "github");
    expect(resolve("https://github.example.com/acme/app/pull/9", enterprise)?.reference).toBe(
      "PR #9",
    );
  });

  it("falls back to the page when the host's git rule is off", () => {
    const rules = [{ ...GITHUB, enabled: false }];
    expect(resolve("https://github.com/acme/app/pull/84", IN_GITHUB, rules)).toMatchObject({
      kind: "web",
      provider: "github.com",
    });
  });

  it("reads a url rule back to the reference it links", () => {
    expect(resolve("https://jira.example.com/browse/BST-2135", null)).toMatchObject({
      kind: "rule",
      provider: "Jira",
      reference: "BST-2135",
    });
    // Only a URL the rule itself would produce.
    expect(resolve("https://jira.example.com/browse/OTHER-1", null)?.kind).toBe("web");
    expect(resolve("https://jira.example.com/browse/BST-12/comments", null)?.kind).toBe("web");
  });

  it("reads a raw-regex url rule back only through {0}", () => {
    const whole: LinkRule = {
      ...JIRA,
      name: "Tickets",
      pattern: "/[A-Z]{2,5}-\\d{1,6}/",
      url: "https://tickets.example.com/{0}",
    };
    const parts: LinkRule = {
      ...whole,
      pattern: "/([A-Z]+)-(\\d+)/",
      url: "https://t.example.com/{1}/{2}",
    };
    expect(resolve("https://tickets.example.com/OPS-42", null, [whole])?.reference).toBe("OPS-42");
    expect(resolve("https://t.example.com/OPS/42", null, [parts])?.kind).toBe("web");
  });

  it("names sessions by the session rule, as a reference or a link into this app", () => {
    expect(resolve("#omnigent-session-abc123def", null)).toMatchObject({
      kind: "session",
      provider: "Sessions",
      reference: "session:abc123def",
    });
    expect(
      resolve("https://omnigent.example.com/c/conv_0123456789abcdef?message=resp_1", null),
    ).toMatchObject({ kind: "session", reference: "session:conv_012…/…" });
    expect(resolve("https://omnigent.example.com/c/conv_1", null, [JIRA])?.kind).toBe("web");
    expect(resolve("https://elsewhere.example.com/c/conv_1", null)?.kind).toBe("web");
  });

  it("calls a claude.ai artifact an Artifact", () => {
    const artifact = resolve("https://claude.ai/artifact/aaa", null);
    expect(artifact).toMatchObject({ kind: "artifact", reference: "Artifact" });
    expect(linkTargetText(artifact!, "Patch catalog")).toBe("Patch catalog");
    expect(linkTargetText(artifact!, "")).toBe("Artifact");
    expect(linkTargetTag(artifact!)).toBe("Artifact");
  });

  it("falls back to the host and the page's title for any other page", () => {
    const page = resolve("https://www.example.com/docs/release/checklist", null);
    expect(page).toMatchObject({ kind: "web", provider: "example.com", host: "example.com" });
    expect(linkTargetText(page!, "Release checklist")).toBe("Release checklist");
    expect(linkTargetText(page!)).toBe("example.com/docs/release/…");
    expect(linkTargetTag(page!)).toBe("example.com");
  });

  it("shows a reference rather than a title for git, rule and session links", () => {
    const pull = resolve("https://github.com/acme/app/pull/84", IN_GITHUB)!;
    expect(linkTargetText(pull, "Fix the login race")).toBe("PR #84");
    expect(linkTargetTag(pull)).toBe("PR #84");
  });

  it("resolves nothing for a link that is not http(s)", () => {
    expect(resolve("mailto:someone@example.com", null)).toBeNull();
    expect(resolve("javascript:alert(1)", null)).toBeNull();
  });
});

const source = (messageId: string, text: string): ItemLabelSource => ({
  messageId,
  role: "assistant",
  text,
});
const indexOf = (...sources: ItemLabelSource[]) =>
  buildItemLabelIndex(
    sources.map((item) => ({ source: item, labels: itemLabelsIn(item.text), struck: [] })),
  );

describe("link label pages", () => {
  const PIN = source("m1", "[L1] **Login fix** https://github.com/acme/app/pull/84");

  it("takes a chat pin's page from its block, and a stored link's from the store", () => {
    const index = indexOf(PIN, source("m2", "See [L1] and [Q1] **Ship?** Yes."));
    expect(linkItemPage(index.items.get("L1")!)).toMatchObject({
      href: "https://github.com/acme/app/pull/84",
      title: "Login fix",
    });
    expect(linkItemPage(index.items.get("Q1")!)).toBeNull();

    const stored = {
      label: "L1",
      kind: "link",
      status: "open",
      title: "Stored title",
      url: "https://example.com/stored",
    } as StoredOpenItem;
    const merged = mergeStoredOpenItems(index, [stored]);
    expect(linkItemPage(merged.items.get("L1")!)).toEqual({
      href: "https://example.com/stored",
      title: "Stored title",
    });
  });

  it("finds the open label that pins a URL, however it is written", () => {
    const index = indexOf(PIN, source("m2", "Still on [L1]."));
    expect(linkItemPinning(index, "https://GITHUB.com/acme/app/pull/84")?.label).toBe("L1");
    expect(linkItemPinning(index, "https://github.com/acme/app/pull/85")).toBeNull();

    const closed = buildItemLabelIndex([
      { source: PIN, labels: ["L1"], struck: [] },
      { source: source("m2", "~~[L1]~~ merged."), labels: ["L1"], struck: ["L1"] },
    ]);
    expect(linkItemPinning(closed, "https://github.com/acme/app/pull/84")).toBeNull();
  });
});
