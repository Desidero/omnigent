import { renderSidebar } from "@/test/sidebarTestHelpers";
import { conversationPage } from "@/test/sidebarMockHelpers";
// A sidebar row whose session has open items with agent replies the viewer
// hasn't read shows how many, and opens the session on its New replies.

import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/useScopeCache", () => import("@/test/mockScopeCache"));

vi.mock("@/hooks/useConversations", async () => {
  const { conversationHooksMock } = await import("@/test/sidebarMockHelpers");
  return conversationHooksMock();
});

vi.mock("@/components/PermissionsModal", () => ({ PermissionsModal: () => null }));

import { type Conversation, useConversations } from "@/hooks/useConversations";
import { applyUnreadFrame } from "@/lib/openItemsUnread";

function conv(id: string, title: string): Conversation {
  return {
    id,
    object: "conversation",
    title,
    created_at: 1_700_000_000,
    updated_at: 1_700_000_000,
    labels: {},
    permission_level: null,
    status: "idle",
  };
}

const rowLink = (title: string) => screen.getByRole("link", { name: new RegExp(title) });

beforeEach(() => {
  const page = conversationPage([conv("conv_a", "Session Alpha"), conv("conv_b", "Session Beta")]);
  vi.mocked(useConversations).mockImplementation(() => page);
});

afterEach(() => cleanup());

describe("sidebar rows with new open-item replies", () => {
  it("show a count and open on the panel's New replies until they are read", async () => {
    const { queryClient } = renderSidebar();
    expect(screen.queryByTestId("session-row-unread")).toBeNull();

    act(() => applyUnreadFrame(queryClient, { conv_a: 2 }));
    const pill = await within(rowLink("Session Alpha")).findByTestId("session-row-unread");
    expect(pill.getAttribute("aria-label")).toBe("2 threads with new replies");
    expect(rowLink("Session Alpha").getAttribute("href")).toBe("/c/conv_a?open-items=new");
    expect(within(rowLink("Session Beta")).queryByTestId("session-row-unread")).toBeNull();
    expect(rowLink("Session Beta").getAttribute("href")).toBe("/c/conv_b");

    act(() => applyUnreadFrame(queryClient, { conv_a: 0 }));
    await waitFor(() => expect(screen.queryByTestId("session-row-unread")).toBeNull());
    expect(rowLink("Session Alpha").getAttribute("href")).toBe("/c/conv_a");
  });
});
