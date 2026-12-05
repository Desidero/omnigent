# feat(admin): manage admins from the Members page for every sign-in

## Related issue

Related: #12448, #12449, #15230, #13067

<!-- Open an issue first (CONTRIBUTING.md: larger change). Split into two PRs:
the Databricks Apps entry point fix alone, then the admin roster API and UI. -->

## Summary

A server's `admins:` config key and `<data_dir>/admins` file promote the
identities they list at sign-in, but nothing else can make someone admin or
remove the role, and under header auth the Members page cannot list users at
all. So every admin has to be listed in the roster forever, and someone taken
off it stays admin. The Databricks Apps entry point also ignores `admins:`, and
an app's data directory does not survive a redeploy, so an app has no durable
way to name an admin.

This makes the roster the bootstrap and the database flag the place for
everyone else:

- The Apps entry point passes `admins` and `allowed_domains` to `create_app`,
  as `omnigent server` and the Docker entry point do.
- `GET /v1/admin/users` lists users with `is_admin` and `admin_source`
  (`config`, `database` or null). `PUT /v1/admin/users/{user_id}/admin` sets a
  known user's database flag. Both are admin-only, mounted for header, OIDC and
  accounts sign-in, and outside the delegated-token path allowlist.
- A roster admin can't be demoted there (sign-in would promote them again).
  The last admin can't be demoted: `PermissionStore.change_admin` checks and
  writes in one locked transaction. An admin may demote themselves while
  another admin remains.
- Only users the server has seen can be promoted; under header auth a user
  exists once they have opened the app, and the 404 says so.
- Settings > Members lists users under every multi-user sign-in, with a
  "from config" lock, Make admin / Remove admin, the last-admin reason, and a
  confirmation before removing your own role.
- Entries carry `kind` and `admin_source`, and roster entries `group:<name>`
  are reserved (logged and ignored), so group admins can be added later as
  another source without changing these shapes.

Docs: new `docs/admins.md`, an Admin Roster section in
`omnigent/server/API.md`, and notes in `docs/DATA_DIR_LAYOUT.md`, the Docker
README and the login-and-host-auth feature map.

## Test Plan

- `tests/server/routes/test_admin_roster_routes.py`: list with each admin
  source and the ignored group entry; 401/403 for anonymous and non-admin
  callers; promote and demote; 404 for an unknown user; 409 for a roster admin
  and for the last admin (the reserved `local` row does not count); self-demotion
  while another admin remains; each `change_admin` outcome; the delegated-token
  allowlist; the same routes under an OIDC session and in a full accounts-mode
  `create_app`.
- `tests/server/test_admin_list.py`: `group:` entries are logged, reported and
  never match.
- `tests/deploy/test_databricks_app_sandbox_config.py`: the Apps entry point
  passes `admins` and `allowed_domains`.
- `web/src/pages/MembersPage.test.tsx`: Make admin, the config lock, the
  last-admin lock, the server's refusal, self-demotion confirmation, and the
  header-auth list.

## Demo

- [ ] Visual demo attached below
- [ ] Non-visual evidence provided below or in Test Plan
- [ ] Not applicable — no behavioral change

<!-- TODO: screenshot of Settings > Members with a config admin and Make admin. -->

## Type of change

- [ ] Bug fix
- [x] Feature
- [x] UI / frontend change
- [ ] Refactor / chore
- [ ] Docs
- [ ] Test / CI
- [ ] Breaking change

## Test coverage

- [x] Unit tests added / updated
- [ ] Integration tests added / updated
- [ ] E2E tests added / updated
- [ ] Manual verification completed
- [ ] Existing tests cover this change
- [ ] Not applicable

## Release notes

Should this change be included in the release notes? Choose exactly one.

- [ ] No — no noteworthy user-facing change.
- [x] Yes — include the entry in the Changelog section.

## Changelog

Admins can make other users admin, or remove the role, from Settings > Members under every sign-in; admins listed in the server config stay locked there.
