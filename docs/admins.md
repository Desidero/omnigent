# Admins

An admin manages members, server-wide policies and sharing settings, and can
open every session. A multi-user server (header, OIDC or accounts sign-in) has
two ways to make someone admin:

- **The config roster** names the first admins: the server config's `admins:`
  key, plus the optional `<data_dir>/admins` file. Use it to bootstrap a new
  deployment.
- **Settings > Members** makes anyone else admin, or removes the role. These
  admins are stored in the database (`users.is_admin`), so they survive a
  restart or a redeploy without a config change.

## The config roster

```yaml
# server config (OMNIGENT_CONFIG or ~/.omnigent/config.yaml)
admins:
  - alice@example.com
```

Each entry is the identity the server signs a user in as: the email for OIDC
and for header auth (such as `X-Forwarded-Email` behind an SSO proxy or on a
Databricks App), the username for accounts. Matching ignores case.

A listed identity becomes admin when that user signs in (OIDC, accounts) or
first loads the app (header auth), and at every sign-in after that. Taking an
identity off the roster does not remove the admin role; remove it on the
Members page afterwards.

`omnigent server`, the Docker image and the Databricks Apps entry point all
read `admins:` (and `allowed_domains:`) from the server config. The
`<data_dir>/admins` file takes the same entries, one per line with `#`
comments, and is re-read when it changes; on a host whose data directory does
not persist, such as a Databricks App, use the config key.

**Groups: coming.** Entries of the form `group:<name>` (for example
`group:omnigent-admins`) are reserved for making the members of a group admin.
They grant nothing yet: the server logs a warning at startup, ignores them, and
lists them under `ignored_admin_entries` in `GET /v1/admin/users`.

## Settings > Members

Admins see every user in **Settings > Members**, with a role badge, and a
**Make admin** or **Remove admin** action per row. This works with every
multi-user sign-in; accounts servers also offer invite, password reset and
remove there.

- **Who is listed.** Users appear once the server has seen them: after their
  first sign-in, or under header auth after they first open Omnigent. To make
  someone admin who isn't listed yet, ask them to open the app once.
- **Admins from the config** show **from config** next to the badge, and their
  Remove admin is disabled: the next sign-in would make them admin again. Take
  them off the roster first.
- **The last admin** can't be removed. Make someone else admin first. Only
  admins held in the database count; a roster identity counts once it has
  signed in.
- **Removing your own role** is allowed while another admin remains. The page
  asks first, then drops your admin access; reload to update the rest of the
  app.

The server enforces each rule; the page only explains them up front.

## API

Both routes are admin-only, under `/v1`. Restricted tokens (device-flow and
machine client-credential tokens) cannot reach them. See
[`omnigent/server/API.md`](../omnigent/server/API.md#admin-roster) for the
shapes.

| Route | Does |
| --- | --- |
| `GET /v1/admin/users` | Every user with `is_admin` and `admin_source` (`config`, `database` or `null`). |
| `PUT /v1/admin/users/{user_id}/admin` | Body `{"is_admin": true}` or `false`: set a known user's database flag. |
