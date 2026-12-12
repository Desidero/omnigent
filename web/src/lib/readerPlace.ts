/**
 * Whether each conversation's reader is away from the end of the transcript,
 * reading older history, as the transcript last saved it (also while the
 * conversation is in the background). Reconnect recovery reads it to keep that
 * history. Kept for the conversations most recently saved, as many as the
 * transcript keeps saved views for, so a place is forgotten with its view.
 */
const MAX_REMEMBERED = 24;
const awayFromEnd = new Map<string, boolean>();

export function noteReaderAwayFromEnd(conversationId: string, away: boolean): void {
  awayFromEnd.delete(conversationId);
  awayFromEnd.set(conversationId, away);
  while (awayFromEnd.size > MAX_REMEMBERED) {
    const oldest = awayFromEnd.keys().next().value;
    if (oldest === undefined) break;
    awayFromEnd.delete(oldest);
  }
}

export function isReaderAwayFromEnd(conversationId: string): boolean {
  return awayFromEnd.get(conversationId) === true;
}
