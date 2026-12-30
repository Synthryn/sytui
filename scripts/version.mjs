#!/usr/bin/env node
// The one lockstep version of this repository.
//
//   version.mjs current          print it
//   version.mjs check [vX.Y.Z]   fail if any manifest differs (or differs from the given tag)
//   version.mjs next             print today's nightly version
//   version.mjs set <version>    write it everywhere

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { canonicalJson } from "./lib/canonical-json.mjs";
import { renderNativeNotice } from "../packages/sytui/scripts/native-provenance-inventory.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SEMVER =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u;
const RELEASE_TAG = /^v(\d+)\.(\d+)\.(\d+)(?:-alpha\.(\d+))?$/u;
const INVENTORY = "packages/sytui/native-dependency-inventory.json";

const tracked = (root, ...patterns) =>
  execFileSync("git", ["ls-files", "-z", "--", ...patterns], { cwd: root, encoding: "utf8" })
    .split("\0")
    .filter((path) => path !== "" && existsSync(join(root, path)));

const escape = (text) => text.replaceAll(/[.*+?^${}()|[\]\\/]/gu, "\\$&");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/**
 * Every place that carries the version, as `[path, pattern]`. Each pattern captures the text before
 * the version and matches the version itself as its second group.
 */
function versionSites(root) {
  const sites = [];
  const manifests = tracked(root, "package.json", "*/package.json");
  const names = manifests.map((path) => JSON.parse(readFileSync(join(root, path), "utf8")).name);
  const pins = new RegExp(`("(?:${names.map(escape).join("|")})": ")([^"]+)`, "gu");
  for (const path of manifests) {
    sites.push([path, /^( {2}"version": ")([^"]+)/gmu], [path, pins]);
  }
  for (const path of tracked(root, "Cargo.toml", "*/Cargo.toml")) {
    if (path === "Cargo.toml") {
      sites.push([path, /^(\[workspace\.package\]\nversion = ")([^"]+)/gmu]);
    }
    sites.push([path, /^(sytui-[\w-]+ = \{[^}\n]*?version = ")([^"]+)/gmu]);
  }
  // Workspace members are the lock entries without a `source`; the fuzz crate has its own version.
  for (const path of ["Cargo.lock", "fuzz/Cargo.lock"]) {
    sites.push([
      path,
      /^(name = "sytui-(?!fuzz")[\w-]+"\nversion = ")([^"]+)(?="\n(?!source = ))/gmu,
    ]);
  }
  sites.push([
    "pnpm-lock.yaml",
    new RegExp(`^( {6}'?(?:${names.map(escape).join("|")})'?:\\n {8}specifier: )([^\\n]+)`, "gmu"),
  ]);
  sites.push(
    ["packages/sytui/release-metadata.json", /("version": ")([^"]+)/gu],
    ["showcase/sytui.manifest.json", /("artifactVersion": ")([^"]+)/gu],
    ["packages/sytui/src/runtime/version.ts", /(VERSION = ")([^"]+)/gu],
  );
  return sites.filter(([path]) => existsSync(join(root, path)));
}

export function currentVersion(root = ROOT) {
  return JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
}

/** Returns one line per place that does not carry `expected`. */
export function versionMismatches(root = ROOT, expected = currentVersion(root)) {
  const mismatches = [];
  for (const [path, pattern] of versionSites(root)) {
    for (const [, , version] of readFileSync(join(root, path), "utf8").matchAll(pattern)) {
      if (version !== expected) mismatches.push(`${path}: ${version} is not ${expected}`);
    }
  }
  const lock = join(root, "Cargo.lock");
  if (existsSync(join(root, INVENTORY))) {
    const inventory = JSON.parse(readFileSync(join(root, INVENTORY), "utf8"));
    if (inventory.lockfileSha256 !== sha256(readFileSync(lock))) {
      mismatches.push(`${INVENTORY}: Cargo.lock digest is stale`);
    }
  }
  return mismatches;
}

export function setVersion(version, root = ROOT) {
  if (!SEMVER.test(version)) throw new Error(`not a SemVer version: ${version}`);
  for (const [path, pattern] of versionSites(root)) {
    const file = join(root, path);
    const text = readFileSync(file, "utf8");
    const next = text.replace(pattern, (_match, prefix) => `${prefix}${version}`);
    if (next !== text) writeFileSync(file, next);
  }
  // Workspace versions are part of Cargo.lock, whose digest the dependency inventory and the
  // notices record. The third-party set is unchanged, so no registry access is needed.
  if (!existsSync(join(root, INVENTORY))) return;
  const text = readFileSync(join(root, INVENTORY), "utf8");
  const { inventorySha256: _stale, ...inventory } = JSON.parse(text);
  const lockfileSha256 = sha256(readFileSync(join(root, "Cargo.lock")));
  // Rewriting an unchanged inventory would only undo the formatter's layout.
  if (inventory.lockfileSha256 === lockfileSha256) return;
  inventory.lockfileSha256 = lockfileSha256;
  inventory.inventorySha256 = sha256(canonicalJson(inventory));
  // Only the digests change, in place: the file keeps the formatter's layout.
  writeFileSync(
    join(root, INVENTORY),
    text.replaceAll(
      /("(lockfileSha256|inventorySha256)": ")[0-9a-f]{64}/gu,
      (_match, prefix, key) => `${prefix}${inventory[key]}`,
    ),
  );
  writeFileSync(join(root, "THIRD-PARTY-NOTICES"), renderNativeNotice(inventory));
}

/** The nightly version for `date` (UTC), derived from the newest release tag. */
export function nextVersion(tags, date = new Date()) {
  const releases = tags
    .map((tag) => RELEASE_TAG.exec(tag))
    .filter((match) => match !== null)
    .map(([, major, minor, patch, alpha]) => ({
      parts: [Number(major), Number(minor), Number(patch), alpha ? Number(alpha) : Infinity],
    }))
    .toSorted((left, right) => {
      const index = left.parts.findIndex((part, at) => part !== right.parts[at]);
      return index === -1 ? 0 : left.parts[index] - right.parts[index];
    });
  const day = date.toISOString().slice(0, 10).replaceAll("-", "");
  const last = releases.at(-1);
  if (last === undefined) return `0.1.0-alpha.0.next.${day}`;
  const [major, minor, patch, alpha] = last.parts;
  return alpha === Infinity
    ? `${major}.${minor}.${patch + 1}-next.${day}`
    : `${major}.${minor}.${patch}-alpha.${alpha}.next.${day}`;
}

const invokedPath =
  process.argv[1] === undefined ? undefined : pathToFileURL(resolve(process.argv[1])).href;
if (invokedPath === import.meta.url) {
  try {
    const [command, argument] = process.argv.slice(2);
    if (command === "current") {
      console.log(currentVersion());
    } else if (command === "next") {
      console.log(
        nextVersion(
          execFileSync("git", ["tag", "--list", "v*"], { cwd: ROOT, encoding: "utf8" }).split("\n"),
        ),
      );
    } else if (command === "set" && argument !== undefined) {
      setVersion(argument);
      console.log(`version: ${argument}`);
    } else if (command === "check") {
      const expected = argument?.replace(/^v/u, "") ?? currentVersion();
      const mismatches = versionMismatches(ROOT, expected);
      if (mismatches.length > 0) throw new Error(`\n${mismatches.join("\n")}`);
      console.log(`version: every manifest is ${expected}`);
    } else {
      throw new Error("usage: version.mjs current | check [tag] | next | set <version>");
    }
  } catch (error) {
    console.error(`version: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
