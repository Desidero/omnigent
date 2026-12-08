"""The Databricks Apps deploy ships the SPA outside the wheel.

Databricks Apps uploads the app source directory as Workspace files, and the
Workspace import API rejects any single file over 10 MB. The built SPA is ~25 MB
of assets, which takes the main wheel over that cap and fails the deploy before
anything is uploaded. So ``build.sh`` moves the SPA out of the wheel's package
data and the deploy ships it as one xz archive in ``src/web-ui.tar.xz``, which
``src/app.py`` extracts and points the server at via ``OMNIGENT_WEB_UI_DIST``.
Under gzip the SPA is about as large as that cap, so xz it is; ``app.py`` still
reads the ``web-ui.tar.gz`` an earlier deploy staged.

These tests pin each link in that chain, including the env var itself — the
server reads it at import time, so it is checked in a subprocess.
"""

from __future__ import annotations

import ast
import importlib.util
import io
import logging
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path
from types import ModuleType

import pytest

_ROOT = Path(__file__).resolve().parents[2]
_DEPLOY_DIR = _ROOT / "deploy" / "databricks"
_DEPLOY_PY = _DEPLOY_DIR / "deploy.py"
_BUILD_SH = _DEPLOY_DIR / "build.sh"
_APP_PY = _DEPLOY_DIR / "src" / "app.py"


@pytest.fixture(scope="module")
def deploy_mod() -> ModuleType:
    spec = importlib.util.spec_from_file_location("_databricks_deploy_webui", _DEPLOY_PY)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def _make_spa(root: Path, *, asset_bytes: int = 32) -> Path:
    spa = root / "web-ui"
    (spa / "assets").mkdir(parents=True)
    (spa / "index.html").write_text("<!doctype html><title>omnigent</title>")
    (spa / "assets" / "index-abc123.js").write_bytes(b"x" * asset_bytes)
    return spa


def _make_spa_archive(root: Path, *, asset_bytes: int = 32, compression: str = "xz") -> Path:
    spa = _make_spa(root, asset_bytes=asset_bytes)
    archive = root / f"web-ui.tar.{compression}"
    with tarfile.open(archive, f"w:{compression}") as tar:
        for path in spa.rglob("*"):
            tar.add(path, arcname=path.relative_to(spa))
    shutil.rmtree(spa)
    return archive


def _load_archive_extractor():
    """Load the side-effect-free archive helper without starting the app."""
    helper = _DEPLOY_DIR / "src" / "web_ui_archive.py"
    spec = importlib.util.spec_from_file_location("web_ui_archive_test", helper)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module.extract_web_ui_archive, module


def test_server_honours_web_ui_dist_env(tmp_path: Path) -> None:
    """The whole scheme hinges on OMNIGENT_WEB_UI_DIST being respected."""
    spa = _make_spa(tmp_path)
    code = "import omnigent.server.app as m; print(m._WEB_UI_DIST)"
    out = subprocess.run(
        [sys.executable, "-c", code],
        capture_output=True,
        text=True,
        cwd=_ROOT,
        env={"PATH": "/usr/bin:/bin", "OMNIGENT_WEB_UI_DIST": str(spa)},
        check=True,
    )
    assert out.stdout.strip() == str(spa)


def test_app_py_extracts_web_ui_before_importing_server() -> None:
    """The extracted path is read at import time, so setup must come first."""
    source = _APP_PY.read_text()
    prepare_at = source.rindex("_prepare_web_ui()")
    import_at = source.index("from omnigent.server.app import create_app")
    assert prepare_at < import_at, "web UI setup is too late to take effect"
    assert 'archive = here / "web-ui.tar.xz"' in source
    # An archive staged by an earlier deploy is still served.
    assert source.index('here / "web-ui.tar.xz"') < source.index('here / "web-ui.tar.gz"')
    assert "from web_ui_archive import extract_web_ui_archive" in source
    assert 'loose = here / "web-ui"' in source


