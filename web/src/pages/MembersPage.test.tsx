// Tests for the admin MembersPage (invite, password reset, delete user).
//
// Browser e2e is impractical (admin/accounts-gated — would need a second
// authenticated server), so the surface is pinned here by mocking the
// mode-agnostic identity probe (resolveIdentity/getCurrentIsAdmin gate admin),
// adminRosterApi (listMembers/setMemberAdmin drive the table and admin role),
// accountsApi (createInvite/resetUserPassword/deleteUser drive the
// accounts-only actions), and useServerInfo (accounts_enabled toggles the
// manage-vs-read-only surface — the latter is the OIDC case).

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MembersPage } from "./MembersPage";
import * as accountsApi from "@/lib/accountsApi";
import type { RosterEntry } from "@/lib/adminRosterApi";
import * as adminRosterApi from "@/lib/adminRosterApi";
import * as identity from "@/lib/identity";
import { SERVER_INFO_OFFLINE_FALLBACK } from "@/lib/bootCapabilities";

const mocks = vi.hoisted(() => ({
  accountsEnabled: true,
  loginUrl: null as string | null,
  serverVersion: "0.3.0.dev0" as string | null,
  singleUser: false,
  bootFallback: false,
}));

vi.mock("@/lib/CapabilitiesContext", () => ({
  useServerInfo: () =>
    mocks.bootFallback
      ? SERVER_INFO_OFFLINE_FALLBACK
      : {
          accounts_enabled: mocks.accountsEnabled,
          login_url: mocks.loginUrl,
          server_version: mocks.serverVersion,
          single_user: mocks.singleUser,
        },
}));
const identityUpdates = vi.hoisted(() => new Set<() => void>());

vi.mock("@/lib/identity", async (importOriginal) => ({
  ...(await importOriginal<typeof identity>()),
  resolveIdentity: vi.fn(),
  getCurrentIsAdmin: vi.fn(),
  getCurrentUserId: vi.fn(),
  subscribeIdentity: (listener: () => void) => {
    identityUpdates.add(listener);
    return () => identityUpdates.delete(listener);
  },
}));

beforeEach(() => identityUpdates.clear());
vi.mock("@/lib/adminRosterApi", () => ({
  listMembers: vi.fn(),
  setMemberAdmin: vi.fn(),
}));
vi.mock("@/lib/accountsApi", () => ({
  createInvite: vi.fn(),
  resetUserPassword: vi.fn(),
  deleteUser: vi.fn(),
}));

function user(overrides: Partial<RosterEntry> = {}): RosterEntry {
  const isAdmin = overrides.is_admin ?? false;
  return {
    id: "bob",
    kind: "user",
    is_admin: isAdmin,
    admin_source: isAdmin ? "database" : null,
    created_at: null,
    last_login_at: null,
    has_password: true,
    ...overrides,
  };
}

