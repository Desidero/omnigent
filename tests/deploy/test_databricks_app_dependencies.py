"""The Databricks App's generated dependencies install what its tracing needs."""

from __future__ import annotations

import importlib.metadata
import importlib.util
import sys
import tomllib
from pathlib import Path
from types import ModuleType

import pytest
from packaging.requirements import Requirement

_ROOT = Path(__file__).resolve().parents[2]
_DEPLOY_PY = _ROOT / "deploy" / "databricks" / "deploy.py"


@pytest.fixture(scope="module")
def deploy_mod() -> ModuleType:
    spec = importlib.util.spec_from_file_location("_databricks_deploy_dependencies", _DEPLOY_PY)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def test_app_installs_greenlet_for_the_sqlalchemy_instrumentor(
    deploy_mod: ModuleType, tmp_path: Path
) -> None:
    """SQLAlchemy 2.1 dropped greenlet from its plain dependencies, which the
    deploy-time lock picks; the instrumentor's asyncio import still needs it."""
    main = tmp_path / "omnigent-0.13.0-py3-none-any.whl"
    client = tmp_path / "omnigent_client-0.13.0-py3-none-any.whl"
    ui_sdk = tmp_path / "omnigent_ui_sdk-0.13.0-py3-none-any.whl"
    for wheel in (main, client, ui_sdk):
        wheel.write_bytes(b"wheel")

    pyproject = tomllib.loads(
        deploy_mod.build_uv_pyproject(main, [main, client, ui_sdk], [], "0.13.0")
    )

    requirements = [Requirement(line) for line in pyproject["project"]["dependencies"]]
    [omnigent] = [r for r in requirements if r.name == "omnigent"]
    assert "tracing" in omnigent.extras
    [sqlalchemy] = [r for r in requirements if r.name == "sqlalchemy"]
    assert sqlalchemy.extras == {"asyncio"}
    # The asyncio extra is the one that carries greenlet.
    asyncio_needs = [
        Requirement(line).name
        for line in importlib.metadata.requires("sqlalchemy") or []
        if 'extra == "asyncio"' in line
    ]
    assert "greenlet" in asyncio_needs
