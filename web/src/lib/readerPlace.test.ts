import { describe, expect, it } from "vitest";
import { isReaderAwayFromEnd, noteReaderAwayFromEnd } from "./readerPlace";

describe("reader place", () => {
  it("remembers as many conversations as the transcript keeps views for", () => {
    for (let index = 0; index < 25; index++) noteReaderAwayFromEnd(`conv_${index}`, true);
    expect(isReaderAwayFromEnd("conv_0")).toBe(false);
    expect(isReaderAwayFromEnd("conv_1")).toBe(true);
    expect(isReaderAwayFromEnd("conv_24")).toBe(true);
    // Noting a conversation again makes it the most recent.
    noteReaderAwayFromEnd("conv_1", true);
    noteReaderAwayFromEnd("conv_25", true);
    expect(isReaderAwayFromEnd("conv_1")).toBe(true);
    expect(isReaderAwayFromEnd("conv_2")).toBe(false);
    // Conversations saved at the end count too: they push older places out as views do.
    for (let index = 100; index < 124; index++) noteReaderAwayFromEnd(`conv_${index}`, false);
    expect(isReaderAwayFromEnd("conv_1")).toBe(false);
    for (let index = 0; index < 26; index++) noteReaderAwayFromEnd(`conv_${index}`, false);
  });
});
