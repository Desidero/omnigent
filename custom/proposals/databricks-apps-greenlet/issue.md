<!-- Draft upstream issue for the databricks-apps-greenlet series; title: Databricks App: the SQLAlchemy instrumentor fails to load because greenlet is not installed -->
> Status: not filed.

## What happens

A Databricks App deployed with `deploy/databricks/deploy.py` runs under `opentelemetry-instrument`. At startup the SQLAlchemy instrumentor fails to load:

```
ImportError: The SQLAlchemy asyncio module requires that the Python 'greenlet' library is installed
```

The server otherwise runs, but no SQL spans are recorded.

## Cause

The App installs from the `src/uv.lock` that `run_uv_lock` generates at deploy time, not from the repository's `uv.lock`. Its `src/pyproject.toml` (from `build_uv_pyproject`) depends on `omnigent[databricks,tracing]`, and `pyproject.toml` allows `sqlalchemy>=2.0,<3`.

- The repository lock pins SQLAlchemy 2.0.x, which depends on `greenlet` on common platforms, so local installs have it.
- The deploy-time lock resolves SQLAlchemy 2.1, which moved `greenlet` to its `asyncio` extra.
- Nothing in the `databricks` or `tracing` extras pulls `greenlet` in, so the App's lock has none.

## Proposal

Either of these would fix it; the first is local to the deploy tooling:

1. Have `build_uv_pyproject` add `sqlalchemy[asyncio]` to the App's dependencies. The App always installs the `tracing` extra, so it would be added on every deploy.
2. Add `greenlet` (or `sqlalchemy[asyncio]`) to the `tracing` extra in `pyproject.toml`. This adds a dependency to the package, so it needs the usual mirror check for its floor.

A deploy test can assert that the generated `pyproject.toml` carries the requirement.
