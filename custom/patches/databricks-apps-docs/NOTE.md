# databricks-apps-docs

Needs: deploy-overlay, kms-uc-service-credential, admin-roster-ui
Covers: f9e826f3929e6b0b

Documentation only: what a Databricks App needs after the first deploy. How the
server config and the MCP registry reach the app, which config keys the Apps
entry point honours, turning on smart routing, the per-user Databricks
connection and its credential store (with an upgrade note for an app that
reached KMS through its own AWS config), sharing defaults, that sessions need
a host, telemetry, and deploy practicalities. It also gives the account
connection's refresh token lifetime and a harness setup that works in a
Databricks sandbox (no `inference:` binding, the extras, OpenCode,
Antigravity, a bootstrap, curating the picker). The routing example uses
`router_name: task_v3`. Needs `deploy-overlay` and
`kms-uc-service-credential`, whose settings it uses, and `admin-roster-ui`,
which makes the entry point honour `admins` and adds the Members page admin
actions it points to.
It also says how to turn on Factory on an App and why inbound webhooks
can't be assumed to reach one.

- **Turn on:** nothing to turn on.
- **Docs:** [Configuring the app](../../deploy/databricks/README.md#configuring-the-app)
  in the deploy guide.
- **Upstream:** not upstream yet and not proposed.

## Must hold

- `deploy/databricks/README.md` has a "Configuring the app" section (anchor `#configuring-the-app`) that `docs/databricks.md` links to, and its env var table lists the optional variables the section uses.
- Its examples set everything through the deployment overlay (`host`, `extras`, `env`, `secret_env`, `files`) and name `OMNIGENT_CREDENTIAL_KMS_UC_SERVICE_CREDENTIAL`, so the text is only correct on top of `deploy-overlay` and `kms-uc-service-credential`.
- The section describes the code at the series' base: the config keys the Apps entry point honours (`admins` and `allowed_domains` are passed through, as `admin-roster-ui` makes them; `admins` is listed as the app's durable admin roster, and `allowed_domains` as having no effect behind the Apps proxy), when smart routing is on, the five `sandbox.databricks` keys and the account connection's callback path. Re-check these against the code when the base moves.
- Statements that come from one deployment's experience and cannot be checked in this repository (managed MCP URL shapes, the read-only catalog failure, the `--compute-size` resize) stay marked as not verified. Those checked on a running app (the app's service principal calling the routing API with routed sub-agents, the app role creating its own schema) are marked verified, from https://github.com/Desidero/omnigent/issues/50.
- The routing example sets `router_name: task_v3`, and the text names `routing.router_name` as the way to pin a router version or move ahead; the default it states (`task_v1`) is the base's `DEFAULT_ROUTER_NAME`.
- "Harness setup in a Databricks sandbox" says to leave `sandbox.host_config.inference` out for `provider: databricks`, because a binding makes the server refuse Smart Routing and Route sub-agents and makes `/v1/info` advertise `inference_models` instead of `default_models`; check both against the code when the base moves. The rest of that subsection is one deployment's experience and stays marked as not verified, with a generic bootstrap (no release URL), from https://github.com/Desidero/omnigent/issues/70.
- The refresh token lifetime it states (10,080 minutes by default, changed in the account console) is Databricks' documented default for a custom OAuth app.
- The credential-store text has an upgrade note: an app moving from its own AWS config and helper to `OMNIGENT_CREDENTIAL_KMS_UC_SERVICE_CREDENTIAL` must set that variable, and the server warns at startup when it is missing on an App. It names no earlier variable.
- "Factory and inbound webhooks" turns Factory on with `deploy.py --features factory` (the bundle variable `features`, read as `OMNIGENT_FEATURES`), says its tables come with the migrations the entry point runs at start, that each project owner still turns it on (which creates the Lead), and that a project's Slack channel links are only stored (`omnigent/factory/beta/slack_link.py`). It says third-party webhooks can't be assumed to pass the Apps authentication proxy and points to Socket Mode or polling, as the bundled Slack bot and the automation triggers use. Re-check both against the code when the base moves.

## Key code

- none (docs only)

## Tests

- none (docs only)
