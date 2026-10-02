#!/usr/bin/env python3

from __future__ import annotations

import hashlib
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path


ROOT = Path(__file__).resolve().parents[3]
MANIFEST = ROOT / "crates/sytui-pyo3/Cargo.toml"


def main() -> None:
    if sys.platform != "darwin":
        raise SystemExit("direct Cargo extension smoke requires macOS")

    build_env = os.environ.copy()
    for key in tuple(build_env):
        if key.startswith(("DYLD_", "PYO3_")) or (
            key.startswith("CARGO_TARGET_") and key.endswith("_RUSTFLAGS")
        ):
            build_env.pop(key)
    for key in ("CARGO_BUILD_TARGET", "CARGO_ENCODED_RUSTFLAGS", "PYTHONHOME", "PYTHONPATH"):
        build_env.pop(key, None)
    build_env.update(
        {
            "CARGO_BUILD_JOBS": "1",
            "CARGO_INCREMENTAL": "0",
            "CARGO_NET_OFFLINE": "true",
            "CARGO_TERM_COLOR": "never",
            "PYO3_BUILD_EXTENSION_MODULE": "1",
            "PYO3_PYTHON": sys.executable,
            "RUSTFLAGS": "-Dwarnings",
        }
    )

    with tempfile.TemporaryDirectory(prefix="sytui-pyo3-extension-") as temporary:
        temporary_path = Path(temporary)
        target = temporary_path / "target"
        site_packages = temporary_path / "site-packages"
        site_packages.mkdir()
        build_env["CARGO_TARGET_DIR"] = str(target)

        result = subprocess.run(
            ["cargo", "build", "--offline", "--locked", "--manifest-path", str(MANIFEST)],
            cwd=ROOT,
            env=build_env,
            check=False,
        )
        if result.returncode != 0:
            raise SystemExit(result.returncode)

        extension = site_packages / "sytui.abi3.so"
        shutil.copy2(target / "debug/libsytui.dylib", extension)
        print(f"extension_sha256={hashlib.sha256(extension.read_bytes()).hexdigest()}")

        python_env = os.environ.copy()
        for key in tuple(python_env):
            if key.startswith(("DYLD_", "PYO3_")):
                python_env.pop(key)
        for key in ("PYTHONHOME", "PYTHONPATH", "PYTHONUSERBASE"):
            python_env.pop(key, None)
        python_env.update(
            {
                "PYTHONNOUSERSITE": "1",
                "PYTHONDONTWRITEBYTECODE": "1",
                "PYTHONPATH": str(site_packages),
                "SYTUI_EXPECTED_EXTENSION": str(extension),
            }
        )
        smoke = """
import os
from pathlib import Path
import sytui

actual = Path(sytui.__file__).resolve()
expected = Path(os.environ["SYTUI_EXPECTED_EXTENSION"]).resolve()
if actual != expected:
    raise RuntimeError(f"imported {actual}, expected {expected}")
session = sytui.create_session()
session.close()
print(actual)
"""
        result = subprocess.run([sys.executable, "-c", smoke], cwd=ROOT, env=python_env, check=False)
        if result.returncode != 0:
            raise SystemExit(result.returncode)


if __name__ == "__main__":
    main()
