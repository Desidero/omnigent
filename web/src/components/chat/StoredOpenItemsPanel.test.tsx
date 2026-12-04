import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const viewport = vi.hoisted(() => ({ mobile: false }));
const access = vi.hoisted(() => ({ canEdit: true }));
const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/useIsMobileViewport", () => ({ useIsMobileViewport: () => viewport.mobile }));
vi.mock("@/hooks/usePermissions", () => ({ useCanEdit: () => access.canEdit }));
vi.mock(import("@/lib/identity"), async (importOriginal) => ({
  ...(await importOriginal()),
  authenticatedFetch: fetchMock,
}));

import { TooltipProvider } from "@/components/ui/tooltip";
import {
  getItemCommentState,
  registerItemCommentComposer,
  resetItemCommentDraftsForTests,
  saveItemCommentDraft,
  useItemCommentRequest,
} from "@/lib/itemCommentDrafts";
import { useStoredOpenItems } from "@/hooks/useStoredOpenItems";
import { CapabilitiesProvider } from "@/lib/CapabilitiesContext";
import type { ServerInfo } from "@/lib/capabilities";
import {
  DISMISSED_ITEMS_LABEL_KEY,
  ItemLabelIndexContext,
  ItemLabelSessionContext,
  buildItemLabelIndex,
  itemLabelsIn,
  struckItemLabelsIn,
  type ItemLabelSource,
} from "@/lib/itemLabels";
import { OPEN_ITEMS_UNREAD_KEY } from "@/lib/openItemsUnread";
import { openItemReadsKey, type OpenItemReads } from "@/lib/openItemReads";
import { mergeStoredOpenItems, openItemsKey, type StoredOpenItem } from "@/lib/openItems";
import { NO_OPEN_ITEM_FILTERS, writeOpenItemsView } from "@/lib/openItemFilters";
import { collectSessionLinks } from "@/lib/sessionLinks";
import { SessionItemsHeaderSlot, useSessionItemsHeaderHost } from "@/shell/SessionItemsHeaderSlot";
import { storedItem } from "@/test/openItemsFixtures";
import { SessionItemsButton } from "./SessionItemsButton";
import { PANEL_CLOSE_RESOLUTION } from "./StoredOpenItemsPanel";

beforeEach(() => {
  viewport.mobile = false;
  access.canEdit = true;
});

afterEach(() => {
  cleanup();
  fetchMock.mockReset();
  writeOpenItemsView("conv_1", { filters: NO_OPEN_ITEM_FILTERS, toggledGroups: [] });
  window.localStorage.clear();
});

/** The header button inside the label scope the transcript gives it, store merged in. */
function TranscriptItems({ sources }: { sources: ItemLabelSource[] }) {
  const host = useSessionItemsHeaderHost("conv_1");
  const index = buildItemLabelIndex(
    sources.map((source) => ({
      source,
      labels: itemLabelsIn(source.text),
      struck: struckItemLabelsIn(source.text),
    })),
  );
  const merged = mergeStoredOpenItems(index, useStoredOpenItems("conv_1"));
  return (
    <ItemLabelIndexContext.Provider value={merged}>
      <ItemLabelSessionContext.Provider value="conv_1">
        {host && <SessionItemsButton host={host} links={collectSessionLinks(sources, index)} />}
      </ItemLabelSessionContext.Provider>
    </ItemLabelIndexContext.Provider>
  );
}

// A reader who has seen every thread, unless a test says otherwise.
const SEEN_EVERYTHING = 2_000_000_000;

function renderPanel(
  texts: string[],
  stored: StoredOpenItem[] | null,
  labels: Record<string, string> = {},
  reads?: OpenItemReads,
  route = "/",
) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(["session", "conv_1"], { id: "conv_1", labels });
  if (stored) queryClient.setQueryData(openItemsKey("conv_1"), stored);
  if (stored) {
    queryClient.setQueryData(
      openItemReadsKey("conv_1"),
      reads ?? Object.fromEntries(stored.map((item) => [item.label, SEEN_EVERYTHING])),
    );
  }
  const info = (stored ? { open_items: true } : { open_items: false }) as ServerInfo;
  const sources = texts.map((text, position): ItemLabelSource => ({
    messageId: `m${position}`,
    role: "assistant",
    text,
  }));
  render(
    <QueryClientProvider client={queryClient}>
      <CapabilitiesProvider info={info}>
        <MemoryRouter initialEntries={[route]}>
          <TooltipProvider>
            <SessionItemsHeaderSlot sessionId="conv_1" />
            <TranscriptItems sources={sources} />
          </TooltipProvider>
        </MemoryRouter>
      </CapabilitiesProvider>
    </QueryClientProvider>,
  );
  return queryClient;
}

