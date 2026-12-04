import { renderSidebar } from "@/test/sidebarTestHelpers";
import { conversationPage } from "@/test/sidebarMockHelpers";
// A sidebar row whose session has open items with agent replies the viewer
// hasn't read shows a dot (how many in its name), but not the open session's.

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
  it("show a small blue dot, with the count in its name, until they are read", async () => {
    const { queryClient } = renderSidebar();
    expect(screen.queryByTestId("session-row-unread")).toBeNull();

    act(() => applyUnreadFrame(queryClient, { conv_a: 2 }));
    const dot = await within(rowLink("Session Alpha")).findByTestId("session-row-unread");
    expect(dot.getAttribute("aria-label")).toBe("2 threads with new replies");
    expect(dot.textContent).toBe("");
    // The row opens the session's chat, never its Open items panel.
    expect(rowLink("Session Alpha").getAttribute("href")).toBe("/c/conv_a");
    expect(within(rowLink("Session Beta")).queryByTestId("session-row-unread")).toBeNull();

    act(() => applyUnreadFrame(queryClient, { conv_a: 0 }));
    await waitFor(() => expect(screen.queryByTestId("session-row-unread")).toBeNull());
  });

  it("leave the dot off the open session's row, whose header shows it", async () => {
    const { queryClient } = renderSidebar({
      route: "/c/conv_a",
      routePattern: "/c/:conversationId",
    });
    act(() => applyUnreadFrame(queryClient, { conv_a: 1, conv_b: 1 }));
    await within(rowLink("Session Beta")).findByTestId("session-row-unread");
    expect(within(rowLink("Session Alpha")).queryByTestId("session-row-unread")).toBeNull();
  });
});
