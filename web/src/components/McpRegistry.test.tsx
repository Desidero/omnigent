import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { McpRegistryConnections, McpRegistryPicker } from "./McpRegistry";
import { authorizeRegistryService, registryRequest, testRegistryService } from "@/lib/mcpRegistry";
import { RegistryRequestError } from "@/lib/mcpRegistrySignIn";

vi.mock("@/lib/mcpRegistry", () => ({
  registryRequest: vi.fn(),
  testRegistryService: vi.fn(),
  authorizeRegistryService: vi.fn(),
}));

const service = {
  id: "tracker",
  title: "Work tracker",
  description: "Read work tickets",
  auth: "bearer",
  connected: false,
  tools: ["read_ticket"],
  connect_provider: "bearer",
};

beforeEach(() => {
  vi.resetAllMocks();
});

describe("MCP account connections", () => {
  it("renders each service's rows from the Settings catalog", async () => {
    vi.mocked(registryRequest).mockResolvedValue({ data: [service] });
    render(<McpRegistryConnections />);
    fireEvent.click(await screen.findByRole("button", { name: "Connect" }));
    expect(document.querySelector('[data-settings-region="mcp-services:services"]')).not.toBeNull();
    expect(document.querySelector('[data-settings-row-action="connect"]')).not.toBeNull();
    expect(document.querySelector('[data-settings-row-field="token"]')).not.toBeNull();
    expect(document.querySelector('[data-settings-row-action="saveToken"]')).not.toBeNull();
  });

  it.each([
    [["read_ticket", "search_*"], "Available tools: read_ticket, search_*"],
    [["*"], "Available tools: every tool the service offers"],
  ])("describes the allowlist %j", async (tools, text) => {
    vi.mocked(registryRequest).mockResolvedValue({ data: [{ ...service, tools }] });
    render(<McpRegistryConnections />);
    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it.each(["github", "databricks"])(
    "links shared %s accounts to their provider controls",
    async (auth) => {
      vi.mocked(registryRequest).mockResolvedValue({ data: [{ ...service, auth }] });
      render(<McpRegistryConnections />);
      expect(
        await screen.findByRole("link", { name: "Manage account in Sandbox Integrations" }),
      ).toHaveAttribute("href", "/settings/integrations");
    },
  );

  it("saves a personal token, clears it, and tests the connected service", async () => {
    vi.mocked(registryRequest)
      .mockResolvedValueOnce({ data: [service] })
      .mockResolvedValueOnce({ connected: true })
      .mockResolvedValueOnce({ data: [{ ...service, connected: true }] });
    vi.mocked(testRegistryService).mockResolvedValueOnce({ tools: ["read_ticket"] });
    render(<McpRegistryConnections />);
    fireEvent.click(await screen.findByRole("button", { name: "Connect" }));
    const input = screen.getByLabelText("Token for Work tracker");
    expect(input.getAttribute("type")).toBe("password");
    fireEvent.change(input, { target: { value: "test-personal-token" } });
    fireEvent.click(screen.getByRole("button", { name: "Save token" }));
    await screen.findByText("Connected");
    expect(screen.queryByLabelText("Token for Work tracker")).toBeNull();
    expect(registryRequest).toHaveBeenCalledWith(
      "/tracker/connection",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ token: "test-personal-token" }),
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Tool discovery succeeded. Tools: read_ticket. Individual calls may require additional permissions.",
    );
  });

  it("shows a connection failure and keeps the account controls usable", async () => {
    vi.mocked(registryRequest).mockResolvedValueOnce({ data: [{ ...service, connected: true }] });
    vi.mocked(testRegistryService).mockRejectedValueOnce(new Error("Reconnect your account"));
    render(<McpRegistryConnections />);
    fireEvent.click(await screen.findByRole("button", { name: "Test connection" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Reconnect your account");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Disconnect" })).not.toBeDisabled(),
    );
  });
});

