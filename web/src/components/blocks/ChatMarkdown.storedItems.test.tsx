// A stored item's chip previews the stored item and its thread, each reply once,
// never sentences found in the chat, and continues the thread with a reply box;
// a label only in the chat offers Record.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildItemCommentMessage, scanItemLabelSource } from "@/lib/itemComments";
import {
  getItemCommentState,
  registerItemCommentComposer,
  resetItemCommentDraftsForTests,
} from "@/lib/itemCommentDrafts";
import { publishStoredOpenItems, resetClosableItemLabelsForTests } from "@/lib/openItemAnswers";
import {
  ItemLabelIndexContext,
  ItemLabelMessageContext,
  ItemLabelSessionContext,
  buildItemLabelIndex,
  type ItemLabelIndex,
  type ItemLabelSource,
} from "@/lib/itemLabels";
import { CapabilitiesProvider } from "@/lib/CapabilitiesContext";
import type { ServerInfo } from "@/lib/capabilities";
import { openItemReadsKey } from "@/lib/openItemReads";
import { mergeStoredOpenItems, openItemsKey, type StoredOpenItem } from "@/lib/openItems";
import { storedItem } from "@/test/openItemsFixtures";
import { FilePathAwareMessageResponse } from "./ChatMarkdown";

const fetchMock = vi.hoisted(() => vi.fn());
const toastMock = vi.hoisted(() => vi.fn());
vi.mock(import("@/lib/identity"), async (importOriginal) => ({
  ...(await importOriginal()),
  authenticatedFetch: fetchMock,
}));
vi.mock("@/components/ui/toast", () => ({ showToast: toastMock }));
vi.mock(import("@/lib/capabilities"), async (importOriginal) => ({
  ...(await importOriginal()),
  getCachedServerInfo: () => ({ open_items: true }) as never,
}));

const SESSION_ID = "conv_1";

afterEach(() => {
  cleanup();
  fetchMock.mockReset();
  toastMock.mockReset();
  resetItemCommentDraftsForTests();
  resetClosableItemLabelsForTests();
  localStorage.clear();
});

const DEFINING: ItemLabelSource = {
  messageId: "resp_defining",
  role: "assistant",
  text: "- [Q1] **Cache per user?** It changes eviction.\n- [R1] **Flaky test.** It times out.",
};
const COMMENT: ItemLabelSource = {
  messageId: "msg_comment",
  role: "user",
  text: buildItemCommentMessage([
    { label: "Q1", title: "Cache per user?", comments: [{ text: "Why?", attachments: [] }] },
  ]),
};
// The agent's chat answer repeats the label and strikes it; neither shows in the card.
const ANSWER: ItemLabelSource = {
  messageId: "resp_answer",
  role: "assistant",
  text: "~~[Q1]~~ Yes, per user: eviction stays fair.",
};

function chatIndex(): ItemLabelIndex {
  return buildItemLabelIndex([DEFINING, COMMENT, ANSWER].map((s) => scanItemLabelSource(s)));
}