@pytest.mark.parametrize("compression", ["xz", "gz"])
def test_app_extractor_extracts_normal_archive(tmp_path: Path, compression: str) -> None:
    extractor, _ = _load_archive_extractor()
    archive = _make_spa_archive(tmp_path, compression=compression)
    destination = tmp_path / "extracted"
    destination.mkdir()

    extractor(archive, destination)

    assert (destination / "index.html").is_file()
    assert (destination / "assets" / "index-abc123.js").is_file()


@pytest.mark.parametrize("compression", ["xz", "gz"])
def test_app_extractor_rejects_oversize_expansion_before_writing(
    tmp_path: Path, compression: str
) -> None:
    extractor, module = _load_archive_extractor()
    archive = tmp_path / f"web-ui.tar.{compression}"
    payload = b"x" * (module.MAX_MEMBER_BYTES + 1)
    info = tarfile.TarInfo("assets/bomb.js")
    info.size = len(payload)
    with tarfile.open(archive, f"w:{compression}") as tar:
        tar.addfile(info, io.BytesIO(payload))
    destination = tmp_path / "extracted"
    destination.mkdir()

    with pytest.raises(ValueError, match="10 MB limit"):
        extractor(archive, destination)
    assert not any(destination.iterdir())


def test_app_extractor_rejects_aggregate_expansion_before_writing(tmp_path: Path) -> None:
    extractor, module = _load_archive_extractor()
    archive = tmp_path / "web-ui.tar.gz"
    member_bytes = 1024 * 1024
    member_count = module.MAX_EXTRACTED_BYTES // member_bytes + 1
    with tarfile.open(archive, "w:gz") as tar:
        for index in range(member_count):
            info = tarfile.TarInfo(f"assets/chunk-{index}.js")
            info.size = member_bytes
            tar.addfile(info, io.BytesIO(b"x" * member_bytes))
    destination = tmp_path / "extracted"
    destination.mkdir()

    with pytest.raises(ValueError, match="web UI size limit"):
        extractor(archive, destination)
    assert not any(destination.iterdir())


@pytest.mark.parametrize("compression", ["xz", "gz"])
def test_app_extractor_rejects_too_many_members_before_writing(
    tmp_path: Path, compression: str
) -> None:
    extractor, module = _load_archive_extractor()
    archive = tmp_path / f"web-ui.tar.{compression}"
    with tarfile.open(archive, f"w:{compression}") as tar:
        for index in range(module.MAX_MEMBERS + 1):
            tar.addfile(tarfile.TarInfo(f"assets/chunk-{index}.js"))
    destination = tmp_path / "extracted"
    destination.mkdir()

    with pytest.raises(ValueError, match="too many members"):
        extractor(archive, destination)
    assert not any(destination.iterdir())


@pytest.mark.parametrize("compression", ["xz", "gz"])
def test_app_extractor_rejects_traversal(tmp_path: Path, compression: str) -> None:
    extractor, _ = _load_archive_extractor()
    archive = tmp_path / f"web-ui.tar.{compression}"
    info = tarfile.TarInfo("../escaped.js")
    info.size = 1
    with tarfile.open(archive, f"w:{compression}") as tar:
        tar.addfile(info, io.BytesIO(b"x"))
    destination = tmp_path / "extracted"
    destination.mkdir()

    with pytest.raises(tarfile.FilterError):
        extractor(archive, destination)
    assert not (tmp_path / "escaped.js").exists()


def _damaged_archive(root: Path, compression: str, damage: str) -> Path:
    """An SPA archive whose compressed stream is cut short or has bytes flipped.

    The asset is incompressible, so the damage lands in its data rather than
    in the few bytes repeated content would compress to.
    """
    archive = root / f"web-ui.tar.{compression}"
    with tarfile.open(archive, f"w:{compression}") as tar:
        for name, payload in (
            ("index.html", b"<html></html>"),
            ("assets/a.js", os.urandom(1 << 18)),
        ):
            info = tarfile.TarInfo(name)
            info.size = len(payload)
            tar.addfile(info, io.BytesIO(payload))
    data = bytearray(archive.read_bytes())
    middle = len(data) // 2
    if damage == "truncated":
        del data[middle:]
    else:
        data[middle : middle + 64] = bytes(byte ^ 0xFF for byte in data[middle : middle + 64])
    archive.write_bytes(bytes(data))
    return archive