describe("MCP service selection", () => {
  it("shows selected services and toggles membership without disconnecting the account", async () => {
    vi.mocked(registryRequest).mockResolvedValue({
      data: [
        service,
        { ...service, id: "connected", title: "Connected tracker", connected: true },
        { ...service, id: "attached", title: "Attached tracker", connected: true },
      ],
    });
    const toggle = vi.fn();
    render(<McpRegistryPicker attached={["attached"]} onToggle={toggle} busy={false} />);
    const selected = await screen.findByRole("switch", { name: "Attached tracker" });
    expect(selected).toBeChecked();
    expect(screen.getByRole("switch", { name: "Work tracker" })).toBeDisabled();
    fireEvent.click(screen.getByRole("switch", { name: "Connected tracker" }));
    fireEvent.click(selected);
    expect(toggle.mock.calls).toEqual([
      ["connected", true],
      ["attached", false],
    ]);
    expect(registryRequest).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("link", { name: "Manage MCP accounts" })).toHaveAttribute(
      "href",
      "/settings/mcp",
    );
  });

  it.each([
    ["an SVG as a mask in the text colour", "data:image/svg+xml;base64,PHN2Zy8+", "SPAN"],
    ["a PNG as an image", "data:image/png;base64,iVBORw0KGgo=", "IMG"],
  ])("shows a service's icon: %s", async (_name, icon, tagName) => {
    vi.mocked(registryRequest).mockResolvedValue({ data: [{ ...service, icon }] });
    render(<McpRegistryPicker attached={[]} onToggle={vi.fn()} busy={false} />);
    await screen.findByRole("switch", { name: "Work tracker" });
    const shown = screen.getByTestId("mcp-service-icon");
    expect(shown.tagName).toBe(tagName);
    if (shown instanceof HTMLImageElement) {
      expect(shown.getAttribute("src")).toBe(icon);
      expect(shown.getAttribute("alt")).toBe("");
    } else {
      expect(shown.style.mask).toContain(`url("${icon}")`);
      expect(shown).toHaveClass("bg-muted-foreground");
      expect(shown).toHaveAttribute("aria-hidden", "true");
    }
    expect(document.querySelector(".lucide-plug")).toBeNull();
  });

  it.each([
    ["no icon", undefined],
    ["a null icon", null],
    ["a remote address", "https://cdn.example.test/icon.svg"],
    ["another media type", "data:text/html;base64,PGI+"],
    ["an SVG that is not base64", "data:image/svg+xml,%3Csvg/%3E"],
  ])("shows the plug for %s and loads nothing", async (_name, icon) => {
    vi.mocked(registryRequest).mockResolvedValue({ data: [{ ...service, icon }] });
    render(<McpRegistryPicker attached={[]} onToggle={vi.fn()} busy={false} />);
    await screen.findByRole("switch", { name: "Work tracker" });
    expect(screen.queryByTestId("mcp-service-icon")).toBeNull();
    expect(document.querySelector("img")).toBeNull();
    expect(document.querySelector(".lucide-plug")).not.toBeNull();
  });

  it("reports a sign-in starting and finishing to its owner", async () => {
    const oauth = { ...service, auth: "oauth" };
    vi.mocked(registryRequest).mockResolvedValueOnce({ data: [oauth] });
    let complete!: () => void;
    vi.mocked(authorizeRegistryService).mockReturnValue(
      new Promise<void>((resolve) => {
        complete = resolve;
      }),
    );
    const onAuthorizingChange = vi.fn();
    render(
      <McpRegistryPicker
        attached={[]}
        onToggle={vi.fn()}
        busy={false}
        onAuthorizingChange={onAuthorizingChange}
      />,
    );
    fireEvent.click(await screen.findByRole("switch", { name: "Work tracker" }));
    await waitFor(() => expect(onAuthorizingChange).toHaveBeenLastCalledWith(true));

    vi.mocked(registryRequest).mockResolvedValue({ data: [{ ...oauth, connected: true }] });
    complete();
    await waitFor(() => expect(onAuthorizingChange).toHaveBeenLastCalledWith(false));
  });

  it("reports the sign-in as over when its owner unmounts mid-popup", async () => {
    const oauth = { ...service, auth: "oauth" };
    vi.mocked(registryRequest).mockResolvedValue({ data: [oauth] });
    vi.mocked(authorizeRegistryService).mockReturnValue(new Promise<void>(() => {}));
    const onAuthorizingChange = vi.fn();
    const { unmount } = render(
      <McpRegistryPicker
        attached={[]}
        onToggle={vi.fn()}
        busy={false}
        onAuthorizingChange={onAuthorizingChange}
      />,
    );
    fireEvent.click(await screen.findByRole("switch", { name: "Work tracker" }));
    await waitFor(() => expect(onAuthorizingChange).toHaveBeenLastCalledWith(true));

    unmount();
    expect(onAuthorizingChange).toHaveBeenLastCalledWith(false);
  });

  it("finishes sign-in before enabling a service", async () => {
    const oauth = { ...service, auth: "oauth" };
    vi.mocked(registryRequest).mockResolvedValueOnce({ data: [oauth] });
    let complete!: () => void;
    vi.mocked(authorizeRegistryService).mockReturnValue(
      new Promise<void>((resolve) => {
        complete = resolve;
      }),
    );
    const toggle = vi.fn();
    render(<McpRegistryPicker attached={[]} onToggle={toggle} busy={false} />);
    fireEvent.click(await screen.findByRole("switch", { name: "Work tracker" }));
    expect(toggle).not.toHaveBeenCalled();
    expect(screen.getByRole("switch")).not.toBeChecked();
    expect(screen.getByRole("switch")).toBeDisabled();
    vi.mocked(registryRequest).mockResolvedValue({ data: [{ ...oauth, connected: true }] });
    complete();
    await waitFor(() => expect(toggle).toHaveBeenCalledWith("tracker", true));
  });

  it("keeps a service unchecked after OAuth cancellation and allows retry", async () => {
    vi.mocked(registryRequest).mockResolvedValue({ data: [{ ...service, auth: "oauth" }] });
    vi.mocked(authorizeRegistryService).mockRejectedValue(new Error("Sign-in cancelled"));
    const toggle = vi.fn();
    render(<McpRegistryPicker attached={[]} onToggle={toggle} busy={false} />);
    fireEvent.click(await screen.findByRole("switch", { name: "Work tracker" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Sign-in cancelled");
    expect(screen.getByRole("switch")).not.toBeChecked();
    expect(screen.getByRole("switch")).not.toBeDisabled();
    expect(toggle).not.toHaveBeenCalled();
  });

  it("reconnects an attached service without creating a duplicate attachment", async () => {
    const oauth = { ...service, auth: "oauth" };
    vi.mocked(registryRequest)
      .mockResolvedValueOnce({ data: [oauth] })
      .mockResolvedValue({ data: [{ ...oauth, connected: true }] });
    vi.mocked(authorizeRegistryService).mockResolvedValue();
    const toggle = vi.fn();
    render(<McpRegistryPicker attached={["tracker"]} onToggle={toggle} busy={false} />);
    fireEvent.click(await screen.findByRole("button", { name: "Reconnect" }));
    await screen.findByText("Connected");
    expect(toggle).not.toHaveBeenCalled();
  });

  it("allows removing disconnected or unavailable services and protects custom server names", async () => {
    vi.mocked(registryRequest).mockResolvedValue({
      data: [service, { ...service, id: "custom", title: "Custom conflict", connected: true }],
    });
    const toggle = vi.fn();
    render(
      <McpRegistryPicker
        attached={["tracker", "removed"]}
        reservedNames={["custom"]}
        onToggle={toggle}
        busy={false}
      />,
    );
    fireEvent.click(await screen.findByRole("switch", { name: "Work tracker" }));
    fireEvent.click(screen.getByRole("switch", { name: "removed" }));
    expect(toggle.mock.calls).toEqual([
      ["tracker", false],
      ["removed", false],
    ]);
    expect(screen.getByRole("switch", { name: "Custom conflict" })).toBeDisabled();
  });
});

it("asks for a Databricks workspace before connecting and selecting it", async () => {
  const databricks = { ...service, auth: "databricks", connect_provider: "databricks" };
  vi.mocked(registryRequest).mockResolvedValueOnce({ data: [databricks] });
  const toggle = vi.fn();
  render(<McpRegistryPicker attached={[]} onToggle={toggle} busy={false} />);
  fireEvent.click(await screen.findByRole("switch", { name: "Work tracker" }));
  expect(authorizeRegistryService).not.toHaveBeenCalled();
  expect(toggle).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Connect workspace" })).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Databricks workspace URL"), {
    target: { value: "https://workspace.example.test" },
  });
  vi.mocked(authorizeRegistryService).mockResolvedValue();
  vi.mocked(registryRequest).mockResolvedValue({ data: [{ ...databricks, connected: true }] });
  fireEvent.click(screen.getByRole("button", { name: "Connect workspace" }));
  await waitFor(() => expect(toggle).toHaveBeenCalledWith("tracker", true));
  expect(authorizeRegistryService).toHaveBeenCalledWith(
    databricks,
    expect.any(AbortSignal),
    "https://workspace.example.test",
  );
});

