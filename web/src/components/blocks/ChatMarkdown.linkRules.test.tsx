// Link rules in chat markdown: references in plain text become links after
// file links have taken theirs, and text in links, code and
// code blocks is never rewritten.

import { noteSpaceFrameOnScreen, takeSpaceItem } from "@/spaces/host/spaceItemLinks";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PullRequestInfo } from "@/hooks/usePullRequests";
import {
  compileLinkRules,
  type LinkRule,
  type LinkMatcher,
  LinkRuleMatchersContext,
  type SessionGitRepository,
} from "@/lib/linkRules";
import { FileViewerContext } from "@/shell/FileViewerContext";
import { FilePathAwareMessageResponse } from "./ChatMarkdown";

const SPACE_ID = "0ded7cd7b17f4bebbc64d1655069f938";
const JIRA: LinkRule = {
  name: "Jira",
  kind: "url",
  pattern: "BST-{num}",
  url: "https://jira.example.com/browse/BST-{num}",
  enabled: true,
};
const GITHUB_RULE: LinkRule = {
  name: "GitHub",
  kind: "git",
  provider: "github",
  host: "github.com",
  pattern: "",
  url: null,
  enabled: true,
};
const SESSION_RULE: LinkRule = {
  name: "Sessions",
  kind: "session",
  pattern: "",
  url: null,
  enabled: true,
};
const GITHUB: SessionGitRepository = {
  provider: "github",
  origin: "https://git.example.com",
  repository: "acme/app",
  pullNumbers: new Set(),
};

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 404 })),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{`${location.pathname}${location.search}`}</output>;
}

function renderMarkdown(
  markdown: string,
  rules: LinkRule[] = [JIRA],
  breaks = false,
  session: SessionGitRepository | null = GITHUB,
) {
  return render(
    markdownTree(markdown, compileLinkRules(rules, session), new QueryClient(), breaks),
  );
}

