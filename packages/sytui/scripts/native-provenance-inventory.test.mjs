import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import {
  assertNativeDependencyInventory,
  generateNativeDependencyInventory,
  nativeProducerTargets,
  renderNativeNotice,
} from "./native-provenance-inventory.mjs";

const REPOSITORY_ROOT = resolve(import.meta.dirname, "../../..");
const HOST_ROOT = join(REPOSITORY_ROOT, "packages/sytui-host-node");
const INVENTORY_PATH = join(HOST_ROOT, "native-dependency-inventory.json");
const NOTICE_PATH = join(REPOSITORY_ROOT, "THIRD-PARTY-NOTICES");
const UNICODE_LICENSE_PATH = join(REPOSITORY_ROOT, "spec/sytui/unicode/UNICODE-LICENSE.txt");

test("native notices enumerate the locked closure with exact per-crate files", () => {
  const inventory = JSON.parse(readFileSync(INVENTORY_PATH, "utf8"));
  const notice = readFileSync(NOTICE_PATH, "utf8");
  assert.equal(inventory.packageName, "@sytui/host-node");
  assert.equal(inventory.crate, "sytui-napi");
  for (const name of ["napi", "vte", "unicode-segmentation", "unicode-width"]) {
    const entry = inventory.packages.find((candidate) => candidate.name === name);
    assert.ok(entry, name);
    for (const file of entry.licenseFiles) {
      assert.match(notice, new RegExp(`#### ${file.path}`, "u"));
      assert.ok(notice.includes(file.text.trimEnd()), `${name}/${file.path}`);
    }
  }
  assert.doesNotMatch(notice, /\b(?:Pi|PyTUI)\b/u);
  assert.doesNotThrow(() => assertNativeDependencyInventory());
});

test("native notices retain the pinned Unicode line-break source and license", () => {
  const inventory = JSON.parse(readFileSync(INVENTORY_PATH, "utf8"));
  const notice = readFileSync(NOTICE_PATH, "utf8");
  const unicodeLicense = readFileSync(UNICODE_LICENSE_PATH, "utf8").trimEnd();
  assert.equal(notice, renderNativeNotice(inventory));
  assert.equal(readFileSync(join(HOST_ROOT, "THIRD-PARTY-NOTICES"), "utf8"), notice);
  assert.match(notice, /## Unicode 17\.0\.0 line-break data/u);
  assert.match(notice, /Copyright © 2025 Unicode®, Inc\./u);
  assert.match(
    notice,
    /Source: https:\/\/www\.unicode\.org\/Public\/17\.0\.0\/ucd\/LineBreak\.txt/u,
  );
  assert.match(
    notice,
    /Source SHA-256: e6a18fa91f8f6a6f8e534b1d3f128c21ada45bfe152eb6b1bcc5e15fd8ac92e6/u,
  );
  assert.ok(notice.includes(unicodeLicense));
});

test("native inventory excludes workspace and producer dev-only feature activation", () => {
  const inventory = JSON.parse(readFileSync(INVENTORY_PATH, "utf8"));
  assert.equal(inventory.packages.length, 98);
  const rustix = inventory.packages.find((candidate) => candidate.name === "rustix");
  assert.ok(rustix);
  assert.deepEqual(rustix.features, [
    "alloc",
    "fs",
    "process",
    "pty",
    "std",
    "stdio",
    "system",
    "termios",
    "time",
  ]);
  const napi = inventory.packages.find((candidate) => candidate.name === "napi");
  assert.ok(napi);
  assert.deepEqual(napi.features, ["napi1", "napi2", "napi3", "napi4"]);
  const windowsSys = inventory.packages.find((candidate) => candidate.name === "windows-sys");
  assert.ok(windowsSys);
  assert.deepEqual(windowsSys.features, [
    "default",
    "Win32",
    "Win32_Foundation",
    "Win32_Networking",
    "Win32_Networking_WinSock",
    "Win32_Security",
    "Win32_Storage",
    "Win32_Storage_FileSystem",
    "Win32_System",
    "Win32_System_Console",
    "Win32_System_Diagnostics",
    "Win32_System_Diagnostics_Debug",
  ]);
});

test("native producer targets reject empty and cargo-wide target selectors", () => {
  for (const target of ["", " ", "all", "best-effort", "x86_64/unknown-linux-gnu"]) {
    assert.throws(
      () => nativeProducerTargets({ cells: [{ target }] }),
      /native provenance artifact cell 0 has an invalid target/u,
      target,
    );
  }
  assert.throws(
    () => nativeProducerTargets({ cells: [] }),
    /native provenance artifact config targets are missing/u,
  );
});

test("native inventory rejects dependencies outside the crates.io source", () => {
  const fixture = mkdtempSync(join(tmpdir(), "sytui-provenance-source-inventory-"));
  const inventoryPath = join(fixture, "native-dependency-inventory.json");
  try {
    const inventory = JSON.parse(readFileSync(INVENTORY_PATH, "utf8"));
    const firstPackage = inventory.packages[0];
    assert.ok(firstPackage);
    firstPackage.source = "registry+https://example.invalid/index";
    writeFileSync(inventoryPath, JSON.stringify(inventory));
    assert.throws(
      () => assertNativeDependencyInventory({ inventoryPath, verifyLockedMetadata: false }),
      /malformed package metadata/u,
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

test("native inventory fetches locked sources in a clean Cargo home without changing the lockfile", () => {
  const lockfilePath = join(REPOSITORY_ROOT, "Cargo.lock");
  const lockfileBefore = readFileSync(lockfilePath);
  const expected = JSON.parse(readFileSync(INVENTORY_PATH, "utf8"));
  const generated = generateNativeDependencyInventory();
  assert.deepEqual(generated, expected);
  assert.deepEqual(readFileSync(lockfilePath), lockfileBefore);
});
