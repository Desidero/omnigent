import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock(import("@/lib/identity"), async (importOriginal) => ({
  ...(await importOriginal()),
  authenticatedFetch: fetchMock,
}));

import { CapabilitiesProvider } from "@/lib/CapabilitiesContext";
import type { ServerInfo } from "@/lib/capabilities";
import { openItemReadsKey } from "@/lib/openItemReads";
import { storedItem } from "@/test/openItemsFixtures";
import { useSeenThread } from "./useOpenItemReads";

const ITEM = storedItem("Q1", {
  replies: [
    { author: "user", text: "Why?", at: 1_764_100_100 },
    { author: "agent", text: "Because.", at: 1_764_100_200 },
  ],
});

function setup() {
  const queryClient = new QueryClient();
  queryClient.setQueryData(openItemReadsKey("conv_1"), { Q1: 1_764_100_100 });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <CapabilitiesProvider info={{ open_items: true } as ServerInfo}>
        {children}
      </CapabilitiesProvider>
    </QueryClientProvider>
  );
  return { queryClient, wrapper };
}

afterEach(() => fetchMock.mockReset());

describe("useSeenThread", () => {
  it("only looks while the thread is previewed, and marks it once it is opened", async () => {
    const { queryClient, wrapper } = setup();
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ seen: { Q1: 1_764_100_200 } })));
    const { result, rerender } = renderHook(
      ({ mark }: { mark: boolean }) => useSeenThread("conv_1", ITEM, mark),
      { wrapper, initialProps: { mark: false } },
    );
    // A preview highlights what is new but leaves it unread.
    await waitFor(() => expect(result.current).toBe(1_764_100_100));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(queryClient.getQueryData(openItemReadsKey("conv_1"))).toEqual({ Q1: 1_764_100_100 });

    rerender({ mark: true });
    await waitFor(() =>
      expect(queryClient.getQueryData(openItemReadsKey("conv_1"))).toEqual({ Q1: 1_764_100_200 }),
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // The highlight keeps the time from before the thread was opened.
    expect(result.current).toBe(1_764_100_100);
  });
});
