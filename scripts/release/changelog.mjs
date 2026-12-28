#!/usr/bin/env node
// Writes the section for the current version into CHANGELOG.md. A written "Unreleased" section
// becomes that section; without one, git-cliff writes it from the commits since the last release
// tag. Before the first tag, git-cliff writes the file whole: cliff.toml holds the release text.

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { currentVersion } from "../version.mjs";

const ROOT = resolve(import.meta.dirname, "../..");

/** `changelog` with its written "Unreleased" notes headed as `version`; null if it has none. */
export function releaseWritten(changelog, version, date) {
  const heading = /^## \[?Unreleased\]?.*$/mu.exec(changelog);
  if (heading === null) return null;
  const rest = changelog.slice(heading.index + heading[0].length);
  if (rest.split(/^## /mu, 1)[0].trim() === "") return null;
  return `${changelog.slice(0, heading.index)}## [${version}] - ${date}${rest}`;
}

function main() {
  const version = currentVersion(ROOT);
  const path = join(ROOT, "CHANGELOG.md");
  const changelog = readFileSync(path, "utf8");
  if (changelog.includes(`## [${version}]`)) {
    console.log(`changelog: CHANGELOG.md already has ${version}`);
    return;
  }
  const written = releaseWritten(changelog, version, new Date().toISOString().slice(0, 10));
  if (written !== null) {
    writeFileSync(path, written);
    return;
  }
  const tags = execFileSync("git", ["tag", "--list", "v[0-9]*"], { cwd: ROOT, encoding: "utf8" });
  const args =
    tags.trim() === ""
      ? ["--tag", `v${version}`, "--output"]
      : ["--unreleased", "--tag", `v${version}`, "--prepend"];
  execFileSync("git-cliff", [...args, "CHANGELOG.md"], {
    cwd: ROOT,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
