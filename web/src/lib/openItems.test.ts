import { afterEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/identity", () => ({ authenticatedFetch: fetchMock }));

import {
  buildItemLabelIndex,
  itemLabelsIn,
  struckItemLabelsIn,
  type ItemLabelSource,
} from "@/lib/itemLabels";
import {
  DISMISSED_RESOLUTION,
  chatItemsToImport,
  compareItemLabels,
  countOpenRows,
  fetchStoredOpenItems,
  importChatItems,
  mergeStoredOpenItems,
  openItemRows,
  storedItemOf,
  withStoredLinks,
  withWrittenItems,
  type StoredOpenItem,
} from "./openItems";
import { collectSessionLinks } from "@/lib/sessionLinks";
import { storedItem } from "@/test/openItemsFixtures";

afterEach(() => {
  fetchMock.mockReset();
});

function index(texts: string[]) {
  return buildItemLabelIndex(
    texts.map((text, position) => {
      const source: ItemLabelSource = { messageId: `m${position}`, role: "assistant", text };
      return { source, labels: itemLabelsIn(text), struck: struckItemLabelsIn(text) };
    }),
  );
}

const ITEMS = "- [Q1] **Backfill window.** Batch it?\n- [Q2] **Soft-deleted rows.** Copy or drop?";

// A fork made at FORKED_AT: its copied history keeps the source's older times.
const COPIED_AT = 1_764_100_000;
const FORKED_AT = 1_764_200_000;

/** A transcript of `[epoch seconds, text]` messages, and the index of those written since a time. */
function timedTranscript(messages: [number, string][]) {
  const scans = messages.map(([createdAtS, text], position) => {
    const source: ItemLabelSource = {
      messageId: `m${position}`,
      role: "assistant",
      text,
      createdAtS,
    };
    return { source, labels: itemLabelsIn(text), struck: struckItemLabelsIn(text) };
  });
  return {
    index: buildItemLabelIndex(scans),
    since: (sinceS: number) =>
      buildItemLabelIndex(scans.filter(({ source }) => (source.createdAtS ?? sinceS) >= sinceS)),
  };
}

/** A fork whose copied history used Q1, Q2 and T1, and whose own chat reuses Q2 and adds Q3. */
const FORKED = timedTranscript([
  [COPIED_AT + 10, "- [Q1] **Cache rows?** Old.\n- [Q2] **Shard it?** Old.\n- [T1] **Bench it.**"],
  [COPIED_AT + 20, "~~[T1]~~ benched."],
  [FORKED_AT + 10, "- [Q2] **New question.** Raised in the fork.\n- [Q3] **Another.**"],
  [FORKED_AT + 20, "Still on [Q2]."],
]);

describe("mergeStoredOpenItems", () => {
  it("returns the chat's index itself while the store holds nothing", () => {
    const chat = index([ITEMS]);
    expect(mergeStoredOpenItems(chat, null)).toBe(chat);
    expect(mergeStoredOpenItems(chat, [])).toBe(chat);
  });

  it("takes a stored label's state from the store, whatever the chat wrote", () => {
    const chat = index([ITEMS, "~~[Q1]~~ batching it."]);
    const merged = mergeStoredOpenItems(chat, [
      storedItem("Q1"),
      storedItem("Q2", { status: "closed", resolution: "Dropped them", closed_at: 1_764_100_500 }),
    ]);
    const q1 = merged.items.get("Q1")!;
    const q2 = merged.items.get("Q2")!;
    // The chat struck Q1 but the store keeps it open: open, and nothing offers the chat's close.
    expect(q1.closedBy).toBeNull();
    expect(storedItemOf(q1)?.status).toBe("open");
    expect(Object.keys(q1)).not.toContain("closedInChat");
    // Closed only in the store: closed at its latest mention, with the bare resolution.
    expect(q2.closedBy).toMatchObject({
      messageId: "m0",
      text: "Dropped them",
      createdAtS: 1_764_100_500,
    });
    // The parsed entry's own fields are kept.
    expect(q2.source).toBe(chat.items.get("Q2")!.source);
  });

  it("anchors a stored item at its first mention once it existed, not an older use of its label", () => {
    const merged = mergeStoredOpenItems(
      FORKED.index,
      [
        // Copied from the source with its original time.
        storedItem("Q1", { created_at: COPIED_AT }),
        // Raised in the fork under a label the copied history used for something else.
        storedItem("Q2", { created_at: FORKED_AT + 5 }),
        // Raised later than any loaded message that mentions it.
        storedItem("T1", { created_at: FORKED_AT + 100 }),
      ],
      FORKED.since,
    );
    expect(merged.items.get("Q1")?.source.messageId).toBe("m0");
    const q2 = merged.items.get("Q2")!;
    expect([q2.source.messageId, q2.lastMention.messageId, q2.messageCount]).toEqual([
      "m2",
      "m3",
      2,
    ]);
    expect(storedItemOf(q2)?.created_at).toBe(FORKED_AT + 5);
    // No mention since it was raised: it has no anchor, and the old chips no title.
    expect(merged.items.has("T1")).toBe(false);
    // Without the later messages, every stored label keeps its first definition.
    expect(
      mergeStoredOpenItems(FORKED.index, [storedItem("Q2", { created_at: FORKED_AT })]).items.get(
        "Q2",
      )?.source.messageId,
    ).toBe("m0");
  });

  it("keeps a mention stamped slightly before the raise, and an imported item's chat origin", () => {
    const merged = mergeStoredOpenItems(
      FORKED.index,
      [
        // The browser's clock ran behind the server's.
        storedItem("Q3", { created_at: FORKED_AT + 25 }),
        // Imported from the copied chat, so it carries that item's text.
        storedItem("Q1", {
          created_at: FORKED_AT + 50,
          title: "Cache rows?",
          detail: "[Q1] **Cache rows?** Old.",
        }),
      ],
      FORKED.since,
    );
    expect(merged.items.get("Q3")?.source.messageId).toBe("m2");
    expect(merged.items.get("Q1")?.source.messageId).toBe("m0");
    // Retitled since its import, it still keeps the detail the chat gave it.
    const retitled = storedItem("Q1", {
      created_at: FORKED_AT + 50,
      title: "Cache the rows per shard?",
      detail: "[Q1] **Cache rows?** Old.",
    });
    expect(
      mergeStoredOpenItems(FORKED.index, [retitled], FORKED.since).items.get("Q1")?.source
        .messageId,
    ).toBe("m0");
  });

  it("turns chips on for a stored label the chat mentions only once", () => {
    const chat = index(["[Q1] **Only once.**"]);
    expect(chat.enabled).toBe(false);
    expect(mergeStoredOpenItems(chat, [storedItem("Q1")]).enabled).toBe(true);
    expect(mergeStoredOpenItems(chat, [storedItem("Q9")]).enabled).toBe(false);
  });
});

describe("openItemRows", () => {
  it("lists stored items, then chat-only labels, in label order, without pinned links", () => {
    const chat = index([ITEMS, "- [R1] **Flaky.**\n- [A4] **Other letter.**", "[L1] pinned"]);
    const merged = mergeStoredOpenItems(chat, [
      storedItem("Q2", { status: "answered", topic: "cache" }),
      storedItem("T3"),
      storedItem("L1", { url: "https://example.com" }),
    ]);
    expect(openItemRows(chat, [], new Set()).map((row) => row.label)).toEqual([
      "Q1",
      "Q2",
      "R1",
      "A4",
    ]);

    const stored = [
      storedItem("Q2", { status: "answered", topic: "cache" }),
      storedItem("T3"),
      storedItem("L1", { url: "https://example.com" }),
    ];
    const all = openItemRows(merged, stored, new Set(["Q1"]));
    expect(all.map((row) => [row.label, row.status, row.stored !== null, row.dismissed])).toEqual([
      ["Q1", "open", false, true],
      ["Q2", "answered", true, false],
      ["R1", "open", false, false],
      ["T3", "open", true, false],
      ["A4", "open", false, false],
    ]);
    expect(all.find((row) => row.label === "Q1")?.title).toBe("Backfill window.");
    expect(all.find((row) => row.label === "A4")?.kind).toBeNull();
    // Answered items wait on the agent, and dismissed ones are out of the count.
    expect(countOpenRows(all)).toBe(3);
  });

  it("leaves out chat-only labels only a fork's copied history mentions, once it stores items", () => {
    const stored = [storedItem("Q3", { created_at: FORKED_AT + 5 })];
    const merged = mergeStoredOpenItems(FORKED.index, stored, FORKED.since);
    const labels = (rows: { label: string }[]) => rows.map((row) => row.label);
    // T1 was closed and Q1 left open in the copied chat; only Q2 is mentioned since the fork.
    expect(labels(openItemRows(merged, stored, new Set(), FORKED_AT))).toEqual(["Q2", "Q3"]);
    expect(countOpenRows(openItemRows(merged, stored, new Set(), FORKED_AT))).toBe(2);
    // Without stored items, or without the session's start, the chat lists them all.
    expect(labels(openItemRows(FORKED.index, [], new Set(), FORKED_AT))).toEqual([
      "Q1",
      "Q2",
      "Q3",
      "T1",
    ]);
    expect(labels(openItemRows(merged, stored, new Set(), null))).toEqual(["Q1", "Q2", "Q3", "T1"]);
  });

  it("lists every stored item even when no loaded message mentions it", () => {
    const rows = openItemRows(null, [storedItem("Q4"), storedItem("F1")], new Set());
    expect(rows.map((row) => [row.label, row.entry])).toEqual([
      ["Q4", null],
      ["F1", null],
    ]);
  });
});

describe("compareItemLabels", () => {
  it("orders by kind, then number, with other letters last", () => {
    const labels = ["A4", "T2", "Q10", "R1", "Q2", "AB1"];
    expect(labels.sort(compareItemLabels)).toEqual(["Q2", "Q10", "R1", "T2", "A4", "AB1"]);
  });
});

describe("withWrittenItems", () => {
  it("puts written items in place and keeps label order", () => {
    const cached = [storedItem("Q1"), storedItem("R1")];
    const written = withWrittenItems(cached, [
      { label: "R1", item: storedItem("R1", { status: "closed" }) },
      { label: "Q2", item: storedItem("Q2") },
      { label: "T9", error: { code: "not_found", message: "no item T9" } },
    ]);
    expect(written?.map((item) => [item.label, item.status])).toEqual([
      ["Q1", "open"],
      ["Q2", "open"],
      ["R1", "closed"],
    ]);
    expect(withWrittenItems(undefined, [])).toBeUndefined();
  });
});

describe("fetchStoredOpenItems", () => {
  it("reads every page of every status", async () => {
    const page = (data: StoredOpenItem[], nextAfter: string | null) =>
      new Response(JSON.stringify({ data, has_more: nextAfter !== null, next_after: nextAfter }));
    fetchMock
      .mockResolvedValueOnce(page([storedItem("Q1")], "Q1"))
      .mockResolvedValueOnce(page([storedItem("R1")], null));
    const items = await fetchStoredOpenItems("conv 1");
    expect(items.map((item) => item.label)).toEqual(["Q1", "R1"]);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "/v1/sessions/conv%201/open-items?status=all&limit=200",
      "/v1/sessions/conv%201/open-items?status=all&limit=200&after=Q1",
    ]);
  });

  it("fails with the server's reason", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: "Open items are not available" } }), {
        status: 404,
      }),
    );
    await expect(fetchStoredOpenItems("conv_1")).rejects.toThrow("Open items are not available");
  });
});

