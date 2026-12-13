import { afterEach, describe, expect, it } from "vitest";
import type { LandingDraft } from "./NewChatDialog";
import { landingDrafts, landingDraftsHoldInput, liveLandingDrafts } from "./landingDrafts";

const draft = (message: string, files: File[] = []) => ({ message, files }) as LandingDraft;

afterEach(() => {
  landingDrafts.clear();
  liveLandingDrafts.clear();
});

describe("landingDraftsHoldInput", () => {
  it("counts parked and on-screen drafts with text or files", () => {
    expect(landingDraftsHoldInput()).toBe(false);
    landingDrafts.set(null, { draft: draft("  "), revision: 1 });
    expect(landingDraftsHoldInput()).toBe(false);

    landingDrafts.set("source", { draft: draft("", [new File(["x"], "x.txt")]), revision: 1 });
    expect(landingDraftsHoldInput()).toBe(true);

    landingDrafts.clear();
    liveLandingDrafts.add(() => draft("typed"));
    expect(landingDraftsHoldInput()).toBe(true);
  });
});
