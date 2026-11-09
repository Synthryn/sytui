import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { findBrokenLinks, findBrokenNav, runDocsChecks } from "./check-docs.mjs";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "sytui-docs-check-"));
  const docsDir = join(root, "docs");
  mkdirSync(docsDir);
  writeFileSync(
    join(docsDir, "index.md"),
    "# Home\n\n[Guide](guide.md)\n\n~~~md\n[Ignored](absent.md)\n~~~\n",
  );
  writeFileSync(join(docsDir, "guide.md"), "# Guide\n");
  writeFileSync(
    join(root, "zensical.toml"),
    '[project]\ndocs_dir = "docs"\nsite_dir = "site"\nnav = [{ "Home" = "index.md" }]\n',
  );
  return { root, docsDir };
}

function pinnedDocsSpawn(root, calls) {
  return (command, args) => {
    calls.push([command, args]);
    if (args[0] === "--version") return { status: 0, stdout: "0.0.59\n" };
    if (args[0] === "build") {
      mkdirSync(join(root, "site"));
      writeFileSync(join(root, "site/index.html"), "ok");
    }
    return { status: 0 };
  };
}

void test("reports missing local markdown targets with source locations", () => {
  const { root, docsDir } = fixture();
  try {
    writeFileSync(join(docsDir, "guide.md"), "# Guide\n\n[Missing](absent.md)\n");
    assert.deepEqual(findBrokenLinks({ root, docsDir }), [
      { document: "docs/guide.md", line: 3, target: "absent.md" },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("rejects local links that escape the publishable docs root", () => {
  const { root, docsDir } = fixture();
  try {
    writeFileSync(join(docsDir, "guide.md"), "# Guide\n\n[Outside](../README.md)\n");
    assert.deepEqual(findBrokenLinks({ root, docsDir }), [
      { document: "docs/guide.md", line: 3, target: "../README.md" },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("reports missing navigation pages", () => {
  const { root, docsDir } = fixture();
  try {
    writeFileSync(
      join(root, "zensical.toml"),
      '[project]\ndocs_dir = "docs"\nnav = [{ "Missing" = "absent.md" }]\n',
    );
    assert.deepEqual(findBrokenNav({ root, docsDir, configFile: join(root, "zensical.toml") }), [
      { document: "zensical.toml", line: 3, target: "absent.md" },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("runs the pinned clean strict build and existing docs contract", () => {
  const { root, docsDir } = fixture();
  try {
    const calls = [];
    const status = runDocsChecks({
      root,
      environment: {},
      zensical: "zensical",
      spawn: pinnedDocsSpawn(root, calls),
    });
    assert.equal(status, 0);
    assert.deepEqual(calls, [
      ["zensical", ["--version"]],
      ["zensical", ["build", "--clean", "--strict", "--config-file", join(root, "zensical.toml")]],
      [
        process.execPath,
        [
          "--test",
          "scripts/check/check-docs.test.mjs",
          "scripts/check/docs-cookbook.test.mjs",
          "scripts/legacy/tailwind-compatibility-docs.test.mjs",
          "docs/site-contract.test.mjs",
          "packages/sytui/test/docs-contract.test.mjs",
        ],
      ],
    ]);
    assert.equal(findBrokenLinks({ root, docsDir }).length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("can omit the package contract already covered by the check job", () => {
  const { root } = fixture();
  try {
    const calls = [];
    const status = runDocsChecks({
      root,
      environment: {},
      zensical: "zensical",
      spawn: pinnedDocsSpawn(root, calls),
      skipPackageContract: true,
    });
    assert.equal(status, 0);
    assert.deepEqual(calls.at(-1), [
      process.execPath,
      [
        "--test",
        "scripts/check/check-docs.test.mjs",
        "scripts/check/docs-cookbook.test.mjs",
        "scripts/legacy/tailwind-compatibility-docs.test.mjs",
        "docs/site-contract.test.mjs",
      ],
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test("rejects unknown CLI arguments with usage text", () => {
  const result = spawnSync(
    process.execPath,
    [join(import.meta.dirname, "check-docs.mjs"), "--bogus"],
    {
      encoding: "utf8",
    },
  );
  assert.equal(result.status, 2);
  assert.match(result.stderr, /usage: check-docs\.mjs \[--skip-package-contract\]/u);
});