describe("chatItemsToImport", () => {
  it("takes the chat's labels the store lacks, closed as the chat left them", () => {
    const chat = index([
      ITEMS,
      "- [R1] **Flaky test.**\n- [A4] **Other letter.**\n- [Q9] **Third.**",
      "[L1] **Checklist** https://example.com/checklist\n\n[L2] **No link here.**",
      "~~[R1]~~ Fixed the test. Done.",
    ]);
    const imports = chatItemsToImport(chat, [storedItem("Q2")], new Set(["Q9"]));
    expect(imports).toEqual([
      {
        kind: "question",
        label: "Q1",
        title: "Backfill window.",
        detail: "[Q1] **Backfill window.** Batch it?",
      },
      {
        kind: "risk",
        label: "R1",
        title: "Flaky test.",
        detail: "[R1] **Flaky test.**",
        resolution: "[R1] Fixed the test.",
      },
      {
        kind: "question",
        label: "Q9",
        title: "Third.",
        detail: "[Q9] **Third.**",
        resolution: DISMISSED_RESOLUTION,
      },
      {
        kind: "link",
        label: "L1",
        title: "Checklist",
        detail: expect.stringContaining("https://example.com/checklist"),
        url: "https://example.com/checklist",
      },
    ]);
    expect(chatItemsToImport(index(["[Q1] once"]), [], new Set())).toEqual([]);
  });

  it("leaves out labels only a fork's copied history mentions, once it stores items", () => {
    const stored = [storedItem("Q3", { created_at: FORKED_AT + 5 })];
    const imports = chatItemsToImport(FORKED.index, stored, new Set(), FORKED_AT);
    expect(imports.map((item) => item.label)).toEqual(["Q2"]);
    // Q2 is mentioned since the fork, so it imports, as its first definition wrote it.
    expect(imports[0].title).toBe("Shard it?");
    // A fork that stores nothing lists and imports every chat label, as any session does.
    expect(
      chatItemsToImport(FORKED.index, [], new Set(), FORKED_AT).map((item) => item.label),
    ).toEqual(["Q1", "Q2", "T1", "Q3"]);
  });
});