_DAMAGES = ("truncated", "flipped")


@pytest.mark.parametrize("damage", _DAMAGES)
@pytest.mark.parametrize("compression", ["xz", "gz"])
def test_app_extractor_reports_a_damaged_stream_as_invalid(
    tmp_path: Path, compression: str, damage: str
) -> None:
    extractor, _ = _load_archive_extractor()
    archive = _damaged_archive(tmp_path, compression, damage)
    destination = tmp_path / "extracted"
    destination.mkdir()

    with pytest.raises(ValueError, match="damaged web UI archive"):
        extractor(archive, destination)


def _load_prepare_web_ui(app_dir: Path) -> tuple[object, dict[str, object]]:
    """Load ``_prepare_web_ui`` alone: importing app.py would start the app."""
    tree = ast.parse(_APP_PY.read_text())
    [function] = [
        node
        for node in tree.body
        if isinstance(node, ast.FunctionDef) and node.name == "_prepare_web_ui"
    ]
    extractor, _ = _load_archive_extractor()
    namespace: dict[str, object] = {
        "__file__": str(app_dir / "app.py"),
        "os": os,
        "_Path": Path,
        "logger": logging.getLogger("test-prepare-web-ui"),
        "_extract_web_ui_archive": extractor,
    }
    exec(compile(ast.Module([function], []), str(_APP_PY), "exec"), namespace)
    return namespace["_prepare_web_ui"], namespace


@pytest.mark.parametrize("compression", ["xz", "gz"])
def test_app_serves_an_extracted_archive(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, compression: str
) -> None:
    _make_spa_archive(tmp_path, compression=compression)
    monkeypatch.delenv("OMNIGENT_WEB_UI_DIST", raising=False)
    prepare, _ = _load_prepare_web_ui(tmp_path)

    prepare()  # type: ignore[operator]

    served = Path(os.environ["OMNIGENT_WEB_UI_DIST"])
    assert (served / "assets" / "index-abc123.js").is_file()
    shutil.rmtree(served)


@pytest.mark.parametrize("damage", _DAMAGES)
@pytest.mark.parametrize("compression", ["xz", "gz"])
def test_app_falls_back_to_packaged_assets_on_a_damaged_archive(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, compression: str, damage: str
) -> None:
    """Startup goes on without the SPA archive and leaves no extraction dir behind."""
    _damaged_archive(tmp_path, compression, damage)
    extraction = tmp_path / "extraction"
    monkeypatch.setattr(tempfile, "mkdtemp", lambda prefix: str(extraction.mkdir() or extraction))
    monkeypatch.delenv("OMNIGENT_WEB_UI_DIST", raising=False)
    prepare, _ = _load_prepare_web_ui(tmp_path)

    prepare()  # type: ignore[operator]

    assert "OMNIGENT_WEB_UI_DIST" not in os.environ
    assert not extraction.exists()


def test_app_extractor_rejects_an_unknown_archive_type(tmp_path: Path) -> None:
    """Only the two names a deploy stages are read; nothing is guessed from content."""
    extractor, _ = _load_archive_extractor()
    archive = tmp_path / "web-ui.tar.bz2"
    with tarfile.open(archive, "w:bz2") as tar:
        tar.addfile(tarfile.TarInfo("index.html"))
    destination = tmp_path / "extracted"
    destination.mkdir()

    with pytest.raises(ValueError, match="unsupported web UI archive"):
        extractor(archive, destination)
    assert not any(destination.iterdir())


def test_build_sh_archives_spa_out_of_the_wheel() -> None:
    source = _BUILD_SH.read_text()
    assert 'tar -cJf "${REPO_ROOT}/dist/web-ui.tar.xz"' in source
    # The archive has to be created while the SPA build is in scope, before uv build.
    assert source.index("EXTERNALIZE_WEB_UI") < source.index("uv build --wheel --out-dir dist/ .")


