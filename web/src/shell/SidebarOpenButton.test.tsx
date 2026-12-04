import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { applyUnreadFrame } from "@/lib/openItemsUnread";
import { SidebarOpenButton } from "./SidebarOpenButton";

describe("SidebarOpenButton", () => {
  it("shows a dot while another session has new open-item replies", async () => {
    const queryClient = new QueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/c/conv_a"]}>
          <TooltipProvider>
            <SidebarOpenButton componentId="test.open_sidebar" onOpenSidebar={() => {}} />
          </TooltipProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    // The open session's own replies show in its header, not here.
    act(() => applyUnreadFrame(queryClient, { conv_a: 1 }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Open sidebar" })).toBeTruthy());
    expect(screen.queryByTestId("sidebar-button-unread")).toBeNull();

    act(() => applyUnreadFrame(queryClient, { conv_b: 2 }));
    expect(await screen.findByTestId("sidebar-button-unread")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Open sidebar (new replies in other sessions)" }),
    ).toBeTruthy();
  });
});
