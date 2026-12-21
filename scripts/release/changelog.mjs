#!/usr/bin/env node
// Prepends the section for the current version to CHANGELOG.md, from the commits since the last
// release tag. The first release has no earlier tag, so its section is written by hand.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { currentVersion } from "../version.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const version = currentVersion(ROOT);
const released = execFileSync("git", ["tag", "--list", "v[0-9]*"], { cwd: ROOT, encoding: "utf8" });

if (readFileSync(join(ROOT, "CHANGELOG.md"), "utf8").includes(`## [${version}]`)) {
  console.log(`changelog: CHANGELOG.md already has ${version}`);
} else if (released.trim() === "") {
  throw new Error(`changelog: no earlier release tag; write the ${version} section by hand`);
} else {
  execFileSync("git-cliff", ["--unreleased", "--tag", `v${version}`, "--prepend", "CHANGELOG.md"], {
    cwd: ROOT,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
}
