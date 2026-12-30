#!/usr/bin/env node
// Writes the section for the current version into CHANGELOG.md. A written "Unreleased" section
// becomes that section; without one, git-cliff writes it from the commits since the last release
// tag. Before the first tag, git-cliff writes the file whole: cliff.toml holds the release text.
//
//   changelog.mjs              write the section
//   changelog.mjs notes FILE   write the version's GitHub release notes to FILE: its section of
//                              CHANGELOG.md, or git-cliff's when there is none

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { currentVersion } from "../version.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
/** GitHub refuses a longer release body. */
export const RELEASE_BODY_LIMIT = 125_000;

/** `changelog` with its written "Unreleased" notes headed as `version`; null if it has none. */
export function releaseWritten(changelog, version, date) {
  const heading = /^## \[?Unreleased\]?.*$/mu.exec(changelog);
  if (heading === null) return null;
  const rest = changelog.slice(heading.index + heading[0].length);
  if (rest.split(/^## /mu, 1)[0].trim() === "") return null;
  return `${changelog.slice(0, heading.index)}## [${version}] - ${date}${rest}`;
}

/** The text under the heading of `version` in `changelog`; null if there is none. */
export function releaseSection(changelog, version) {
  const name = version.replaceAll(/[.+]/gu, "\\$&");
  const heading = new RegExp(`^## \\[?${name}(?![\\w.+-]).*$`, "mu").exec(changelog);
  if (heading === null) return null;
  const rest = changelog.slice(heading.index + heading[0].length);
  const section = rest.split(/^## /mu, 1)[0].trim();
  return section === "" ? null : section;
}

/** The notes of `version`, refused when too long to create the GitHub release with. */
export function releaseNotes(changelog, version, generate) {
  const notes = releaseSection(changelog, version) ?? generate();
  if (notes.length > RELEASE_BODY_LIMIT) {
    throw new Error(
      `the release notes of ${version} are ${notes.length} characters and GitHub accepts ` +
        `${RELEASE_BODY_LIMIT}; shorten its section of CHANGELOG.md`,
    );
  }
  return notes;
}

function cliff(args, options) {
  return execFileSync("git-cliff", args, {
    cwd: ROOT,
    shell: process.platform === "win32",
    ...options,
  });
}

function writeNotes(file) {
  const version = currentVersion(ROOT);
  const changelog = readFileSync(join(ROOT, "CHANGELOG.md"), "utf8");
  const notes = releaseNotes(changelog, version, () => {
    // A rehearsal has no tag yet: its commits are the unreleased ones.
    const tagged = execFileSync("git", ["tag", "--points-at", "HEAD", `v${version}`], {
      cwd: ROOT,
      encoding: "utf8",
    });
    const range = tagged.trim() === "" ? ["--unreleased", "--tag", `v${version}`] : ["--latest"];
    return cliff([...range, "--strip", "header"], {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    });
  });
  writeFileSync(file, `${notes}\n`);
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
  cliff([...args, "CHANGELOG.md"], { stdio: "inherit" });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, file] = process.argv.slice(2);
  if (command === undefined) main();
  else if (command === "notes" && file !== undefined) writeNotes(file);
  else throw new Error("usage: changelog.mjs [notes FILE]");
}
