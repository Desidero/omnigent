import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";

import { CapabilitiesProvider } from "@/lib/CapabilitiesContext";
import { FALLBACK_SERVER_INFO, type ServerInfo } from "@/lib/capabilities";

import { NO_ITEM_LABELS, useOpenItemsOff } from "./useOpenItemsOff";

function withInfo(info: ServerInfo | "loading") {
  return ({ children }: { children: ReactNode }) => (
    <CapabilitiesProvider info={info}>{children}</CapabilitiesProvider>
  );
}

describe("useOpenItemsOff", () => {
  it("is on only when the server says open items are disabled", () => {
    const off = { ...FALLBACK_SERVER_INFO, open_items_disabled: true };
    expect(renderHook(useOpenItemsOff, { wrapper: withInfo(off) }).result.current).toBe(true);
    // Older servers send no field, and a probe in flight hides nothing.
    for (const info of [FALLBACK_SERVER_INFO, "loading" as const]) {
      expect(renderHook(useOpenItemsOff, { wrapper: withInfo(info) }).result.current).toBe(false);
    }
  });

  it("gives transcripts an index under which no label renders as an item", () => {
    expect(NO_ITEM_LABELS.enabled).toBe(false);
    expect(NO_ITEM_LABELS.items.size).toBe(0);
  });
});
