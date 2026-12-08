# databricks-apps-greenlet

Needs: none
Covers: 36079ed6aa4abe37

The Databricks App's deploy-time lock now always installs greenlet, so the
OpenTelemetry SQLAlchemy instrumentor loads and SQL spans are recorded. That
lock resolves SQLAlchemy 2.1, which moved greenlet to its `asyncio` extra, and
nothing else the App installs pulls it in.

- **Turn on:** on by default for `deploy/databricks/deploy.py` deploys.
- **Docs:** none (no setting; SQL spans record as the tracing setup expects).
- **Upstream:** not proposed yet; an issue is drafted in `custom/proposals/databricks-apps-greenlet/issue.md`.

## Must hold

- The App's generated `src/pyproject.toml` depends on `sqlalchemy[asyncio]` beside `omnigent[...,tracing]`, on every deploy (`--no-otel` included).
- The repository's own dependency floors (`pyproject.toml`, `uv.lock`) are unchanged.

## Key code

- `deploy/databricks/deploy.py`: `build_uv_pyproject`

## Tests

- `tests/deploy/test_databricks_app_dependencies.py::test_app_installs_greenlet_for_the_sqlalchemy_instrumentor`