function renderChip(markdown: string, index: ItemLabelIndex) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={["/c/conv_1"]}>
        <ItemLabelSessionContext.Provider value={SESSION_ID}>
          <ItemLabelIndexContext.Provider value={index}>
            <ItemLabelMessageContext.Provider value="resp_later">
              <FilePathAwareMessageResponse>{markdown}</FilePathAwareMessageResponse>
            </ItemLabelMessageContext.Provider>
          </ItemLabelIndexContext.Provider>
        </ItemLabelSessionContext.Provider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("a stored item's chip", () => {
  it("shows the stored thread and resolution once, not the chat's reply or close", async () => {
    const index = mergeStoredOpenItems(chatIndex(), [
      storedItem("Q1", {
        status: "closed",
        closed_by: "agent",
        closed_at: 1_764_100_300,
        resolution: "Per user",
        replies: [
          { author: "user", text: "Why?", at: 1_764_100_100 },
          { author: "agent", text: "Eviction stays fair per user.", at: 1_764_100_200 },
        ],
      }),
    ]);
    renderChip("Recap: [Q1].", index);
    const chip = await screen.findByRole("button", { name: /Show item Q1/ });
    expect(chip.className).toContain("line-through");
    fireEvent.click(chip);

    const replies = await screen.findAllByTestId("open-item-reply");
    expect(replies.map((reply) => reply.dataset.author)).toEqual(["user", "agent"]);
    expect(screen.queryByText(/Agent replied/)).toBeNull();
    expect(screen.queryByText(/Yes, per user/)).toBeNull();
    expect(screen.queryByTestId("item-comment")).toBeNull();
    const resolution = screen.getByTestId("open-item-resolution");
    expect(resolution.textContent).toContain("Closed by the agent");
    expect(resolution.textContent).toContain("Per user");
    expect(screen.queryByRole("button", { name: "Record" })).toBeNull();
  });

  it("highlights the agent's replies the person has not seen and marks the thread read", async () => {
    const item: StoredOpenItem = storedItem("Q1", {
      replies: [
        { author: "user", text: "Why?", at: 1_764_100_100 },
        { author: "agent", text: "Eviction stays fair per user.", at: 1_764_100_200 },
      ],
    });
    const queryClient = new QueryClient();
    queryClient.setQueryData(openItemsKey(SESSION_ID), [item]);
    queryClient.setQueryData(openItemReadsKey(SESSION_ID), { Q1: 1_764_100_100 });
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ seen: { Q1: 1_764_100_200 } })));
    const index = mergeStoredOpenItems(chatIndex(), [item]);
    render(
      <QueryClientProvider client={queryClient}>
        <CapabilitiesProvider info={{ open_items: true } as ServerInfo}>
          <MemoryRouter initialEntries={["/c/conv_1"]}>
            <ItemLabelSessionContext.Provider value={SESSION_ID}>
              <ItemLabelIndexContext.Provider value={index}>
                <ItemLabelMessageContext.Provider value="resp_later">
                  <FilePathAwareMessageResponse>{"Recap: [Q1]."}</FilePathAwareMessageResponse>
                </ItemLabelMessageContext.Provider>
              </ItemLabelIndexContext.Provider>
            </ItemLabelSessionContext.Provider>
          </MemoryRouter>
        </CapabilitiesProvider>
      </QueryClientProvider>,
    );
    const chip = await screen.findByRole("button", { name: /Show item Q1.*, new reply$/ });
    expect(within(chip).getByTestId("item-chip-unread")).toBeTruthy();
    fireEvent.click(chip);

    const replies = await screen.findAllByTestId("open-item-reply");
    expect(replies.map((reply) => reply.dataset.new ?? "")).toEqual(["", "true"]);
    expect(screen.getByTestId("open-item-new-divider")).toBeTruthy();
    await waitFor(() =>
      expect(queryClient.getQueryData(openItemReadsKey(SESSION_ID))).toEqual({
        Q1: 1_764_100_200,
      }),
    );
    expect(within(chip).queryByTestId("item-chip-unread")).toBeNull();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect([url, JSON.parse(init.body as string)]).toEqual([
      "/v1/sessions/conv_1/open-items/reads",
      { seen: [{ label: "Q1", at: 1_764_100_200 }] },
    ]);
  });

  it("leads a link item's card with its title and URL, the chat excerpt folded after", async () => {
    const mention: ItemLabelSource = {
      messageId: "resp_drafts",
      role: "assistant",
      text: "The upstream drafts are on [L1] for you to read.",
    };
    const index = mergeStoredOpenItems(buildItemLabelIndex([scanItemLabelSource(mention)]), [
      storedItem("L1", {
        title: "Upstream drafts",
        url: "https://claude.ai/artifact/abc",
        created_at: Math.floor(Date.now() / 1000) - 11 * 3600,
      }),
    ]);
    renderChip("Read the drafts on [L1].", index);
    // A link label's chip names the page it pins.
    fireEvent.click(await screen.findByRole("button", { name: /Show link L1, Upstream drafts/ }));

    const summary = await screen.findByTestId("stored-item-summary");
    expect(summary.textContent).toContain("Upstream drafts");
    expect(summary.textContent).toContain("https://claude.ai/artifact/abc");
    const link = within(summary).getByRole("link", { name: "Artifact" });
    expect((link as HTMLAnchorElement).href).toBe("https://claude.ai/artifact/abc");
    expect((link as HTMLAnchorElement).target).toBe("_blank");
    // The card's age is when the item was raised in the store.
    const labels = screen.getAllByText("L1", { selector: "span.font-mono" });
    expect(labels.map((label) => label.parentElement?.textContent)).toContain(
      "L1 · Raised 11h ago",
    );
    const context = screen.getByTestId("item-chat-context") as HTMLDetailsElement;
    expect(context.open).toBe(false);
    expect(
      summary.compareDocumentPosition(context) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(context.textContent).toContain("In the conversation · Agent");
    expect(context.textContent).toContain("for you to read");
  });

  it("continues the thread, then the folded chat excerpt, then the reply box", async () => {
    const unregister = registerItemCommentComposer(SESSION_ID);
    const stored = storedItem("Q1", {
      replies: [{ author: "agent", text: "Per user, I think.", at: 1_764_100_200 }],
    });
    publishStoredOpenItems(SESSION_ID, [stored]);
    renderChip("Recap: [Q1].", mergeStoredOpenItems(chatIndex(), [stored]));
    fireEvent.click(await screen.findByRole("button", { name: /Show item Q1/ }));

    const thread = await screen.findByTestId("open-item-reply");
    const box = screen.getByRole("textbox", { name: "Reply to Q1" });
    const context = screen.getByTestId("item-chat-context");
    expect(thread.compareDocumentPosition(context) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Last, so its sticky section stays at the card's bottom even with the excerpt expanded.
    expect(context.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(document.activeElement).not.toBe(box);
    // Comment and close shows once there is a reply to send.
    expect(screen.queryByRole("button", { name: "Comment and close" })).toBeNull();

    fireEvent.change(box, { target: { value: "Yes, per user." } });
    fireEvent.click(screen.getByRole("button", { name: "Comment and close" }));
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    // Reply closes the card; opened again, it lists the reply as pending above the box.
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Reply to Q1" })).toBeNull());
    fireEvent.click(screen.getAllByRole("button", { name: /Show item Q1/ })[0]);
    const pending = await screen.findByTestId("item-comment-draft");
    const reopenedBox = screen.getByRole("textbox", { name: "Reply to Q1" });
    expect(
      pending.compareDocumentPosition(reopenedBox) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(getItemCommentState(SESSION_ID).drafts).toMatchObject([
      { label: "Q1", text: "Yes, per user.", closes: true },
    ]);
    expect(screen.getByRole("button", { name: "Comment and close" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    unregister();
  });

  it("offers no Comment and close on a closed stored item", async () => {
    const unregister = registerItemCommentComposer(SESSION_ID);
    const stored = storedItem("Q1", { status: "closed", closed_by: "agent", resolution: "Done" });
    publishStoredOpenItems(SESSION_ID, [stored]);
    renderChip("Recap: [Q1].", mergeStoredOpenItems(chatIndex(), [stored]));
    fireEvent.click(await screen.findByRole("button", { name: /Show item Q1/ }));
    fireEvent.change(await screen.findByRole("textbox", { name: "Reply to Q1" }), {
      target: { value: "Thanks." },
    });
    expect(screen.queryByRole("button", { name: "Comment and close" })).toBeNull();
    unregister();
  });

  it("stays open when the chat struck its label but the store keeps it open", async () => {
    const index = mergeStoredOpenItems(chatIndex(), [storedItem("Q1"), storedItem("R1")]);
    renderChip("Recap: [Q1].", index);
    const chip = await screen.findByRole("button", { name: /Show item Q1/ });
    expect(chip.className).not.toContain("line-through");
  });
});

describe("a label only in the chat", () => {
  it("offers Record to a person who can comment, and stores it under its own label", async () => {
    const unregister = registerItemCommentComposer(SESSION_ID);
    const index = mergeStoredOpenItems(chatIndex(), [storedItem("Q1")]);
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ items: [{ item: storedItem("R1") }] })),
    );
    renderChip("Still flaky: [R1].", index);
    fireEvent.click(await screen.findByRole("button", { name: /Show item R1/ }));
    // The chat's own block is the card, as before: there is no stored record to lead with.
    expect(await screen.findByText(/It times out/)).toBeTruthy();
    expect(screen.queryByTestId("stored-item-summary")).toBeNull();
    expect(screen.queryByTestId("item-chat-context")).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Record" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/v1/sessions/conv_1/open-items/import");
    expect(JSON.parse(init.body as string).items).toEqual([
      expect.objectContaining({ kind: "risk", label: "R1", title: "Flaky test." }),
    ]);
    await waitFor(() => expect(toastMock).toHaveBeenCalledWith("Recorded R1 as an open item"));
    unregister();
  });
});