def test_build_sh_opts_the_backend_out_of_rebuilding_the_spa() -> None:
    """setup.py rebuilds the SPA into the package when the bundle is missing.

    Without the opt-out it puts the assets straight back into the wheel, undoing
    the archive, so the externalization has to happen before any wheel build.
    """
    source = _BUILD_SH.read_text()
    assert "export OMNIGENT_SKIP_WEB_UI=true" in source
    assert source.index("export OMNIGENT_SKIP_WEB_UI=true") < source.index(
        "uv build --wheel --out-dir dist/ sdks/python-client/"
    )


def test_build_sh_archives_the_spa_and_opts_out_when_run_for_real(tmp_path: Path) -> None:
    """Execute the real script with fake ``pnpm``/``uv`` and check both effects.

    Text assertions cannot show that the archive and the opt-out happen
    together on the full-UI path, which is the whole invariant: the SPA ends up
    outside the wheel *and* the wheel hook does not put it back.
    """
    repo = tmp_path / "repo"
    script = repo / "deploy" / "databricks" / "build.sh"
    script.parent.mkdir(parents=True)
    shutil.copyfile(_BUILD_SH, script)

    command_log = tmp_path / "commands.log"
    fake_bin = tmp_path / "bin"
    fake_bin.mkdir()
    # `pnpm --filter web run build` is what produces the SPA bundle.
    _write_executable(
        fake_bin / "pnpm",
        "#!/usr/bin/env bash\n"
        'printf "pnpm|%s\\n" "$*" >> "$COMMAND_LOG"\n'
        'if [[ "$*" == *"run build"* ]]; then\n'
        "  mkdir -p omnigent/server/static/web-ui/assets\n"
        '  echo "<html></html>" > omnigent/server/static/web-ui/index.html\n'
        '  echo "chunk" > omnigent/server/static/web-ui/assets/index-abc.js\n'
        "fi\n",
    )
    _write_executable(
        fake_bin / "uv",
        "#!/usr/bin/env bash\n"
        'printf "uv|%s|%s\\n" "${OMNIGENT_SKIP_WEB_UI-<unset>}" "$*" >> "$COMMAND_LOG"\n'
        "mkdir -p dist\n"
        "touch dist/fake.whl\n",
    )

    env = os.environ.copy()
    env.update(
        {
            "COMMAND_LOG": str(command_log),
            "PATH": f"{fake_bin}{os.pathsep}{env['PATH']}",
            "EXTERNALIZE_WEB_UI": "1",
        }
    )
    env.pop("OMNIGENT_SKIP_WEB_UI", None)
    env.pop("SKIP_WEB_UI", None)

    subprocess.run(["bash", str(script)], cwd=repo, env=env, check=True)

    # The SPA moved out of the package tree into one archive.
    archive = repo / "dist" / "web-ui.tar.xz"
    assert archive.is_file()
    with tarfile.open(archive, "r:xz") as tar:
        names = {name.lstrip("./") for name in tar.getnames()}
        assert {"assets/index-abc.js", "index.html"} <= names
    assert not (repo / "omnigent" / "server" / "static" / "web-ui").exists()

    # And every wheel build saw the opt-out, so setup.py cannot rebuild it back in.
    uv_calls = [line for line in command_log.read_text().splitlines() if line.startswith("uv|")]
    assert len(uv_calls) == 3
    assert all(call.split("|", 2)[1] == "true" for call in uv_calls), uv_calls


def test_build_sh_uses_a_fixed_archive_destination() -> None:
    """The archive path is fixed, so no caller-controlled path is destructive."""
    source = _BUILD_SH.read_text()
    assert "dist/web-ui.tar.xz" in source
    assert 'rm -rf "${REPO_ROOT}/dist/web-ui" "${REPO_ROOT}/dist/web-ui.tar.xz"' in source
    assert "WEB_UI_OUT_NAME" not in source


