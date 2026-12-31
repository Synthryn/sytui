import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createPackagedClosure } from "../release/packaged-closure.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function runGit(root, args) {
  return execFileSync("git", args, {
    cwd: root,
    // A developer's signing or hook settings must not reach the fixture commit.
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function writePackage(root, directory, name) {
  const path = join(root, directory);
  mkdirSync(path, { recursive: true });
  writeFileSync(
    join(path, "package.json"),
    `${JSON.stringify({ name, version: "1.0.0", type: "module", files: ["index.js"] }, null, 2)}\n`,
  );
  writeFileSync(join(path, "index.js"), "export const fixture = true;\n");
}

void test("cleans only root packaged-closure and allows it to be regenerated", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-clean-"));
  const closureDirectory = join(root, "dist", "packaged-closure");
  const unrelatedOutput = join(root, "dist", "keep.txt");
  try {
    writePackage(root, "packages/fixture-package", "@fixture/package");
    writePackage(root, "showcase", "@synthryn/sytui-showcase");
    writeFileSync(join(root, ".gitignore"), "/dist/\n");
    mkdirSync(join(root, "scripts/build"), { recursive: true });
    copyFileSync(
      join(repositoryRoot, "scripts/build/clean.mjs"),
      join(root, "scripts/build/clean.mjs"),
    );
    runGit(root, ["init", "--quiet"]);
    runGit(root, ["config", "user.name", "SyTUI Test"]);
    runGit(root, ["config", "user.email", "test@example.invalid"]);
    runGit(root, ["add", ".gitignore", "scripts", "packages", "showcase"]);
    runGit(root, ["commit", "--quiet", "-m", "fixture"]);

    mkdirSync(closureDirectory, { recursive: true });
    writeFileSync(join(closureDirectory, "stale.txt"), "stale\n");
    writeFileSync(unrelatedOutput, "keep\n");
    execFileSync(process.execPath, [join(root, "scripts/build/clean.mjs")], {
      cwd: root,
      stdio: ["ignore", "pipe", "pipe"],
    });

    assert.equal(existsSync(closureDirectory), false);
    assert.equal(readFileSync(unrelatedOutput, "utf8"), "keep\n");

    const closure = createPackagedClosure({ repositoryRoot: root });
    assert.equal(closure.directory, closureDirectory);
    assert.equal(closure.manifest.packages.length, 1);
    assert.equal(closure.manifest.showcase.length, 1);
    assert.equal(readFileSync(unrelatedOutput, "utf8"), "keep\n");

    const manifestPath = join(closureDirectory, "manifest.json");
    const manifestBeforeRefusal = readFileSync(manifestPath);
    assert.throws(
      () => createPackagedClosure({ repositoryRoot: root }),
      /packaged closure output is not empty/u,
    );
    assert.deepEqual(readFileSync(manifestPath), manifestBeforeRefusal);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
