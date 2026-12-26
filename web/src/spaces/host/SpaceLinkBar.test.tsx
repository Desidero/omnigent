import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { copyText } from "@/lib/clipboard";

import { SpaceLinkBar } from "./SpaceLinkBar";

vi.mock("@/lib/clipboard", () => ({ copyText: vi.fn(async () => {}) }));

/** The Open link, named after where it goes. */
const openLink = () => screen.queryByRole("link", { name: /^Open / });

const HREF = "https://accounts.example.com.evil.test/sign-in?next=%2Fhome";

function hidePage() {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("SpaceLinkBar", () => {
  it("shows the whole host and the full address of the link", () => {
    render(<SpaceLinkBar href={HREF} onClose={() => {}} />);
    expect(screen.getByText("accounts.example.com.evil.test")).toBeInTheDocument();
    expect(screen.getByText(HREF)).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Open accounts.example.com.evil.test" }),
    ).toHaveAttribute("href", HREF);
  });

  it("stays after a tap until the page goes out of sight, which is when the link opened", () => {
    const onClose = vi.fn();
    render(<SpaceLinkBar href={HREF} onClose={onClose} />);
    const link = openLink()!;
    link.addEventListener("click", (event) => event.preventDefault());
    fireEvent.click(link);
    expect(onClose).not.toHaveBeenCalled();
    hidePage();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("stays when the page goes out of sight before the link was tapped", () => {
    const onClose = vi.fn();
    render(<SpaceLinkBar href={HREF} onClose={onClose} />);
    hidePage();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss link" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["Copied", async () => {}],
    ["Couldn’t copy", async () => Promise.reject(new Error("denied"))],
  ])("copies the address and says %s", async (label, copy) => {
    vi.mocked(copyText).mockImplementationOnce(copy);
    render(<SpaceLinkBar href={HREF} onClose={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Copy address" }));
    expect(copyText).toHaveBeenCalledWith(HREF);
    expect(await screen.findByRole("button", { name: label })).toBeInTheDocument();
  });

  // Any host on a workspace domain counts, so the public ones stand in for workspaces.
  const OWN = "https://login.databricks.com";
  it.each([
    ["ios", "https://omnigent.example.com", "https://omnigent.example.com/auth/logout", true],
    ["android", "https://omnigent.example.com", "https://omnigent.example.com/auth/logout", false],
    ["android", "https://omnigent.example.com", OWN, true],
    // Another address of the workspace the app is signed in to, as far as the page can tell.
    ["ios", OWN, "https://azuredatabricks.net/auth/logout", true],
    ["android", OWN, "https://azuredatabricks.net/auth/logout", false],
    ["android", OWN, "https://accounts.cloud.databricks.com/omnigent", false],
    ["android", OWN, "https://notdatabricks.com/", true],
    ["android", OWN, "https://databricks.com.evil.test/", true],
  ])("in the %s app on %s, offers to open %s: %s", (kind, server, href, offered) => {
    vi.stubGlobal("omnigentNative", { kind });
    vi.stubGlobal("location", new URL(server));
    render(<SpaceLinkBar href={href} onClose={() => {}} />);
    const copy = screen.getByRole("button", { name: "Copy address" });
    expect(openLink() !== null).toBe(offered);
    // Tab from the space would miss the bar, so focus starts on its first action.
    expect(offered ? openLink() : copy).toHaveFocus();
  });
});
