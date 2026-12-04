// Links in chat show what they point at: a link label's chip shows the pinned
// page's target, a bare URL a label pins shows as that chip, and links the
// rules know carry their kind's icon.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ItemLabelIndexContext,
  ItemLabelMessageContext,
  ItemLabelSessionContext,
  buildItemLabelIndex,
  itemLabelsIn,
  struckItemLabelsIn,
  type ItemLabelSource,
} from "@/lib/itemLabels";
import {
  LinkRuleMatchersContext,
  compileLinkRules,
  type LinkRule,
  type SessionGitRepository,
} from "@/lib/linkRules";
import { LinkTargetResolverContext, createLinkTargetResolver } from "@/lib/linkTargets";
import { FilePathAwareMessageResponse } from "./ChatMarkdown";

const GITHUB: LinkRule = {
  name: "GitHub",
  kind: "git",
  provider: "github",
  host: "github.com",
  pattern: "",
  url: null,
  enabled: true,
};
const JIRA: LinkRule = {
  name: "Jira",
  kind: "url",
  pattern: "BST-{num}",
  url: "https://jira.example.com/browse/BST-{num}",
  enabled: true,
};
const RULES = [GITHUB, JIRA];
const SESSION: SessionGitRepository = {
  provider: "github",
  origin: "https://github.com",
  repository: "acme/app",
  pullNumbers: new Set(),
};
const PR_URL = "https://github.com/acme/app/pull/84";
const MATCHERS = compileLinkRules(RULES, SESSION);
const RESOLVER = createLinkTargetResolver(RULES, SESSION);

const message = (messageId: string, text: string): ItemLabelSource => ({
  messageId,
  role: "assistant",
  text,
});
const PINS = message(
  "m1",
  `[L1] **Login fix** ${PR_URL}\n\n[L2] **Release checklist** https://example.com/checklist`,
);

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

function renderIn(messageId: string, markdown: string, sources: ItemLabelSource[] = [PINS]) {
  const index = buildItemLabelIndex(
    sources.map((source) => ({
      source,
      labels: itemLabelsIn(source.text),
      struck: struckItemLabelsIn(source.text),
    })),
  );
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={["/c/conv_1"]}>
        <ItemLabelSessionContext.Provider value="conv_1">
          <ItemLabelIndexContext.Provider value={index}>
            <ItemLabelMessageContext.Provider value={messageId}>
              <LinkRuleMatchersContext.Provider value={MATCHERS}>
                <LinkTargetResolverContext.Provider value={RESOLVER}>
                  <FilePathAwareMessageResponse>{markdown}</FilePathAwareMessageResponse>
                </LinkTargetResolverContext.Provider>
              </LinkRuleMatchersContext.Provider>
            </ItemLabelMessageContext.Provider>
          </ItemLabelIndexContext.Provider>
        </ItemLabelSessionContext.Provider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const linkKind = (element: Element) =>
  element.querySelector("[data-link-kind]")?.getAttribute("data-link-kind");

describe("link label chips", () => {
  it("show the pinned pull request as its reference, with the label as a tag", async () => {
    renderIn("m2", "Merged [L1] after review.");
    const chip = await screen.findByRole("button", { name: "Show link L1, PR #84" });
    expect(chip.getAttribute("data-link-chip")).toBe("L1");
    expect(chip.textContent).toBe("L1PR #84");
    expect(within(chip).getByText("L1").className).toContain("font-mono");
    expect(linkKind(chip)).toBe("request");
  });

  it("show another page by its title, with the page icon", async () => {
    renderIn("m2", "Tick off [L2] before the release.");
    const chip = await screen.findByRole("button", { name: "Show link L2, Release checklist" });
    expect(linkKind(chip)).toBe("web");
  });

  it("keep the plain badge in the message that pins the link", async () => {
    renderIn("m1", PINS.text);
    const badge = await screen.findAllByRole("button", { name: /Show item L/ });
    expect(badge.map((chip) => chip.textContent)).toEqual(["L1", "L2"]);
    expect(screen.queryByRole("button", { name: /Show link/ })).toBeNull();
  });

  it("strike a closed link's chip", async () => {
    const closing = message("m3", "~~[L1]~~ merged.");
    renderIn("m4", "As said, [L1].", [PINS, closing]);
    const chip = await screen.findByRole("button", { name: "Show link L1, PR #84 (closed)" });
    expect(chip.className).toContain("line-through");
  });
});

describe("bare URLs a label pins", () => {
  it("show as the label's chip in a later message", async () => {
    renderIn("m2", `CI is green on ${PR_URL} now.`);
    const chip = await screen.findByRole("button", { name: "Show link L1, PR #84" });
    expect(chip.textContent).toBe("L1PR #84");
    expect(screen.queryByRole("link", { name: PR_URL })).toBeNull();
  });

  it("stay links in the message that pins them, and when written with their own text", async () => {
    renderIn("m1", PINS.text);
    expect(await screen.findByRole("link", { name: /PR #84/ })).toBeTruthy();
    cleanup();

    renderIn("m2", `See [the fix](${PR_URL}).`);
    const link = await screen.findByRole("link", { name: /the fix/ });
    expect(link.getAttribute("href")).toBe(PR_URL);
    expect(screen.queryByRole("button", { name: /Show link/ })).toBeNull();
  });
});

describe("links in prose", () => {
  it("carry their kind's icon in the link colour, not a pill", async () => {
    renderIn(
      "m2",
      "Fixed in PR #84, tracked as BST-2135; [the fix](https://github.com/acme/app/pull/84).",
    );
    const pull = await screen.findByRole("link", { name: /PR #84/ });
    expect(linkKind(pull)).toBe("request");
    expect(pull.getAttribute("title")).toBe(`GitHub · ${PR_URL}`);
    expect(pull.className).toContain("text-link");
    expect(pull.className).not.toContain("rounded");

    const ticket = screen.getByRole("link", { name: /BST-2135/ });
    expect(linkKind(ticket)).toBe("rule");
    expect(ticket.getAttribute("title")).toBe("Jira · https://jira.example.com/browse/BST-2135");
    expect(linkKind(screen.getByRole("link", { name: /the fix/ }))).toBe("request");
  });

  it("write a bare URL a rule knows as its reference, and leave other pages alone", async () => {
    renderIn(
      "m2",
      "Opened https://jira.example.com/browse/BST-7 and https://example.com/page.",
      [],
    );
    const ticket = await screen.findByRole("link", { name: /BST-7/ });
    expect(ticket.textContent?.trim()).toBe("BST-7");
    const page = screen.getByRole("link", { name: "https://example.com/page" });
    expect(linkKind(page)).toBeUndefined();
  });
});