describe("importChatItems", () => {
  it("posts ten items per request and reports each label", async () => {
    const items = Array.from({ length: 12 }, (_, position) => ({
      kind: "question" as const,
      label: `Q${position + 1}`,
      title: `Item ${position + 1}`,
      detail: "",
    }));
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            items: items
              .slice(0, 10)
              .map((item, position) =>
                position === 0
                  ? { error: { code: "label_taken", message: "Q1 is already an item" } }
                  : { item: storedItem(item.label) },
              ),
          }),
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            items: items.slice(10).map((item) => ({ item: storedItem(item.label) })),
          }),
        ),
      );
    const results = await importChatItems("conv_1", items);
    expect(results).toHaveLength(12);
    expect(results[0]).toEqual({
      label: "Q1",
      error: { code: "label_taken", message: "Q1 is already an item" },
    });
    const bodies = fetchMock.mock.calls.map(([url, init]) => {
      expect(url).toBe("/v1/sessions/conv_1/open-items/import");
      return JSON.parse((init as RequestInit).body as string);
    });
    expect(bodies.map((body) => body.items.length)).toEqual([10, 2]);
    expect(bodies[0].idempotency_key).toMatch(/^import:.+:0$/);
    expect(bodies[1].idempotency_key).toMatch(/^import:.+:10$/);
  });
});

