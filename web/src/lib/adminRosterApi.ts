/**
 * Client for the admin roster routes (``/v1/admin/users``): every user with
 * whether they are admin and why, plus promote/demote. The routes exist for
 * every multi-user auth provider (header, OIDC, accounts), unlike the
 * accounts-only ``/auth/users``.
 */

import type { AccountListEntry, AdminFailure } from "./accountsApi";
import { authenticatedFetch } from "./identity";

/** What makes a user admin: the server config roster, or the database flag set here. */
export type AdminSource = "config" | "database";

/** One user in ``GET /v1/admin/users``. */
export interface RosterEntry extends AccountListEntry {
  kind: "user";
  admin_source: AdminSource | null;
}

/**
 * GET /v1/admin/users — admin-only list of users with their admin source.
 *
 * :returns: The users, or ``null`` on 403 / network error.
 */
export async function listMembers(): Promise<RosterEntry[] | null> {
  let res: Response;
  try {
    res = await authenticatedFetch("/v1/admin/users", { cache: "no-store" });
  } catch {
    return null;
  }
  if (!res.ok) return null;
  const data = (await res.json()) as { users: RosterEntry[] };
  return data.users;
}

/**
 * PUT /v1/admin/users/{id}/admin — promote or demote a user's database flag.
 *
 * The server refuses a config-listed admin, the last admin and an unknown
 * user; its message is returned as ``error``.
 */
export async function setMemberAdmin(
  userId: string,
  isAdmin: boolean,
): Promise<{ ok: true; user: RosterEntry } | AdminFailure> {
  let res: Response;
  try {
    res = await authenticatedFetch(`/v1/admin/users/${encodeURIComponent(userId)}/admin`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ is_admin: isAdmin }),
    });
  } catch {
    return { ok: false, error: "Could not reach the server.", status: 0 };
  }
  if (res.ok) return { ok: true, user: (await res.json()) as RosterEntry };
  let message = `Request failed (${res.status}).`;
  try {
    const data = (await res.json()) as { error?: string };
    if (typeof data.error === "string") message = data.error;
  } catch {
    // Body wasn't JSON; keep the generic message.
  }
  return { ok: false, error: message, status: res.status };
}