function renderPage() {
  return render(
    <MemoryRouter>
      <MembersPage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  mocks.accountsEnabled = true;
  mocks.loginUrl = null;
  mocks.serverVersion = "0.3.0.dev0";
  mocks.singleUser = false;
  mocks.bootFallback = false;
  vi.mocked(identity.resolveIdentity).mockResolvedValue("admin");
  vi.mocked(identity.getCurrentIsAdmin).mockReturnValue(true);
  vi.mocked(adminRosterApi.listMembers).mockResolvedValue([]);
  vi.mocked(accountsApi.createInvite).mockResolvedValue({
    ok: true,
    token: "tok",
    register_url: "https://app.example.com/register?invite=tok",
    expires_at: 9_999_999_999,
    is_admin: false,
  });
  vi.mocked(accountsApi.resetUserPassword).mockResolvedValue({
    ok: true,
    id: "bob",
    new_password: "fresh-pw-123",
  });
  vi.mocked(accountsApi.deleteUser).mockResolvedValue({ ok: true });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("MembersPage gating", () => {
  it("waits through the boot fallback before reading admin access", async () => {
    mocks.bootFallback = true;
    vi.mocked(identity.getCurrentIsAdmin).mockReturnValue(false);
    const page = renderPage();
    await act(async () => {});
    expect(identity.getCurrentIsAdmin).not.toHaveBeenCalled();
    expect(adminRosterApi.listMembers).not.toHaveBeenCalled();

    mocks.bootFallback = false;
    vi.mocked(identity.getCurrentIsAdmin).mockReturnValue(true);
    page.rerender(
      <MemoryRouter>
        <MembersPage />
      </MemoryRouter>,
    );
    await waitFor(() => expect(adminRosterApi.listMembers).toHaveBeenCalledOnce());
  });

  it("shows a loading state until the identity probe resolves", () => {
    vi.mocked(identity.resolveIdentity).mockReturnValue(new Promise(() => {})); // never resolves
    renderPage();
    expect(screen.getByText("Loading…")).toBeInTheDocument();
  });

  it("loads members when identity recovers while the page stays open", async () => {
    vi.mocked(identity.resolveIdentity).mockResolvedValue(null);
    vi.mocked(identity.getCurrentUserId).mockReturnValue(null);
    vi.mocked(identity.getCurrentIsAdmin).mockReturnValue(false);
    const view = renderPage();
    await waitFor(() => expect(identity.resolveIdentity).toHaveBeenCalled());
    expect(adminRosterApi.listMembers).not.toHaveBeenCalled();

    vi.mocked(identity.getCurrentUserId).mockReturnValue("admin");
    vi.mocked(identity.getCurrentIsAdmin).mockReturnValue(true);
    act(() => {
      for (const listener of identityUpdates) listener();
    });

    expect(await screen.findByRole("button", { name: /Invite member/ })).toBeInTheDocument();
    act(() => {
      for (const listener of identityUpdates) listener();
    });
    expect(adminRosterApi.listMembers).toHaveBeenCalledOnce();
    view.unmount();
    expect(identityUpdates.size).toBe(0);
  });

  it("blocks non-admins with a permission message and never lists users", async () => {
    vi.mocked(identity.resolveIdentity).mockResolvedValue("alice");
    vi.mocked(identity.getCurrentIsAdmin).mockReturnValue(false);
    renderPage();
    expect(
      await screen.findByText("You don't have permission to manage members."),
    ).toBeInTheDocument();
    expect(adminRosterApi.listMembers).not.toHaveBeenCalled();
  });

  it("stays in the loading state for an unauthenticated visitor (resolveIdentity redirects)", async () => {
    // resolveIdentity returns null AND owns the login redirect, so the page
    // just never leaves its loading state — it must NOT list users.
    vi.mocked(identity.resolveIdentity).mockResolvedValue(null);
    renderPage();
    await waitFor(() => expect(identity.getCurrentIsAdmin).not.toHaveBeenCalled());
    expect(adminRosterApi.listMembers).not.toHaveBeenCalled();
    expect(screen.getByText("Loading…")).toBeInTheDocument();
  });
});

describe("MembersPage table", () => {
  it("renders an empty state when there are no members", async () => {
    renderPage();
    expect(await screen.findByText("No members yet.")).toBeInTheDocument();
  });

  it("lists members with role badges and marks the current admin", async () => {
    vi.mocked(adminRosterApi.listMembers).mockResolvedValue([
      user({ id: "admin", is_admin: true }),
      user({ id: "bob" }),
    ]);
    renderPage();

    const adminRow = (await screen.findByText("admin")).closest("tr")!;
    expect(within(adminRow).getByText("Admin")).toBeInTheDocument();
    expect(within(adminRow).getByText("(you)")).toBeInTheDocument();

    const bobRow = screen.getByText("bob").closest("tr")!;
    expect(within(bobRow).getByText("Member")).toBeInTheDocument();
  });

  it("disables Remove for the current user and Reset for external (passwordless) users", async () => {
    vi.mocked(adminRosterApi.listMembers).mockResolvedValue([
      user({ id: "admin", is_admin: true }),
      user({ id: "ext", has_password: false }),
    ]);
    renderPage();

    const adminRow = (await screen.findByText("admin")).closest("tr")!;
    expect(within(adminRow).getByRole("button", { name: "Remove" })).toBeDisabled();

    const extRow = screen.getByText("ext").closest("tr")!;
    expect(within(extRow).getByRole("button", { name: /Reset/ })).toBeDisabled();
  });
});

describe("MembersPage admin role", () => {
  it("makes a member admin and refreshes the list", async () => {
    vi.mocked(adminRosterApi.listMembers).mockResolvedValue([
      user({ id: "admin", is_admin: true }),
      user({ id: "bob" }),
    ]);
    vi.mocked(adminRosterApi.setMemberAdmin).mockResolvedValue({
      ok: true,
      user: user({ id: "bob", is_admin: true }),
    });
    renderPage();

    const bobRow = (await screen.findByText("bob")).closest("tr")!;
    fireEvent.click(within(bobRow).getByRole("button", { name: "Make admin" }));

    await waitFor(() => expect(adminRosterApi.setMemberAdmin).toHaveBeenCalledWith("bob", true));
    await waitFor(() => expect(adminRosterApi.listMembers).toHaveBeenCalledTimes(2));
  });

  it("locks an admin from the server config and the last admin", async () => {
    vi.mocked(adminRosterApi.listMembers).mockResolvedValue([
      user({ id: "admin", is_admin: true }),
      user({ id: "carol", is_admin: true, admin_source: "config" }),
    ]);
    renderPage();

    const carolRow = (await screen.findByText("carol")).closest("tr")!;
    expect(within(carolRow).getByText("from config")).toBeInTheDocument();
    expect(within(carolRow).getByRole("button", { name: "Remove admin" })).toBeDisabled();
    // Two admins: the database one can still be removed.
    const adminRow = screen.getByText("admin").closest("tr")!;
    expect(within(adminRow).getByRole("button", { name: "Remove admin" })).toBeEnabled();
  });

  it("disables Remove admin on the only admin", async () => {
    vi.mocked(adminRosterApi.listMembers).mockResolvedValue([
      user({ id: "admin", is_admin: true }),
      user({ id: "bob" }),
    ]);
    renderPage();

    const adminRow = (await screen.findByText("admin")).closest("tr")!;
    const button = within(adminRow).getByRole("button", { name: "Remove admin" });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("title", expect.stringMatching(/last admin/));
  });

  it("shows the server's refusal", async () => {
    vi.mocked(adminRosterApi.listMembers).mockResolvedValue([
      user({ id: "admin", is_admin: true }),
      user({ id: "dave", is_admin: true }),
    ]);
    vi.mocked(adminRosterApi.setMemberAdmin).mockResolvedValue({
      ok: false,
      error: "dave is the last admin. Make someone else admin first.",
      status: 409,
    });
    renderPage();

    const daveRow = (await screen.findByText("dave")).closest("tr")!;
    fireEvent.click(within(daveRow).getByRole("button", { name: "Remove admin" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("dave is the last admin");
  });

  it("asks before removing your own admin role, then drops admin access", async () => {
    vi.mocked(adminRosterApi.listMembers).mockResolvedValue([
      user({ id: "admin", is_admin: true }),
      user({ id: "dave", is_admin: true }),
    ]);
    vi.mocked(adminRosterApi.setMemberAdmin).mockResolvedValue({
      ok: true,
      user: user({ id: "admin" }),
    });
    renderPage();

    const adminRow = (await screen.findByText("admin")).closest("tr")!;
    fireEvent.click(within(adminRow).getByRole("button", { name: "Remove admin" }));
    expect(adminRosterApi.setMemberAdmin).not.toHaveBeenCalled();

    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove admin" }));

    await waitFor(() => expect(adminRosterApi.setMemberAdmin).toHaveBeenCalledWith("admin", false));
    expect(await screen.findByText(/don't have permission/)).toBeInTheDocument();
  });
});

describe("MembersPage under header auth", () => {
  beforeEach(() => {
    // A trusted proxy names the user: no accounts, no login URL, not single-user.
    mocks.accountsEnabled = false;
    mocks.loginUrl = null;
  });

  it("lists users who have opened the app and offers only the admin role", async () => {
    vi.mocked(adminRosterApi.listMembers).mockResolvedValue([
      user({ id: "admin", is_admin: true, has_password: false }),
      user({ id: "erin@example.com", has_password: false }),
    ]);
    renderPage();

    const erinRow = (await screen.findByText("erin@example.com")).closest("tr")!;
    expect(within(erinRow).getByRole("button", { name: "Make admin" })).toBeEnabled();
    expect(within(erinRow).queryByRole("button", { name: /Reset/ })).toBeNull();
    expect(screen.getByText(/ask them to open Omnigent once/)).toBeInTheDocument();
  });
});

describe("MembersPage actions", () => {
  it("resets a user's password and shows the new password once", async () => {
    vi.mocked(adminRosterApi.listMembers).mockResolvedValue([user({ id: "bob" })]);
    renderPage();

    const bobRow = (await screen.findByText("bob")).closest("tr")!;
    fireEvent.click(within(bobRow).getByRole("button", { name: /Reset/ }));

    await waitFor(() => expect(accountsApi.resetUserPassword).toHaveBeenCalledWith("bob"));
    // The new password renders in a readonly, copyable input.
    expect(await screen.findByDisplayValue("fresh-pw-123")).toBeInTheDocument();
    expect(screen.getByDisplayValue("fresh-pw-123")).toHaveAccessibleName("New password for bob");
  });

  it("deletes a user through the confirmation dialog and refreshes the list", async () => {
    vi.mocked(adminRosterApi.listMembers)
      .mockResolvedValueOnce([user({ id: "bob" })])
      .mockResolvedValue([]); // after delete → refresh returns empty
    renderPage();

    const bobRow = (await screen.findByText("bob")).closest("tr")!;
    fireEvent.click(within(bobRow).getByRole("button", { name: /Remove/ }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Remove bob?")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: /^Remove$/ }));

    await waitFor(() => expect(accountsApi.deleteUser).toHaveBeenCalledWith("bob"));
    expect(await screen.findByText("No members yet.")).toBeInTheDocument();
  });

  it("creates an invite and surfaces the single-use URL", async () => {
    renderPage();
    await screen.findByText("No members yet.");

    fireEvent.click(screen.getByRole("button", { name: /Invite member/ }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: /Create invite/ }));

    await waitFor(() => expect(accountsApi.createInvite).toHaveBeenCalledWith(false));
    // The single-use invite URL renders in a readonly, copyable input.
    expect(await screen.findByDisplayValue(/register\?invite=tok/)).toBeInTheDocument();
    expect(screen.getByDisplayValue(/register\?invite=tok/)).toHaveAccessibleName("Invite URL");
  });

  it("renders the invite and member rows from their Settings catalog entries", async () => {
    vi.mocked(adminRosterApi.listMembers).mockResolvedValue([user({ id: "bob" })]);
    renderPage();
    await screen.findByText("bob");

    expect(document.querySelector('[data-settings-item="members-invite"]')).not.toBeNull();
    expect(document.querySelector('[data-settings-item="members-list"]')).not.toBeNull();
    expect(
      document.querySelector('[data-settings-control="members-invite:invite"]'),
    ).toHaveAttribute("aria-label", "Invite member");
    const bobRow = screen.getByText("bob").closest("tr")!;
    expect(bobRow.querySelector('[data-settings-row-action="resetPassword"]')).not.toBeNull();
    expect(bobRow.querySelector('[data-settings-row-action="remove"]')).not.toBeNull();
    expect(document.querySelector('[data-settings-region="members-list:members"]')).not.toBeNull();
  });
});

describe("MembersPage in plain header/single-user mode", () => {
  beforeEach(() => {
    // Explicit single-user local runtime (single_user marker): no accounts,
    // no IdP. The /auth/users endpoint does not exist, so the page must skip
    // the fetch and show a "not available" message instead.
    mocks.accountsEnabled = false;
    mocks.loginUrl = null;
    mocks.serverVersion = "0.3.0.dev0";
    mocks.singleUser = true;
  });

  it("shows a not-available message and never calls listUsers", async () => {
    renderPage();
    expect(
      await screen.findByText("Member management is not available in single-user mode."),
    ).toBeInTheDocument();
    expect(adminRosterApi.listMembers).not.toHaveBeenCalled();
  });
});

describe("MembersPage under OIDC (read-only)", () => {
  beforeEach(() => {
    // OIDC: accounts disabled but login_url is non-null (IdP present).
    // The list still renders (admins can see who's provisioned), but every
    // management affordance is gone.
    mocks.accountsEnabled = false;
    mocks.loginUrl = "/auth/login";
  });

  it("lists users but offers no management actions", async () => {
    vi.mocked(adminRosterApi.listMembers).mockResolvedValue([
      user({ id: "admin", is_admin: true }),
      user({ id: "bob" }),
    ]);
    renderPage();

    // The list renders with role badges.
    const bobRow = (await screen.findByText("bob")).closest("tr")!;
    expect(within(bobRow).getByText("Member")).toBeInTheDocument();

    // No invite button, no per-row Reset/Remove, and a read-only notice.
    expect(screen.queryByRole("button", { name: /Invite member/ })).toBeNull();
    expect(document.querySelector('[data-settings-item="members-invite"]')).toBeNull();
    expect(within(bobRow).queryByRole("button", { name: /Reset/ })).toBeNull();
    expect(within(bobRow).queryByRole("button", { name: /Remove/ })).toBeNull();
    expect(screen.getByText(/added on first sign-in/)).toBeInTheDocument();
  });
});
