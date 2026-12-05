# admin-roster-ui

Needs: none
Covers: ab1d1544d9008503

The config `admins:` roster names the first admins, and admins make or remove
everyone else on Settings > Members, under header, OIDC or accounts sign-in.
The page now lists users under header auth too, marks roster admins "from
config" (locked, since sign-in would promote them again), refuses to remove
the last admin, and asks before an admin removes their own role. Users appear
once the server has seen them, so under header auth a user must open the app
once before they can be made admin. The Databricks Apps entry point now passes
the config's `admins` and `allowed_domains` to the server, as `omnigent server`
and the Docker image do. Roster entries `group:<name>` are reserved for group
admins and ignored with a warning.

- **Turn on:** on by default; list the first admins under `admins:` in the server config.
- **Docs:** [admins.md](../admins.md); the Admin Roster section of
  [API.md](../../omnigent/server/API.md#admin-roster).
- **Upstream:** not proposed yet. Related upstream issues: https://github.com/omnigent-ai/omnigent/issues/12448, https://github.com/omnigent-ai/omnigent/issues/12449, https://github.com/omnigent-ai/omnigent/issues/15230, https://github.com/omnigent-ai/omnigent/issues/13067.

## Must hold

- The Apps entry point passes the server config's `admins` and `allowed_domains` to `create_app`.
- `GET /v1/admin/users` and `PUT /v1/admin/users/{user_id}/admin` are admin-only, mounted whenever a permission store exists (header, OIDC, accounts), and outside the delegated-token path allowlist.
- Each listed user carries `kind: "user"` and `admin_source` (`config`, `database`, or null); a roster identity reports `config` even before its flag is set.
- Demoting a roster identity is refused (409 `config_admin`); demoting the last user holding the flag is refused (409 `last_admin`), checked under the same lock as the write; the reserved `local` and `__public__` rows never count.
- An admin may demote themselves while another admin remains.
- Promoting a user the server has never seen is a 404 (`unknown_user`) whose message asks them to open the app once; no user row is created.
- Roster entries starting with `group:` grant nothing, are logged at startup and are reported as `ignored_admin_entries`.
- Members shows Make admin / Remove admin on every multi-user sign-in; Remove admin is disabled for a "from config" admin and the only admin, and the server's refusal is shown.

## Key code

- `deploy/databricks/src/app.py`: `create_app`
- `omnigent/server/routes/admin_roster.py`: `create_admin_roster_router`, `admin_source`, `roster_entry`
- `omnigent/stores/permission_store/__init__.py`: `AdminChange`, `change_admin`
- `omnigent/stores/permission_store/sqlalchemy_store.py`: `change_admin`
- `omnigent/server/admin_list.py`: `ADMIN_GROUP_PREFIX`, `group_entries`
- `omnigent/server/app.py`: `create_admin_roster_router`
- `web/src/pages/MembersPage.tsx`: `AdminRoleButton`, `onSetAdmin`
- `web/src/lib/adminRosterApi.ts`: `listMembers`, `setMemberAdmin`

## Tests

- `tests/server/routes/test_admin_roster_routes.py`
- `tests/server/test_admin_list.py::test_group_entries_are_reserved_and_grant_nothing`
- `tests/deploy/test_databricks_app_sandbox_config.py::test_admins_and_allowed_domains_reach_create_app`
- `web/src/pages/MembersPage.test.tsx`