def test_build_sh_leaves_the_spa_in_the_wheel_without_externalize(tmp_path: Path) -> None:
    """Externalization is opt-in: an ordinary build is unchanged.

    Without ``EXTERNALIZE_WEB_UI`` the SPA stays in the package tree and the
    wheel hook is not opted out, so a plain ``build.sh`` behaves as on main.
    """
    repo = tmp_path / "repo"
    script = repo / "deploy" / "databricks" / "build.sh"
    script.parent.mkdir(parents=True)
    shutil.copyfile(_BUILD_SH, script)

    command_log = tmp_path / "commands.log"
    fake_bin = tmp_path / "bin"
    fake_bin.mkdir()
    _write_executable(
        fake_bin / "pnpm",
        "#!/usr/bin/env bash\n"
        'if [[ "$*" == *"run build"* ]]; then\n'
        "  mkdir -p omnigent/server/static/web-ui\n"
        '  echo "<html></html>" > omnigent/server/static/web-ui/index.html\n'
        "fi\n",
    )
    _write_executable(
        fake_bin / "uv",
        "#!/usr/bin/env bash\n"
        'printf "uv|%s\\n" "${OMNIGENT_SKIP_WEB_UI-<unset>}" >> "$COMMAND_LOG"\n'
        "mkdir -p dist\n"
        "touch dist/fake.whl\n",
    )

    env = os.environ.copy()
    env.update({"COMMAND_LOG": str(command_log), "PATH": f"{fake_bin}{os.pathsep}{env['PATH']}"})
    env.pop("OMNIGENT_SKIP_WEB_UI", None)
    env.pop("SKIP_WEB_UI", None)
    env.pop("EXTERNALIZE_WEB_UI", None)

    subprocess.run(["bash", str(script)], cwd=repo, env=env, check=True)

    assert (repo / "omnigent" / "server" / "static" / "web-ui" / "index.html").is_file()
    uv_calls = [line for line in command_log.read_text().splitlines() if line.startswith("uv|")]
    assert uv_calls == ["uv|<unset>"] * 3, uv_calls


def _write_executable(path: Path, content: str) -> None:
    path.write_text(content)
    path.chmod(0o755)


def test_setup_py_honours_the_web_ui_opt_out() -> None:
    """The opt-out build.sh relies on must keep working."""
    source = (_ROOT / "setup.py").read_text()
    assert 'os.environ.get("OMNIGENT_SKIP_WEB_UI") == "true"' in source


