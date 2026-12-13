import type { LandingDraft, LandingDraftState } from "./NewChatDialog";

/**
 * New session's parked drafts, one slot per source session (`null` for New session without
 * one). They survive navigation within this page load; a refresh starts clean.
 */
export const landingDrafts = new Map<string | null, LandingDraftState>();

/** Readers of the New session drafts on screen, which are parked only when they unmount. */
export const liveLandingDrafts = new Set<() => LandingDraft>();

/** Whether a New session draft, parked or on screen, holds text or files a reload would drop. */
export function landingDraftsHoldInput(): boolean {
  const drafts = [
    ...[...landingDrafts.values()].map((state) => state.draft),
    ...[...liveLandingDrafts].map((read) => read()),
  ];
  return drafts.some((draft) => !!draft && (draft.message.trim() !== "" || draft.files.length > 0));
}

/**
 * Whether New session's draft (the one without a source session) holds text a link from the
 * `spaceId` space put there, edited or not. A later request from that space can add to it
 * instead of replacing what the viewer wrote.
 */
export function newSessionHoldsSpaceDraft(spaceId: string): boolean {
  const draft = landingDrafts.get(null)?.draft;
  return draft?.spaceId === spaceId && draft.message.trim() !== "";
}
