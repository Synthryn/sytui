#!/usr/bin/env node
// Adds the section for the current version to CHANGELOG.md, from the commits since the last release
// tag. Before the first tag, the file is generated whole: cliff.toml holds the initial release text.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { currentVersion } from "../version.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const version = currentVersion(ROOT);
const released = execFileSync("git", ["tag", "--list", "v[0-9]*"], { cwd: ROOT, encoding: "utf8" });

function cliff(args) {
  execFileSync("git-cliff", [...args, "CHANGELOG.md"], {
    cwd: ROOT,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
}

if (released.trim() === "") {
  cliff(["--tag", `v${version}`, "--output"]);
} else if (readFileSync(join(ROOT, "CHANGELOG.md"), "utf8").includes(`## [${version}]`)) {
  console.log(`changelog: CHANGELOG.md already has ${version}`);
} else {
  cliff(["--unreleased", "--tag", `v${version}`, "--prepend"]);
}