function markdownTree(
  markdown: string,
  matchers: readonly LinkMatcher[],
  client: QueryClient,
  breaks = false,
  linkPullRequestRefs = false,
) {
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/c/current"]}>
        <LinkRuleMatchersContext.Provider value={matchers}>
          <FilePathAwareMessageResponse breaks={breaks} linkPullRequestRefs={linkPullRequestRefs}>
            {markdown}
          </FilePathAwareMessageResponse>
        </LinkRuleMatchersContext.Provider>
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

function linkFor(text: string): HTMLAnchorElement | null {
  return (screen.queryByText(text, { selector: "a" }) as HTMLAnchorElement | null) ?? null;
}

describe("chat link rules", () => {
  it("links a reference in plain text with the rule's name as its title", async () => {
    renderMarkdown("Tracking BST-2135 here.");
    const link = await screen.findByText("BST-2135", { selector: "a" });
    expect(link.getAttribute("href")).toBe("https://jira.example.com/browse/BST-2135");
    expect(link.getAttribute("title")).toBe("Jira");
  });

  it("applies to user messages rendered with line breaks too", async () => {
    renderMarkdown("first line\nBST-7", [JIRA], true);
    expect((await screen.findByText("BST-7", { selector: "a" })).getAttribute("href")).toBe(
      "https://jira.example.com/browse/BST-7",
    );
  });

  it("leaves inline code, code blocks and existing links alone", async () => {
    renderMarkdown(
      [
        "Inline `BST-1` code.",
        "",
        "```",
        "BST-2 in a block",
        "```",
        "",
        "[BST-3 link](https://example.com/other) and BST-4.",
      ].join("\n"),
    );
    await screen.findByText("BST-4", { selector: "a" });
    expect(screen.getByText("BST-1").tagName).toBe("CODE");
    expect(linkFor("BST-1")).toBe(null);
    expect(screen.getByText(/BST-2 in a block/).closest("a")).toBe(null);
    expect(screen.getByText("BST-3 link").getAttribute("href")).toBe("https://example.com/other");
  });

  it("runs after file links", async () => {
    renderMarkdown("BST-5 and [notes](docs/BST-6.md).");
    await screen.findByText("BST-5", { selector: "a" });
    // The file link keeps its path; the rule doesn't relink its text.
    expect(linkFor("BST-6")).toBe(null);
  });

  it("encodes what a hostile message puts in a capture", async () => {
    const rule: LinkRule = {
      name: "Any",
      kind: "url",
      pattern: "/T:([^ ]{1,30})/",
      url: "https://e.example/q?x={1}",
      enabled: true,
    };
    renderMarkdown('T:"onmouseover=alert(1)', [rule]);
    const link = await screen.findByText('T:"onmouseover=alert(1)', { selector: "a" });
    expect(link.getAttribute("href")).toBe("https://e.example/q?x=%22onmouseover%3Dalert(1)");
    expect(link.getAttribute("onmouseover")).toBe(null);
  });

  it("links GitHub references on the session's repository host", async () => {
    renderMarkdown("Fixes issue #12.", [GITHUB_RULE]);
    expect((await screen.findByText("issue #12", { selector: "a" })).getAttribute("href")).toBe(
      "https://git.example.com/acme/app/issues/12",
    );
  });

  it("links issue and pull request references except inside code", async () => {
    renderMarkdown(
      [
        "Reported in issue #12, fixed by PR #34 and backported in other/project#56. Not #90.",
        "The span `#78` and the block below stay plain:",
        "",
        "```sh",
        "gh pr checkout 34  # not a reference: #34",
        "```",
      ].join("\n"),
      [GITHUB_RULE],
    );
    expect((await screen.findByText("issue #12", { selector: "a" })).getAttribute("href")).toBe(
      "https://git.example.com/acme/app/issues/12",
    );
    // A bare number is never guessed onto the session's repository.
    expect(linkFor("#90")).toBe(null);
    expect((await screen.findByText("PR #34", { selector: "a" })).getAttribute("href")).toBe(
      "https://git.example.com/acme/app/pull/34",
    );
    // Another owner's repository is GitHub's, not the Enterprise host's.
    expect(linkFor("other/project#56")?.getAttribute("href")).toBe(
      "https://github.com/other/project/issues/56",
    );
    expect(screen.getByText("#78").tagName).toBe("CODE");
  });

  it("leaves bare references as text when the session has no repository", async () => {
    renderMarkdown("Reported in #12, fixed by PR #34 in acme/web#5.", [GITHUB_RULE], false, null);
    expect((await screen.findByText("acme/web#5", { selector: "a" })).getAttribute("href")).toBe(
      "https://github.com/acme/web/issues/5",
    );
    expect(linkFor("#12")).toBe(null);
    expect(linkFor("PR #34")).toBe(null);
  });

  it("re-renders a message when its rules arrive after it rendered", async () => {
    const client = new QueryClient();
    const view = render(markdownTree("Fixes PR #12.", [], client));
    await screen.findByText(/Fixes PR #12/);
    expect(linkFor("PR #12")).toBe(null);
    view.rerender(markdownTree("Fixes PR #12.", compileLinkRules([GITHUB_RULE], GITHUB), client));
    expect((await screen.findByText("PR #12", { selector: "a" })).getAttribute("href")).toBe(
      "https://git.example.com/acme/app/pull/12",
    );
  });

  it("keeps a message mounted when new rules leave its links as they were", async () => {
    const client = new QueryClient();
    const view = render(markdownTree("Plain words, no references.", [], client));
    const plain = await screen.findByText(/Plain words/);
    // Rules arrive: nothing in this message is a reference.
    view.rerender(
      markdownTree("Plain words, no references.", compileLinkRules([JIRA], GITHUB), client),
    );
    expect(screen.getByText(/Plain words/)).toBe(plain);

    // The same rules compiled again (a repository poll, a settings refetch).
    view.rerender(markdownTree("See BST-7 today.", compileLinkRules([JIRA], GITHUB), client));
    const linked = await screen.findByText("BST-7", { selector: "a" });
    view.rerender(markdownTree("See BST-7 today.", compileLinkRules([JIRA], GITHUB), client));
    expect(screen.getByText("BST-7", { selector: "a" })).toBe(linked);
  });

  it("keeps a message mounted when new rules match only its code", async () => {
    const client = new QueryClient();
    const view = render(markdownTree("Run `BST-7` first.", [], client));
    const paragraph = await screen.findByText(/Run/);
    view.rerender(markdownTree("Run `BST-7` first.", compileLinkRules([JIRA], GITHUB), client));
    expect(screen.getByText(/Run/)).toBe(paragraph);
    expect(linkFor("BST-7")).toBe(null);
  });

  it("keeps a message mounted when new rules match only its math", async () => {
    const client = new QueryClient();
    const message = "Solve it first.\n\n$$\nBST-7\n$$";
    const view = render(markdownTree(message, [], client));
    const paragraph = await screen.findByText(/Solve it first/);
    view.rerender(markdownTree(message, compileLinkRules([JIRA], GITHUB), client));
    expect(screen.getByText(/Solve it first/)).toBe(paragraph);
    expect(linkFor("BST-7")).toBe(null);
  });

  it("keeps a message mounted when rules turn on and it holds no pull request reference", async () => {
    const client = new QueryClient();
    const message = "Use color #123456 for the header.";
    const view = render(markdownTree(message, [], client, false, true));
    const paragraph = await screen.findByText(/Use color/);
    view.rerender(markdownTree(message, compileLinkRules([JIRA], GITHUB), client, false, true));
    expect(screen.getByText(/Use color/)).toBe(paragraph);
  });

  it("follows new rules for a reference written with a Markdown escape", async () => {
    const client = new QueryClient();
    const escaped = "See BST\\-7 today.";
    const elsewhere: LinkRule = { ...JIRA, url: "https://tickets.example.com/BST-{num}" };
    const view = render(markdownTree(escaped, compileLinkRules([JIRA], GITHUB), client));
    expect((await screen.findByText("BST-7", { selector: "a" })).getAttribute("href")).toBe(
      "https://jira.example.com/browse/BST-7",
    );
    view.rerender(markdownTree(escaped, compileLinkRules([elsewhere], GITHUB), client));
    await waitFor(() =>
      expect(linkFor("BST-7")?.getAttribute("href")).toBe("https://tickets.example.com/BST-7"),
    );
  });

  it("opens a session reference in the app at the message", async () => {
    renderMarkdown("See session:abc123def/resp_9 for context.", [SESSION_RULE]);
    const link = await screen.findByText("session:abc123def/resp_9", { selector: "a" });
    expect(link.getAttribute("href")).toBe("/c/abc123def?message=resp_9");
    fireEvent.click(link);
    expect(screen.getByTestId("location").textContent).toBe("/c/abc123def?message=resp_9");
  });

  it.each([
    [`See space:${SPACE_ID}/N7 for context.`, `space:${SPACE_ID}/N7`, "?item=n7"],
    [`See [N7](space:${SPACE_ID}/n7).`, "N7", "?item=n7"],
    [`See [the list](space:${SPACE_ID}).`, "the list", ""],
  ])("opens a space reference in the app: %s", async (markdown, text, query) => {
    renderMarkdown(markdown, [SESSION_RULE]);
    const link = await screen.findByText(text, { selector: "a" });
    expect(link.getAttribute("href")).toBe(`${window.location.origin}/space/${SPACE_ID}${query}`);
    fireEvent.click(link);
    expect(screen.getByTestId("location").textContent).toBe(`/space/${SPACE_ID}${query}`);
  });

  it("opens a space reference's item without leaving the page when the space is on screen", async () => {
    const leave = noteSpaceFrameOnScreen(SPACE_ID);
    renderMarkdown(`See [N7](space:${SPACE_ID}/n7).`, [SESSION_RULE]);
    const before = screen.getByTestId("location").textContent;
    fireEvent.click(await screen.findByText("N7", { selector: "a" }));
    expect(screen.getByTestId("location").textContent).toBe(before);
    expect(takeSpaceItem(SPACE_ID)).toBe("n7");
    leave();
  });

  it("keeps a hand-written session href as text where no rules apply", async () => {
    const { container } = render(
      <MemoryRouter>
        <FilePathAwareMessageResponse>
          {"[forged](#omnigent-session-abc123def) and BST-8"}
        </FilePathAwareMessageResponse>
      </MemoryRouter>,
    );
    await screen.findByText(/and BST-8/);
    expect(container.querySelector("a")).toBe(null);
  });
});

// Where the built-in pull request links read the session's pull requests from.
const FILE_VIEWER = {
  openFile: () => {},
  openGithubTab: () => {},
  isChangedPath: () => false,
  conversationId: "current",
  workspaceRoot: "/home/u/ws",
  workspaceHome: "/home/u",
};

describe("a bare #123 beside link rules", () => {
  // The session links one pull request, acme/app#4242; its workspace is that repository.
  const INFO: PullRequestInfo = {
    object: "session.github.info",
    available: true,
    repo: { name_with_owner: "acme/app", host: "github.com" },
    workspace_repo: { name_with_owner: "acme/app", host: "github.com" },
    prs: [
      {
        url: "https://github.com/acme/app/pull/4242",
        host: "github.com",
        repository: "acme/app",
        number: 4242,
        relationship: "attached",
      },
    ],
  };
  const ON_GITHUB: SessionGitRepository = {
    provider: "github",
    origin: "https://github.com",
    repository: "acme/app",
    pullNumbers: new Set([4242]),
  };

  function renderInSession(markdown: string, rules: LinkRule[]) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(["github-info", "current"], INFO);
    const tree = (withRules: LinkRule[]) => (
      <FileViewerContext.Provider value={FILE_VIEWER}>
        {markdownTree(markdown, compileLinkRules(withRules, ON_GITHUB), client, false, true)}
      </FileViewerContext.Provider>
    );
    const view = render(tree(rules));
    return { rerender: (withRules: LinkRule[]) => view.rerender(tree(withRules)) };
  }
  /** Each link's text and where it goes; pull request links wrap their text in a label. */
  const links = () =>
    Object.fromEntries(
      screen
        .getAllByRole("link")
        .map((link) => [link.textContent?.trim() ?? "", link.getAttribute("href")]),
    );

  it("links only to a pull request the session links, and the rules keep their own forms", async () => {
    renderInSession("Landed in #4242, unlike #9999; see PR #7, issue #8 and other/project#56.", [
      GITHUB_RULE,
    ]);
    await screen.findByRole("link", { name: /PR #7/ });
    // #9999 is not on the session repository's issue page: it could be any repository's.
    expect(links()).toEqual({
      "#4242": "https://github.com/acme/app/pull/4242",
      "PR #7": "https://github.com/acme/app/pull/7",
      "issue #8": "https://github.com/acme/app/issues/8",
      "other/project#56": "https://github.com/other/project/issues/56",
    });
  });

  it("keeps the built-in link of a pull request written as PR 4242", async () => {
    renderInSession("Landed in PR 4242; see issue #8.", [GITHUB_RULE]);
    await screen.findByRole("link", { name: /issue #8/ });
    expect(links()).toMatchObject({ "issue #8": "https://github.com/acme/app/issues/8" });
    expect(Object.values(links())).toContain("https://github.com/acme/app/pull/4242");
  });

  it("goes to a rule of the user's that matches it", async () => {
    const tickets: LinkRule = {
      name: "Tickets",
      kind: "url",
      pattern: "#{num}",
      url: "https://tickets.example.com/{num}",
      enabled: true,
    };
    renderInSession("Landed in #4242.", [tickets, GITHUB_RULE]);
    await screen.findByRole("link", { name: /#4242/ });
    expect(links()).toEqual({ "#4242": "https://tickets.example.com/4242" });
  });

  it("hands a qualified reference to rules that arrive after the message rendered", async () => {
    const view = renderInSession("Landed after other/project#56.", []);
    await screen.findByRole("link", { name: /other\/project#56/ });
    view.rerender([JIRA]);
    await waitFor(() =>
      expect(screen.queryByRole("link", { name: /other\/project#56/ })).toBe(null),
    );
  });

  it("leaves a qualified reference to the rules, which link it or not", async () => {
    renderInSession("Landed in #4242, after other/project#56 and BST-1.", [JIRA]);
    await screen.findByRole("link", { name: /BST-1/ });
    expect(links()).toEqual({
      "#4242": "https://github.com/acme/app/pull/4242",
      "BST-1": "https://jira.example.com/browse/BST-1",
    });
    expect(screen.getByText(/after other\/project#56 and/)).toBeTruthy();
  });
});
