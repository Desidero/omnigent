// The server's `open_items` feature switch (`OMNIGENT_FEATURES=-open_items`).
// Off, the web shows no item-label UI: labels stay the text the agent wrote.

import { useServerInfo } from "@/lib/CapabilitiesContext";
import type { ItemLabelIndex } from "@/lib/itemLabels";

/** A transcript's label index with the feature off: no items, so every label stays text. */
export const NO_ITEM_LABELS: ItemLabelIndex = {
  enabled: false,
  items: new Map(),
  latestReply: null,
};

/** Whether the server turned open items off (`/v1/info` `open_items_disabled`). */
export function useOpenItemsOff(): boolean {
  const info = useServerInfo();
  return info !== "loading" && info.open_items_disabled === true;
}