describe("withStoredLinks", () => {
  function chatLinks(texts: string[]) {
    const sources = texts.map((text, position): ItemLabelSource => ({
      messageId: `m${position}`,
      role: "assistant",
      text,
    }));
    return collectSessionLinks(sources, index(texts));
  }

  it("pins stored links under the agent's title, else a short form of the URL", () => {
    const links = withStoredLinks(
      chatLinks([
        "[L1] **Old name** https://example.com/board",
        "Made https://claude.ai/artifact/aaa",
      ]),
      [
        storedItem("L1", { title: "Release board", url: "https://example.com/board" }),
        storedItem("L2", {
          title: "https://docs.example.com/d/1AbCdEfGhIjKlMnOpQrStUv/edit",
          url: "https://docs.example.com/d/1AbCdEfGhIjKlMnOpQrStUv/edit",
        }),
      ],
    );
    expect(links.map((link) => [link.title, link.kind, link.item?.label ?? null])).toEqual([
      ["Release board", "pinned", "L1"],
      ["docs.example.com/d/1AbCdEfGhIjK…/…", "pinned", null],
      ["Artifact aaa", "artifact", null],
    ]);
  });

  it("takes a stored link closed in the store off the list, with its page", () => {
    const links = withStoredLinks(
      chatLinks([
        "[L1] **Catalog** https://claude.ai/artifact/aaa",
        "See https://claude.ai/artifact/aaa",
      ]),
      [storedItem("L1", { status: "closed", url: "https://claude.ai/artifact/aaa" })],
    );
    expect(links).toEqual([]);
  });

  it("leaves the chat's list alone without stored links", () => {
    const links = chatLinks(["[L1] **Catalog** https://example.com/c"]);
    expect(withStoredLinks(links, [storedItem("Q1")])).toBe(links);
    expect(withStoredLinks(links, null)).toBe(links);
  });
});