it("follows catalog cursors before showing the complete selection", async () => {
  vi.mocked(registryRequest)
    .mockResolvedValueOnce({ data: [service], next_cursor: "tracker" })
    .mockResolvedValueOnce({
      data: [{ ...service, id: "wiki", title: "Wiki", connected: true }],
      next_cursor: null,
    });
  const toggle = vi.fn();
  render(<McpRegistryPicker attached={[]} onToggle={toggle} busy={false} />);
  fireEvent.click(await screen.findByRole("switch", { name: "Wiki" }));
  expect(toggle).toHaveBeenCalledWith("wiki", true);
  expect(registryRequest).toHaveBeenNthCalledWith(2, "?after=tracker");
  expect(screen.getByRole("switch", { name: "Work tracker" })).toBeInTheDocument();
});

describe("MCP sign-in state", () => {
  const oauth = { ...service, auth: "oauth", connect_provider: "mcp-tracker" };
  const realLocation = window.location;
  let location: { href: string; pathname: string; search: string };
  beforeEach(() => {
    location = { href: "", pathname: "/settings/mcp", search: "" };
    Object.defineProperty(window, "location", { configurable: true, value: location });
    return () =>
      Object.defineProperty(window, "location", { configurable: true, value: realLocation });
  });
  const status = (title: string) =>
    screen
      .getAllByTestId("mcp-service-status")
      .find((badge) => badge.closest("div.rounded-md")?.textContent?.includes(title));

  it("shows each service's own state, never Connected for a configured service alone", async () => {
    vi.mocked(registryRequest).mockResolvedValue({
      data: [
        {
          ...service,
          id: "wiki",
          title: "Wiki",
          auth: "none",
          connected: true,
          status: "not_needed",
        },
        { ...oauth, status: "sign_in_required" },
        {
          ...service,
          id: "lake",
          title: "Lakehouse",
          auth: "databricks",
          connect_provider: "databricks",
          status: "unavailable",
          status_detail: "Databricks sign-in is not set up on this server.",
        },
      ],
    });
    render(<McpRegistryConnections />);
    expect(
      await screen.findByText("Databricks sign-in is not set up on this server."),
    ).toBeVisible();
    expect(status("Wiki")).toHaveTextContent("No sign-in needed");
    expect(status("Work tracker")).toHaveTextContent("Sign in needed");
    expect(status("Lakehouse")).toHaveTextContent("Unavailable");
    expect(screen.getAllByRole("button", { name: "Test connection" })).toHaveLength(1);
    expect(
      screen.queryByRole("link", { name: "Manage account in Sandbox Integrations" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(location.href).toBe("/v1/connections/mcp-tracker/connect?return_to=%2Fsettings%2Fmcp");
  });

  it("turns a test that failed for want of sign-in into a Sign in button", async () => {
    vi.mocked(registryRequest)
      .mockResolvedValueOnce({ data: [{ ...oauth, connected: true, status: "connected" }] })
      .mockRejectedValueOnce(new Error("MCP request timed out."));
    vi.mocked(testRegistryService).mockRejectedValueOnce(
      new RegistryRequestError("MCP service rejected the credential.", true),
    );
    render(<McpRegistryConnections />);
    fireEvent.click(await screen.findByRole("button", { name: "Test connection" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "MCP service rejected the credential.",
    );
    expect(status("Work tracker")).toHaveTextContent("Sign in needed");
    expect(screen.queryByRole("button", { name: "Reconnect" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Test connection" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(location.href).toContain("/v1/connections/mcp-tracker/connect");
  });

  it("keeps a failure signing in cannot fix as an error with a retry", async () => {
    vi.mocked(registryRequest).mockResolvedValueOnce({
      data: [{ ...oauth, connected: true, status: "connected" }],
    });
    vi.mocked(testRegistryService).mockRejectedValueOnce(
      new RegistryRequestError("MCP service denied access (HTTP 403).", false),
    );
    render(<McpRegistryConnections />);
    fireEvent.click(await screen.findByRole("button", { name: "Test connection" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("HTTP 403");
    expect(status("Work tracker")).toHaveTextContent("Error");
    expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
    expect(screen.getByRole("button", { name: "Test connection" })).toBeEnabled();
  });

  it("signs in to Databricks again with the connected workspace filled in", async () => {
    vi.mocked(registryRequest).mockResolvedValue({
      data: [
        {
          ...service,
          auth: "databricks",
          connect_provider: "databricks",
          status: "sign_in_required",
          status_detail: "Your Databricks sign-in has expired or was revoked.",
          workspace_host: "https://workspace.example.test",
        },
      ],
    });
    render(<McpRegistryConnections />);
    const workspace = await screen.findByLabelText("Databricks workspace URL for Work tracker");
    expect(workspace).toHaveValue("https://workspace.example.test");
    expect(document.querySelector('[data-settings-row-field="workspace"]')).toBe(workspace);
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(location.href).toBe(
      "/v1/connections/databricks/connect?workspace=https%3A%2F%2Fworkspace.example.test&return_to=%2Fsettings%2Fmcp",
    );
  });

  it("keeps a service whose sign-in is not set up off in the picker", async () => {
    vi.mocked(registryRequest).mockResolvedValue({
      data: [
        {
          ...service,
          auth: "databricks",
          status: "unavailable",
          status_detail: "Databricks sign-in is not set up on this server.",
        },
      ],
    });
    render(<McpRegistryPicker attached={[]} onToggle={vi.fn()} busy={false} />);
    expect(await screen.findByRole("switch", { name: "Work tracker" })).toBeDisabled();
    expect(screen.getByText("Databricks sign-in is not set up on this server.")).toBeVisible();
  });
});
