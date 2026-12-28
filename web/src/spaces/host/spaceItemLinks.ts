// Links to one item in a space (`/space/<id>?item=<record ID>`). The page a link opens and the
// frame that shows the space are different parts of the app, so the item waits here until a frame
// of its space is on screen to take it.
/** The query parameter naming the item, on a space's own page. */
export const SPACE_ITEM_PARAM = "item";

const ITEM_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** The record ID `value` names, which is always lowercase, or null when it can't be one. */
export function parseSpaceItem(value: string | null | undefined): string | null {
  const item = value?.toLowerCase() ?? "";
  return ITEM_PATTERN.test(item) ? item : null;
}

/** A link not taken by then was given up: its space, shown much later, must not jump to it. */
const WAIT_MS = 60_000;

let waiting: { spaceId: string; item: string; until: number } | null = null;
/** The spaces of the frames on screen, one entry per frame. */
const framesOnScreen: string[] = [];
const listeners = new Set<() => void>();

/** Asks the space's page to open `item`; null forgets an item no frame has taken yet. */
export function requestSpaceItem(spaceId: string, item: string | null): void {
  waiting = item === null ? null : { spaceId, item, until: Date.now() + WAIT_MS };
  if (waiting === null) return;
  // Later, so a frame leaving the screen in this same update doesn't take it.
  setTimeout(() => {
    for (const listener of listeners) listener();
  }, 0);
}

/** The item waiting for a frame of `spaceId`, given out once. */
export function takeSpaceItem(spaceId: string): string | null {
  if (waiting?.spaceId !== spaceId) return null;
  const { item, until } = waiting;
  waiting = null;
  return Date.now() < until ? item : null;
}

/** Notes that a frame of `spaceId` is on screen; returns the function that ends it. */
export function noteSpaceFrameOnScreen(spaceId: string): () => void {
  framesOnScreen.push(spaceId);
  return () => {
    framesOnScreen.splice(framesOnScreen.indexOf(spaceId), 1);
  };
}

/** Calls `listener` when an item starts waiting. */
export function onSpaceItemRequest(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Opens the item `path` names in its space without leaving the page, when that space is on screen.
 * False when it isn't, or `path` names no item: the caller then opens the path.
 */
export function openItemInShownSpace(path: string): boolean {
  const url = new URL(path, "http://app.invalid");
  const segment = /^\/space\/([^/]+)\/?$/.exec(url.pathname)?.[1];
  const item = parseSpaceItem(url.searchParams.get(SPACE_ITEM_PARAM));
  if (segment === undefined || item === null) return false;
  const spaceId = decodeURIComponent(segment);
  if (!framesOnScreen.includes(spaceId)) return false;
  requestSpaceItem(spaceId, item);
  return true;
}
