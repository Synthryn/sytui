import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  PYTHON_BINDING_PREFLIGHT,
  pythonBindingPreflightReason,
} from "./cross-language-python-preflight.mjs";

const python = process.platform === "win32" ? "python" : "python3";

await test("classifies an executable with no SyTUI binding as unavailable", () => {
  assert.equal(
    pythonBindingPreflightReason("missing-native\n"),
    "Python native binding module is not installed",
  );
});

await test("classifies a native binding load failure as unavailable", () => {
  assert.equal(
    pythonBindingPreflightReason("load-failed\n"),
    "Python binding module could not be loaded",
  );
});

await test("requires both packages from the active environment", () => {
  assert.equal(
    pythonBindingPreflightReason("missing-reconciler\n"),
    "Python reconciler package is not installed",
  );
  assert.equal(
    pythonBindingPreflightReason("outside-environment\n"),
    "Python binding resolves outside the active environment site-packages",
  );
});

await test("rejects source-shadowed and editable package paths", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-python-preflight-"));
  const source = join(root, "source");
  const venv = join(root, "venv");
  try {
    for (const name of ["sytui", "sytui_reconciler"]) {
      const directory = join(source, name);
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, "__init__.py"), "", "utf8");
    }

    const shadowed = spawnSync(python, ["-c", PYTHON_BINDING_PREFLIGHT], {
      encoding: "utf8",
      env: { ...process.env, PYTHONNOUSERSITE: "1", PYTHONPATH: source },
    });
    assert.equal(shadowed.status, 0, shadowed.stderr);
    assert.equal(shadowed.stdout.trim(), "outside-environment");

    const created = spawnSync(python, ["-m", "venv", "--without-pip", venv], {
      encoding: "utf8",
    });
    assert.equal(created.status, 0, created.stderr);
    const venvPython = join(
      venv,
      process.platform === "win32" ? "Scripts/python.exe" : "bin/python",
    );
    const located = spawnSync(venvPython, ["-c", "import site; print(site.getsitepackages()[0])"], {
      encoding: "utf8",
    });
    assert.equal(located.status, 0, located.stderr);
    writeFileSync(join(located.stdout.trim(), "sytui-editable.pth"), source + "\n", "utf8");
    const editable = spawnSync(venvPython, ["-c", PYTHON_BINDING_PREFLIGHT], {
      encoding: "utf8",
      env: { ...process.env, PYTHONNOUSERSITE: "1", PYTHONPATH: "" },
    });
    assert.equal(editable.status, 0, editable.stderr);
    assert.equal(editable.stdout.trim(), "outside-environment");
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
