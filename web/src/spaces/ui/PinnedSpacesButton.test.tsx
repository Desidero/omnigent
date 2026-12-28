import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SERVER_INFO_OFFLINE_FALLBACK } from "@/lib/bootCapabilities";
import { resetSpaceRailRequests } from "@/lib/spaceRailTabs";
import type * as SpaceApiModule from "@/spaces/api/spaceApi";
import { getSpace, getSpaceSession, getSpaceShelf } from "@/spaces/api/spaceApi";

import { PinnedSpacesButton } from "./PinnedSpacesButton";
import { SPACE_SHELF_KEY } from "./spaceQueries";
import { renderWithSpaces, spaceFixture } from "./testUtils";

vi.mock("@/hooks/useIsMobileViewport", () => ({ useIsMobileViewport: () => true }));
vi.mock("@/spaces/api/spaceApi", async (importOriginal) => ({
  ...(await importOriginal<typeof SpaceApiModule>()),
  getSpace: vi.fn(),
  getSpaceShelf: vi.fn(),
  getSpaceSession: vi.fn(),
}));

const MAIN = { id: "main", name: "Main" };
const PHOTOS = { id: "photos", name: "Photos" };

function pin(...pinned: { id: string; name: string }[]) {
  vi.mocked(getSpaceShelf).mockResolvedValue({ pinned, hasOwned: true });
}

function openMenu() {
  fireEvent.keyDown(screen.getByRole("button", { name: "Pinned spaces" }), { key: "Enter" });
  return within(screen.getByRole("menu"));
}

beforeEach(() => {
  vi.mocked(getSpaceSession).mockResolvedValue(null);
  vi.mocked(getSpace).mockImplementation(async (id) => spaceFixture({ id }));
});
afterEach(() => {
  vi.clearAllMocks();
  resetSpaceRailRequests();
});

describe("PinnedSpacesButton", () => {
  it("opens the only pinned space at once", async () => {
    pin(MAIN);
    renderWithSpaces(<PinnedSpacesButton />);
    fireEvent.click(await screen.findByRole("button", { name: "Open Main" }));
    expect(screen.queryByRole("menu")).toBeNull();
    await waitFor(() =>
      expect(screen.getByLabelText("location").textContent).toContain("/space/main"),
    );
  });

  it("lists several pinned spaces and opens the chosen one", async () => {
    pin(MAIN, PHOTOS);
    renderWithSpaces(<PinnedSpacesButton />, { path: "/space/main" });
    await screen.findByRole("button", { name: "Pinned spaces" });
    const menu = openMenu();
    expect(menu.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Main",
      "Photos",
      "All spaces",
    ]);
    expect(menu.getByRole("menuitem", { current: "page" }).textContent).toBe("Main");
    fireEvent.click(menu.getByRole("menuitem", { name: "Photos" }));
    await waitFor(() =>
      expect(screen.getByLabelText("location").textContent).toContain("/space/photos"),
    );
  });

  it("goes to the list of all spaces", async () => {
    pin(MAIN, PHOTOS);
    renderWithSpaces(<PinnedSpacesButton />);
    await screen.findByRole("button", { name: "Pinned spaces" });
    fireEvent.click(openMenu().getByRole("menuitem", { name: "All spaces" }));
    await waitFor(() => expect(screen.getByLabelText("location").textContent).toBe("/space"));
  });

  it.each([
    ["nothing is pinned", [], "/"],
    ["the only pinned space is already open", [MAIN], "/space/main"],
  ])("is absent when %s", async (_case, pinned, path) => {
    pin(...pinned);
    const { queryClient } = renderWithSpaces(<PinnedSpacesButton />, { path });
    await waitFor(() => expect(queryClient.getQueryData(SPACE_SHELF_KEY)).toBeDefined());
    expect(screen.queryByTestId("pinned-spaces-button")).toBeNull();
  });

  it("asks for nothing on a server without spaces", () => {
    renderWithSpaces(<PinnedSpacesButton />, { info: SERVER_INFO_OFFLINE_FALLBACK });
    expect(screen.queryByTestId("pinned-spaces-button")).toBeNull();
    expect(getSpaceShelf).not.toHaveBeenCalled();
  });
});
