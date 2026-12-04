import { describe, expect, it } from "vitest";
import { storedItem } from "@/test/openItemsFixtures";
import {
  mergeReads,
  threadsToMark,
  unreadAgentReplies,
  unreadOpenItems,
  withSeen,
} from "./openItemReads";

const RAISED = 1_764_100_000;
const user = (at: number) => ({ author: "user" as const, text: "Which region?", at });
const agent = (at: number) => ({ author: "agent" as const, text: "eu-west-1", at });

describe("unread agent replies", () => {
  it("are the agent's replies after the thread was last seen, never the person's own", () => {
    const item = storedItem("Q1", {
      replies: [user(RAISED + 10), agent(RAISED + 20), user(RAISED + 30), agent(RAISED + 40)],
    });
    expect(unreadAgentReplies(item, RAISED + 10).map((reply) => reply.at)).toEqual([
      RAISED + 20,
      RAISED + 40,
    ]);
    expect(unreadAgentReplies(item, RAISED + 30)).toHaveLength(1);
    expect(unreadAgentReplies(item, RAISED + 40)).toEqual([]);
  });

  it("are none on a thread the person never opened nor replied to", () => {
    const item = storedItem("Q1", { replies: [agent(RAISED + 20)] });
    expect(unreadAgentReplies(item, undefined)).toEqual([]);
  });

  it("are counted per item, leaving out items with none", () => {
    const items = [
      storedItem("Q1", { replies: [user(RAISED + 1), agent(RAISED + 2), agent(RAISED + 3)] }),
      storedItem("Q2", { replies: [agent(RAISED + 2)] }),
      storedItem("R1", { status: "closed", replies: [agent(RAISED + 5)] }),
    ];
    const unread = unreadOpenItems(items, { Q1: RAISED + 1, Q2: RAISED + 2, R1: RAISED });
    // A closed item's last word still counts: the agent may have closed it with an answer.
    expect([...unread]).toEqual([
      ["Q1", 2],
      ["R1", 1],
    ]);
  });
});

describe("marking threads seen", () => {
  it("marks each thread up to its latest reply, or when it was raised, and skips seen ones", () => {
    const items = [
      storedItem("Q1", { replies: [user(RAISED + 1), agent(RAISED + 9)] }),
      storedItem("Q2"),
      storedItem("Q3", { replies: [agent(RAISED + 4)] }),
    ];
    expect(threadsToMark(items, { Q3: RAISED + 4 })).toEqual([
      { label: "Q1", at: RAISED + 9 },
      { label: "Q2", at: RAISED },
    ]);
  });

  it("only moves a thread's time forward when records merge", () => {
    const reads = { Q1: 50, Q2: 10 };
    expect(
      withSeen(reads, [
        { label: "Q1", at: 40 },
        { label: "Q3", at: 5 },
      ]),
    ).toEqual({
      Q1: 50,
      Q2: 10,
      Q3: 5,
    });
    expect(mergeReads(undefined, reads)).toEqual(reads);
    expect(mergeReads(reads, { Q2: 20 })).toEqual({ Q1: 50, Q2: 20 });
  });
});