def test_build_wheels_requests_the_spa_archive_outside_the_wheel(
    deploy_mod: ModuleType, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    captured: dict[str, str] = {}

    def fake_run(cmd: list[str], **kwargs: object) -> None:
        captured.update(kwargs["env"])  # type: ignore[arg-type]
        (tmp_path / "dist").mkdir(exist_ok=True)
        (tmp_path / "dist" / "omnigent-1.0-py3-none-any.whl").write_bytes(b"w")

    monkeypatch.setattr(deploy_mod, "_repo_root", lambda: tmp_path)
    monkeypatch.setattr(deploy_mod.subprocess, "run", fake_run)

    deploy_mod._build_wheels(skip_web_ui=False)
    assert captured["EXTERNALIZE_WEB_UI"] == "1"
    assert "SKIP_WEB_UI" not in captured

    captured.clear()
    deploy_mod._build_wheels(skip_web_ui=True)
    assert captured["SKIP_WEB_UI"] == "1"
    assert "EXTERNALIZE_WEB_UI" not in captured


def test_build_wheels_mode_ignores_the_ambient_environment(
    deploy_mod: ModuleType, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """The flag decides the build mode, not whatever the caller exported.

    An ambient ``SKIP_WEB_UI=1`` left over from an earlier API-only build would
    otherwise be inherited through ``os.environ.copy()`` and make ``build.sh``
    skip the SPA for a deploy that explicitly asked to include it. The mirror
    case matters too: a stale ``EXTERNALIZE_WEB_UI`` must not make an API-only
    build try to package a bundle that was never built.
    """
    captured: dict[str, str] = {}

    def fake_run(cmd: list[str], **kwargs: object) -> None:
        captured.update(kwargs["env"])  # type: ignore[arg-type]
        (tmp_path / "dist").mkdir(exist_ok=True)
        (tmp_path / "dist" / "omnigent-1.0-py3-none-any.whl").write_bytes(b"w")

    monkeypatch.setattr(deploy_mod, "_repo_root", lambda: tmp_path)
    monkeypatch.setattr(deploy_mod.subprocess, "run", fake_run)

    monkeypatch.setenv("SKIP_WEB_UI", "1")
    monkeypatch.setenv("EXTERNALIZE_WEB_UI", "stale")

    deploy_mod._build_wheels(skip_web_ui=False)
    assert "SKIP_WEB_UI" not in captured
    assert captured["EXTERNALIZE_WEB_UI"] == "1"

    captured.clear()
    deploy_mod._build_wheels(skip_web_ui=True)
    assert captured["SKIP_WEB_UI"] == "1"
    assert "EXTERNALIZE_WEB_UI" not in captured


def test_stage_web_ui_copies_archive(
    deploy_mod: ModuleType, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    dist = tmp_path / "dist"
    dist.mkdir()
    archive = _make_spa_archive(dist)
    src = tmp_path / "deploy" / "databricks" / "src"
    src.mkdir(parents=True)
    monkeypatch.setattr(deploy_mod, "_repo_root", lambda: tmp_path)
    monkeypatch.setattr(deploy_mod, "_src_dir", lambda: src)

    staged = deploy_mod._stage_web_ui(skip_web_ui=False)

    assert staged == src / "web-ui.tar.xz"
    assert staged is not None and staged.read_bytes() == archive.read_bytes()


def test_stage_web_ui_replaces_a_stale_loose_copy(
    deploy_mod: ModuleType, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """A prior loose deployment must not leave orphaned chunks behind."""
    dist = tmp_path / "dist"
    dist.mkdir()
    archive = _make_spa_archive(dist)
    src = tmp_path / "src"
    (src / "web-ui" / "assets").mkdir(parents=True)
    (src / "web-ui" / "assets" / "index-STALE.js").write_text("old")
    monkeypatch.setattr(deploy_mod, "_repo_root", lambda: tmp_path)
    monkeypatch.setattr(deploy_mod, "_src_dir", lambda: src)

    deploy_mod._stage_web_ui(skip_web_ui=False)

    assert not (src / "web-ui").exists()
    assert (src / "web-ui.tar.xz").read_bytes() == archive.read_bytes()


def test_stage_web_ui_replaces_an_earlier_gzip_archive(
    deploy_mod: ModuleType, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Only the new archive ships: app.py would otherwise serve whichever it finds first."""
    dist = tmp_path / "dist"
    dist.mkdir()
    archive = _make_spa_archive(dist)
    src = tmp_path / "src"
    src.mkdir()
    (src / "web-ui.tar.gz").write_bytes(b"stale")
    monkeypatch.setattr(deploy_mod, "_repo_root", lambda: tmp_path)
    monkeypatch.setattr(deploy_mod, "_src_dir", lambda: src)

    deploy_mod._stage_web_ui(skip_web_ui=False)

    assert not (src / "web-ui.tar.gz").exists()
    assert (src / "web-ui.tar.xz").read_bytes() == archive.read_bytes()


def test_stage_web_ui_ships_an_earlier_gzip_build(
    deploy_mod: ModuleType, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """--skip-build over a build from before xz still ships its SPA, and size-checks it."""
    dist = tmp_path / "dist"
    dist.mkdir()
    archive = _make_spa_archive(dist, compression="gz")
    src = tmp_path / "src"
    src.mkdir()
    (src / "web-ui.tar.xz").write_bytes(b"stale")
    monkeypatch.setattr(deploy_mod, "_repo_root", lambda: tmp_path)
    monkeypatch.setattr(deploy_mod, "_src_dir", lambda: src)

    staged = deploy_mod._stage_web_ui(skip_web_ui=False)

    assert staged == src / "web-ui.tar.gz"
    assert staged.read_bytes() == archive.read_bytes()
    assert not (src / "web-ui.tar.xz").exists()
    with staged.open("r+b") as handle:
        handle.truncate(deploy_mod._WORKSPACE_FILE_LIMIT_BYTES + 1)
    with pytest.raises(SystemExit, match=r"web-ui\.tar\.gz"):
        deploy_mod._assert_app_files_under_limit()


def test_stage_web_ui_prefers_the_xz_build(
    deploy_mod: ModuleType, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "web-ui.tar.gz").write_bytes(b"older build")
    archive = _make_spa_archive(dist)
    src = tmp_path / "src"
    src.mkdir()
    monkeypatch.setattr(deploy_mod, "_repo_root", lambda: tmp_path)
    monkeypatch.setattr(deploy_mod, "_src_dir", lambda: src)

    assert deploy_mod._stage_web_ui(skip_web_ui=False) == src / "web-ui.tar.xz"
    assert (src / "web-ui.tar.xz").read_bytes() == archive.read_bytes()
    assert not (src / "web-ui.tar.gz").exists()


def test_stage_web_ui_skip_web_ui_clears_assets(
    deploy_mod: ModuleType, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """An API-only deploy must not leave a previous SPA behind."""
    src = tmp_path / "src"
    src.mkdir()
    _make_spa_archive(tmp_path / "dist")
    (src / "web-ui").mkdir()
    (src / "web-ui.tar.xz").write_bytes(b"stale")
    (src / "web-ui.tar.gz").write_bytes(b"stale")
    monkeypatch.setattr(deploy_mod, "_repo_root", lambda: tmp_path)
    monkeypatch.setattr(deploy_mod, "_src_dir", lambda: src)

    # Even if --skip-build leaves an old archive in dist/, API-only staging
    # must clear both forms from the app source and not copy it back.
    assert deploy_mod._dist_web_ui_archive() == tmp_path / "dist" / "web-ui.tar.xz"
    deploy_mod._stage_web_ui(skip_web_ui=True)

    assert not (src / "web-ui").exists()
    assert not (src / "web-ui.tar.xz").exists()
    assert not (src / "web-ui.tar.gz").exists()


def test_stage_web_ui_requires_a_build(
    deploy_mod: ModuleType, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    (tmp_path / "dist").mkdir()
    src = tmp_path / "src"
    src.mkdir()
    monkeypatch.setattr(deploy_mod, "_repo_root", lambda: tmp_path)
    monkeypatch.setattr(deploy_mod, "_src_dir", lambda: src)

    assert deploy_mod._stage_web_ui(skip_web_ui=False) is None


def test_oversize_archive_fails_before_upload(
    deploy_mod: ModuleType, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """The uploaded archive itself must stay under the Workspace file cap."""
    dist = tmp_path / "dist"
    dist.mkdir()
    archive = _make_spa_archive(dist, asset_bytes=deploy_mod._WORKSPACE_FILE_LIMIT_BYTES + 1)
    # Repeated bytes compress too well; append incompressible bytes to make the
    # uploaded archive exceed the cap, which is the relevant Workspace check.
    with archive.open("ab") as handle:
        handle.write(os.urandom(deploy_mod._WORKSPACE_FILE_LIMIT_BYTES))
    src = tmp_path / "src"
    src.mkdir()
    monkeypatch.setattr(deploy_mod, "_repo_root", lambda: tmp_path)
    monkeypatch.setattr(deploy_mod, "_src_dir", lambda: src)

    deploy_mod._stage_web_ui(skip_web_ui=False)
    with pytest.raises(SystemExit, match="exceed the Databricks Apps 10 MB"):
        deploy_mod._assert_app_files_under_limit()
    assert not (src / "web-ui").exists()


def test_file_cap_is_checked_as_decimal_megabytes(
    deploy_mod: ModuleType, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """The Apps docs say 10 MB without saying which MB, so 10,000,000 bytes is the cap."""
    assert deploy_mod._WORKSPACE_FILE_LIMIT_BYTES == 10_000_000
    src = tmp_path / "src"
    src.mkdir()
    monkeypatch.setattr(deploy_mod, "_src_dir", lambda: src)
    archive = src / "web-ui.tar.xz"
    with archive.open("wb") as handle:
        handle.truncate(10_000_000)
    deploy_mod._assert_app_files_under_limit()

    # Under 10 MiB but over 10,000,000 bytes, like a gzip SPA archive can be.
    with archive.open("r+b") as handle:
        handle.truncate(10_000_001)
    with pytest.raises(SystemExit, match=r"web-ui\.tar\.xz"):
        deploy_mod._assert_app_files_under_limit()