const ITEMS = "- [Q1] **Backfill window.** Batch it?\n- [Q2] **Soft-deleted rows.** Copy or drop?";
const badge = () => screen.queryByTestId("session-items-count")?.textContent ?? null;
const badgeUnread = () => screen.queryByTestId("session-items-count")?.dataset.unread === "true";
const openPanel = () => {
  fireEvent.click(screen.getByTestId("session-items-trigger"));
  return within(screen.getByTestId("session-items-panel")).getByTestId("open-items");
};
const rowLabels = (panel: HTMLElement) =>
  within(panel)
    .queryAllByTestId("open-item-row")
    .map((row) => row.getAttribute("data-label"));

function respondWith(items: StoredOpenItem[]) {
  fetchMock.mockResolvedValueOnce(
    new Response(JSON.stringify({ items: items.map((item) => ({ label: item.label, item })) })),
  );
}

async function patchBody(call = 0) {
  await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(call));
  const [url, init] = fetchMock.mock.calls[call] as [string, RequestInit];
  expect(url).toBe("/v1/sessions/conv_1/open-items");
  expect(init.method).toBe("PATCH");
  return JSON.parse(init.body as string);
}

describe("the Open items panel on a server that stores them", () => {
  it("counts stored items by their stored status and lists chat-only labels as such", () => {
    renderPanel(
      [ITEMS, "- [R1] **Flaky test.**\n- [T1] **Rename later.**", "~~[Q1]~~ batching it."],
      [
        storedItem("Q1", { title: "Backfill window" }),
        storedItem("Q2", { status: "answered" }),
        storedItem("F3", { title: "Raised before the loaded history" }),
      ],
    );
    // Q1 stays open (the store says so), F3 counts though no loaded message has it,
    // R1 and T1 are chat-only and open; Q2 waits on the agent.
    expect(badge()).toBe("4");
    const panel = openPanel();
    expect(rowLabels(panel)).toEqual(["Q1", "R1", "F3", "T1", "Q2"]);
    expect(panel.textContent).toContain("Answered (1)");
    const r1 = within(panel).getByRole("button", { name: "Item R1, chat only" });
    expect(r1.textContent).toContain("chat only");
    // The chat struck Q1, but chat text never changes a stored item.
    const q1 = within(panel).getByRole("button", { name: "Item Q1" });
    expect(q1.textContent).not.toContain("closed in chat");
    expect(within(panel).getByRole("button", { name: "Dismiss item R1" })).toBeTruthy();
    expect(within(panel).getByRole("button", { name: "Close item Q1" })).toBeTruthy();
  });

  it("shows the button for stored items when no loaded message has a label", () => {
    renderPanel(["Nothing labelled here."], [storedItem("Q7")]);
    expect(badge()).toBe("1");
    expect(rowLabels(openPanel())).toEqual(["Q7"]);
  });

  it("closes a stored item in one tap through the API instead of dismissing it", async () => {
    const queryClient = renderPanel(
      [ITEMS, "Still on [Q2]."],
      [storedItem("Q1"), storedItem("Q2")],
    );
    expect(badge()).toBe("2");
    const panel = openPanel();
    respondWith([
      storedItem("Q2", { status: "closed", resolution: PANEL_CLOSE_RESOLUTION, closed_by: "user" }),
    ]);
    fireEvent.click(within(panel).getByRole("button", { name: "Close item Q2" }));
    expect(await patchBody()).toEqual({
      updates: [{ label: "Q2", status: "closed", resolution: PANEL_CLOSE_RESOLUTION }],
    });
    await waitFor(() => expect(badge()).toBe("1"));
    // The latest reply mentions Q2, so it stays first, struck through.
    expect(within(panel).getByRole("button", { name: "Item Q2 (closed)" })).toBeTruthy();
    // No dismissed-items label is written for a stored item.
    const session = queryClient.getQueryData<{ labels: Record<string, string> }>([
      "session",
      "conv_1",
    ]);
    expect(session?.labels[DISMISSED_ITEMS_LABEL_KEY]).toBeUndefined();
  });

  it("expands a row to its detail, thread and outcome, and reopens or retopics it", async () => {
    renderPanel(
      [ITEMS, "~~[Q1]~~ done.", "Looking at the rest."],
      [
        storedItem("Q1", {
          status: "closed",
          detail: "Batch the **backfill** nightly?",
          resolution: "Nightly batches",
          closed_by: "agent",
          closed_at: 1_764_100_500,
          replies: [
            { author: "user", text: "Nightly?", at: 1_764_100_100, by: "bob@example.com" },
            { author: "agent", text: "Yes, nightly", at: 1_764_100_200 },
          ],
          links: [{ url: "https://example.com/pr/1", label: "PR 1" }],
          topic: "cache",
        }),
      ],
    );
    // Q2 is a chat-only open item.
    expect(badge()).toBe("1");
    const panel = openPanel();
    fireEvent.click(within(panel).getByRole("button", { name: "Closed (1)" }));
    fireEvent.click(within(panel).getByRole("button", { name: "Item Q1 (closed)" }));
    const details = within(panel).getByTestId("open-item-details");
    expect(details.textContent).toContain("backfill");
    expect(
      within(details)
        .getAllByTestId("open-item-reply")
        .map((reply) => [reply.dataset.author, reply.textContent]),
    ).toEqual([
      ["user", expect.stringContaining("Nightly?")],
      ["agent", expect.stringContaining("Yes, nightly")],
    ]);
    expect(details.textContent).toContain("bob@example.com");
    expect(details.textContent).toContain("Closed by the agent");
    expect(details.textContent).toContain("Nightly batches");
    // Named by its label, then the page's host.
    expect(within(details).getByRole("link", { name: "PR 1 example.com" })).toBeTruthy();

    respondWith([storedItem("Q1", { topic: "cache" })]);
    fireEvent.click(within(details).getByRole("button", { name: "Reopen" }));
    expect(await patchBody()).toEqual({ updates: [{ label: "Q1", status: "open" }] });
    await waitFor(() => expect(badge()).toBe("2"));

    respondWith([storedItem("Q1", { topic: "release" })]);
    const topic = within(panel).getByRole("combobox", { name: "Topic of Q1" });
    fireEvent.change(topic, { target: { value: "release" } });
    fireEvent.click(within(panel).getByRole("button", { name: "Set topic" }));
    expect(await patchBody(1)).toEqual({ updates: [{ label: "Q1", topic: "release" }] });
  });

  it("shows each reply once and leaves out a resolution that repeats the last one", () => {
    renderPanel(
      [ITEMS, "Looking at the rest."],
      [
        storedItem("Q1", {
          status: "closed",
          closed_by: "user",
          resolution: "Copy them as they are.",
          closed_at: 1_764_100_500,
          replies: [{ author: "user", text: "Copy them as they are.", at: 1_764_100_400 }],
        }),
      ],
    );
    const panel = openPanel();
    fireEvent.click(within(panel).getByRole("button", { name: "Closed (1)" }));
    fireEvent.click(within(panel).getByRole("button", { name: "Item Q1 (closed)" }));
    const details = within(panel).getByTestId("open-item-details");
    expect(details.textContent?.split("Copy them as they are.").length).toBe(2);
    expect(within(details).getByTestId("open-item-resolution").textContent).toContain(
      "Closed by a person",
    );
  });

  it("imports the chat's own labels into the store", async () => {
    renderPanel([ITEMS, "- [R1] **Flaky.**", "~~[R1]~~ fixed."], [storedItem("Q2")]);
    const panel = openPanel();
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          items: [
            { item: storedItem("Q1", { title: "Backfill window." }) },
            { item: storedItem("R1", { status: "closed", title: "Flaky." }) },
          ],
        }),
      ),
    );
    fireEvent.click(within(panel).getByRole("button", { name: "Import 2 from chat" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/v1/sessions/conv_1/open-items/import");
    expect(
      JSON.parse(init.body as string).items.map((item: { label: string }) => item.label),
    ).toEqual(["Q1", "R1"]);
    await waitFor(() =>
      expect(within(panel).queryByRole("button", { name: /from chat$/ })).toBeNull(),
    );
    expect(within(panel).queryByText("chat only")).toBeNull();
  });

  it("replies to a stored item in its details, and takes a reply to the composer", () => {
    const unregister = registerItemCommentComposer("conv_1");
    let request: ReturnType<typeof useItemCommentRequest> = null;
    function RequestProbe() {
      request = useItemCommentRequest("conv_1");
      return null;
    }
    render(<RequestProbe />);
    renderPanel(["Nothing labelled."], [storedItem("Q7", { title: "Cache rows?" })]);
    const panel = openPanel();
    fireEvent.click(within(panel).getByRole("button", { name: "Item Q7" }));
    expect(within(panel).queryByRole("button", { name: "Comment" })).toBeNull();
    const box = within(panel).getByRole("textbox", { name: "Reply to Q7" });
    expect(document.activeElement).not.toBe(box);

    fireEvent.change(box, { target: { value: "Per user." } });
    expect(getItemCommentState("conv_1").drafts).toMatchObject([
      { label: "Q7", title: "Cache rows?", text: "Per user." },
    ]);
    fireEvent.click(within(panel).getByRole("button", { name: "Reply" }));
    expect(within(panel).getByTestId("item-comment-draft").textContent).toContain("Per user.");

    fireEvent.click(
      within(panel).getByRole("button", { name: "Write in the composer, to attach files" }),
    );
    expect(request).toMatchObject({ label: "Q7", title: "Cache rows?" });
    expect(screen.queryByTestId("session-items-panel")).toBeNull();
    unregister();
    resetItemCommentDraftsForTests();
    localStorage.clear();
  });

  it("offers Comment and close on a stored item that is not closed, and marks closing rows", () => {
    const unregister = registerItemCommentComposer("conv_1");
    saveItemCommentDraft("conv_1", {
      id: "d1",
      label: "Q8",
      title: "",
      text: "Done.",
      files: [],
      createdAt: 1,
      closes: true,
    });
    renderPanel(
      ["Nothing labelled."],
      [
        storedItem("Q7", { title: "Cache rows?" }),
        storedItem("Q8"),
        storedItem("Q9", { status: "closed", resolution: "Done" }),
      ],
    );
    const panel = openPanel();
    const row = (label: string) =>
      within(panel)
        .getAllByTestId("open-item-row")
        .find((element) => element.dataset.label === label)!;
    expect(within(row("Q8")).getByText("closes when sent")).toBeTruthy();
    expect(within(row("Q7")).queryByText("closes when sent")).toBeNull();

    // Offered once there is a reply to send, and a new reply follows the choice.
    fireEvent.click(within(panel).getByRole("button", { name: "Item Q7" }));
    expect(within(panel).queryByRole("button", { name: "Comment and close" })).toBeNull();
    const box = within(panel).getByRole("textbox", { name: "Reply to Q7" });
    fireEvent.change(box, { target: { value: "Per user." } });
    const toggle = within(panel).getByRole("button", { name: "Comment and close" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(within(row("Q7")).getByText("closes when sent")).toBeTruthy();
    fireEvent.click(within(panel).getByRole("button", { name: "Reply" }));
    fireEvent.change(box, { target: { value: "And capped." } });
    const q7 = getItemCommentState("conv_1").drafts.filter((draft) => draft.label === "Q7");
    expect(q7.map((draft) => draft.closes)).toEqual([true, true]);

    unregister();
    resetItemCommentDraftsForTests();
    localStorage.clear();
  });

  it("gives the sidebar row the header's count, and never opens the panel by itself", async () => {
    const replies = [{ author: "agent" as const, text: "Yes, nightly", at: 1_764_100_200 }];
    const queryClient = renderPanel(
      [ITEMS],
      [storedItem("Q1", { replies }), storedItem("Q2")],
      {},
      { Q1: 1_764_100_100, Q2: 1_764_100_100 },
      // A link from before rows stopped opening the panel: the chat shows, not the panel.
      "/c/conv_1?open-items=new",
    );
    await waitFor(() =>
      expect(queryClient.getQueryData(OPEN_ITEMS_UNREAD_KEY)).toEqual({ conv_1: 1 }),
    );
    expect(screen.queryByTestId("session-items-panel")).toBeNull();
  });

  it("turns the count blue for new replies and marks a thread read when it is expanded", async () => {
    const replies = [
      { author: "user" as const, text: "Nightly?", at: 1_764_100_100 },
      { author: "agent" as const, text: "Yes, nightly", at: 1_764_100_200 },
    ];
    renderPanel(
      [ITEMS],
      [
        storedItem("Q1", { replies }),
        storedItem("Q2", { status: "answered", replies: replies.slice(0, 1) }),
      ],
      {},
      { Q1: 1_764_100_100, Q2: 1_764_100_100 },
    );
    // The open count stays, in blue while a reply is new: one badge, no second dot.
    expect(badge()).toBe("1");
    expect(badgeUnread()).toBe(true);
    expect(screen.getByTestId("session-items-trigger").getAttribute("aria-label")).toBe(
      "Open items and links (1 open, 1 new reply)",
    );
    const panel = openPanel();
    const row = (label: string) =>
      within(panel)
        .getAllByTestId("open-item-row")
        .find((each) => each.dataset.label === label)!;
    // Q1 heads the panel under New replies, with its dot.
    expect(within(panel).getByRole("button", { name: "New replies (1)" })).toBeTruthy();
    expect(rowLabels(panel)[0]).toBe("Q1");
    expect(within(row("Q1")).getByTestId("open-item-unread")).toBeTruthy();
    expect(within(row("Q2")).queryByTestId("open-item-unread")).toBeNull();

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ seen: { Q1: 1_764_100_200, Q2: 1_764_100_100 } })),
    );
    fireEvent.click(within(panel).getByRole("button", { name: "Item Q1, new reply" }));
    // The new reply stays highlighted under a New rule while the row is open; the dot goes
    // at once.
    const newReplies = within(panel)
      .getAllByTestId("open-item-reply")
      .filter((reply) => reply.dataset.new === "true");
    expect(newReplies.map((reply) => reply.textContent)).toEqual([
      expect.stringContaining("Yes, nightly"),
    ]);
    expect(within(panel).getByTestId("open-item-new-divider")).toBeTruthy();
    await waitFor(() => expect(badgeUnread()).toBe(false));
    expect(badge()).toBe("1");
    expect(within(panel).getByRole("button", { name: "New replies (1)" })).toBeTruthy();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect([url, init.method, JSON.parse(init.body as string)]).toEqual([
      "/v1/sessions/conv_1/open-items/reads",
      "POST",
      { seen: [{ label: "Q1", at: 1_764_100_200 }] },
    ]);
    // Folded, it leaves New replies for its own group.
    fireEvent.click(within(panel).getByRole("button", { name: "Item Q1, new reply" }));
    expect(within(panel).queryByRole("button", { name: "New replies (1)" })).toBeNull();
    expect(within(row("Q1")).queryByTestId("open-item-unread")).toBeNull();
  });

  it("marks every thread with new replies read at once", async () => {
    const agentReply = { author: "agent" as const, text: "Done", at: 1_764_100_300 };
    renderPanel(
      [ITEMS],
      [storedItem("Q1", { replies: [agentReply] }), storedItem("Q2", { replies: [agentReply] })],
      {},
      { Q1: 1_764_100_000, Q2: 1_764_100_000 },
    );
    expect(screen.getByTestId("session-items-trigger").getAttribute("aria-label")).toBe(
      "Open items and links (2 open, 2 new replies)",
    );
    const panel = openPanel();
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ seen: { Q1: 1_764_100_300, Q2: 1_764_100_300 } })),
    );
    fireEvent.click(within(panel).getByRole("button", { name: "Mark all read" }));
    await waitFor(() => expect(badgeUnread()).toBe(false));
    expect(within(panel).queryAllByTestId("open-item-unread")).toEqual([]);
    expect(
      JSON.parse((fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string),
    ).toEqual({
      seen: [
        { label: "Q1", at: 1_764_100_300 },
        { label: "Q2", at: 1_764_100_300 },
      ],
    });
  });

  it("offers no changes to a viewer without edit access", () => {
    access.canEdit = false;
    renderPanel([ITEMS, "More on [Q2]."], [storedItem("Q1"), storedItem("Q2")]);
    const panel = openPanel();
    expect(within(panel).queryByRole("button", { name: /^Close item/ })).toBeNull();
    fireEvent.click(within(panel).getByRole("button", { name: "Item Q2" }));
    expect(within(panel).queryByRole("button", { name: "Close" })).toBeNull();
    expect(within(panel).queryByRole("button", { name: "Set topic" })).toBeNull();
    expect(within(panel).queryByRole("button", { name: /from chat$/ })).toBeNull();
  });

  it("keeps the chat's tracker, unchanged, where the server stores no items", () => {
    renderPanel([ITEMS, "More on [Q2]."], null);
    const panel = openPanel();
    expect(panel.tagName).toBe("DETAILS");
    expect(within(panel).getByRole("button", { name: "Dismiss item Q1" })).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("search, filters and grouping", () => {
  const MANY = [
    storedItem("Q1", { title: "Backfill window", topic: "cache" }),
    storedItem("Q2", { title: "Soft-deleted rows", detail: "Copy or drop?", topic: "cache" }),
    storedItem("Q3", { title: "Retention", status: "answered" }),
    storedItem("R1", { title: "Flaky CI", status: "closed", topic: "release" }),
    storedItem("T1", { title: "Rename the flag", topic: "release" }),
  ];
  const search = () => screen.getByRole("searchbox", { name: "Search open items" });
  const chip = (name: string) => screen.getByRole("button", { name });

  it("hides search and chips while the list is short", () => {
    renderPanel(["Nothing labelled."], MANY.slice(0, 3));
    openPanel();
    expect(screen.queryByTestId("open-items-filters")).toBeNull();
  });

  it("searches title, detail and topic, and filters with chips that count", () => {
    renderPanel(["Nothing labelled."], MANY);
    const panel = openPanel();
    expect(rowLabels(panel)).toEqual(["Q1", "Q2", "T1", "Q3"]);
    fireEvent.change(search(), { target: { value: "drop" } });
    expect(rowLabels(panel)).toEqual(["Q2"]);
    fireEvent.change(search(), { target: { value: "release" } });
    // A search opens the folded Closed group too.
    expect(rowLabels(panel)).toEqual(["T1", "R1"]);

    fireEvent.click(chip("Clear filters"));
    expect(chip("Closed 1").getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(chip("Closed 1"));
    expect(rowLabels(panel)).toEqual(["R1"]);
    fireEvent.click(chip("Closed 1"));
    fireEvent.click(chip("#cache 2"));
    expect(rowLabels(panel)).toEqual(["Q1", "Q2"]);
    expect(chip("Answered 0")).toBeTruthy();
    fireEvent.click(chip("#cache 2"));
    fireEvent.click(chip("Risks 1"));
    expect(rowLabels(panel)).toEqual(["R1"]);
    fireEvent.change(search(), { target: { value: "no such words" } });
    expect(panel.textContent).toContain("No items match.");
    fireEvent.click(within(panel).getByText("Clear filters"));
    expect(rowLabels(panel)).toEqual(["Q1", "Q2", "T1", "Q3"]);
  });

  it("groups by topic or kind, remembered in this browser", () => {
    renderPanel(["Nothing labelled."], MANY);
    let panel = openPanel();
    fireEvent.change(screen.getByRole("combobox", { name: "Group items by" }), {
      target: { value: "topic" },
    });
    expect(
      within(panel)
        .getAllByRole("button", { expanded: true })
        .map((heading) => heading.textContent),
    ).toEqual(["cache (2)", "release (2)", "No topic (1)"]);
    expect(rowLabels(panel)).toEqual(["Q1", "Q2", "T1", "R1", "Q3"]);
    cleanup();

    renderPanel(["Nothing labelled."], MANY);
    panel = openPanel();
    expect(
      (screen.getByRole("combobox", { name: "Group items by" }) as HTMLSelectElement).value,
    ).toBe("topic");
    // A group folds from its heading.
    fireEvent.click(within(panel).getByRole("button", { name: "cache (2)" }));
    expect(rowLabels(panel)).toEqual(["T1", "R1", "Q3"]);
  });

  it("does not focus the search when the panel opens, on a phone or on desktop", () => {
    for (const mobile of [true, false]) {
      viewport.mobile = mobile;
      renderPanel(["Nothing labelled."], MANY);
      openPanel();
      expect(document.activeElement).not.toBe(search());
      expect(document.activeElement).toBe(screen.getByTestId("session-items-panel"));
      cleanup();
    }
  });

  it("keeps the search and folds when the phone sheet closes and reopens", () => {
    viewport.mobile = true;
    renderPanel(["Nothing labelled."], MANY);
    const panel = openPanel();
    const filterBar = within(panel).getByTestId("open-items-filters");
    // Search first, then one row of chips that scrolls sideways.
    expect(filterBar.firstElementChild?.contains(search())).toBe(true);
    expect(within(filterBar).getByRole("group").className).toContain("overflow-x-auto");
    fireEvent.change(search(), { target: { value: "cache" } });
    fireEvent.click(screen.getByTestId("session-items-trigger"));
    expect(screen.queryByTestId("session-items-panel")).toBeNull();

    const reopened = openPanel();
    expect((search() as HTMLInputElement).value).toBe("cache");
    expect(rowLabels(reopened)).toEqual(["Q1", "Q2"]);
  });
});
