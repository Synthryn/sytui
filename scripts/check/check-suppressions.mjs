#!/usr/bin/env node

// Suppression ratchet: counts type-check, lint and Rust-lint suppressions and fails when a
// count rises above scripts/check/suppression-baseline.json. The baseline only decreases:
// `--write` refuses to raise a number. Targets are zero everywhere.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const BASELINE_PATH = "scripts/check/suppression-baseline.json";
const SKIP_DIRECTORIES = new Set([".git", "node_modules", "target", "dist", ".plan"]);
// This script and its test spell the patterns out as data.
const SELF = new Set([
  "scripts/check/check-suppressions.mjs",
  "scripts/check/check-suppressions.test.mjs",
]);
const TS_FILE = /\.(?:[cm]?[jt]sx?)$/u;
const COMMENT_DIRECTIVE = (name) => new RegExp(`(?://|/\\*)\\s*${name}`, "u");
const TS_DIRECTIVES = {
  tsIgnore: COMMENT_DIRECTIVE("@ts-ignore"),
  tsExpectError: COMMENT_DIRECTIVE("@ts-expect-error"),
  tsNocheck: COMMENT_DIRECTIVE("@ts-nocheck"),
  lintDisable: COMMENT_DIRECTIVE("(?:oxlint|eslint)-disable"),
};
export const CATEGORIES = [...Object.keys(TS_DIRECTIVES), "rustAllow", "rustExpectWithoutReason"];

function* sourceFiles(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRECTORIES.has(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* sourceFiles(path);
    else if (TS_FILE.test(entry.name) || entry.name.endsWith(".rs")) yield path;
  }
}

/** Returns the text of every `expect(...)` attribute argument list in Rust source. */
function expectAttributeBodies(text) {
  const bodies = [];
  for (const match of text.matchAll(/#!?\[expect\(/gu)) {
    let depth = 1;
    let index = match.index + match[0].length;
    const start = index;
    let inString = false;
    for (; index < text.length && depth > 0; index += 1) {
      const char = text[index];
      if (inString) {
        if (char === "\\") index += 1;
        else if (char === '"') inString = false;
      } else if (char === '"') inString = true;
      else if (char === "(") depth += 1;
      else if (char === ")") depth -= 1;
    }
    bodies.push(text.slice(start, index));
  }
  return bodies;
}

export function countSuppressions(root) {
  const counts = Object.fromEntries(CATEGORIES.map((name) => [name, 0]));
  for (const path of sourceFiles(root)) {
    const rel = relative(root, path).split("\\").join("/");
    if (SELF.has(rel)) continue;
    const text = readFileSync(path, "utf8");
    if (path.endsWith(".rs")) {
      counts.rustAllow += text.match(/#!?\[allow\(/gu)?.length ?? 0;
      counts.rustExpectWithoutReason += expectAttributeBodies(text).filter(
        (body) => !/\breason\s*=/u.test(body),
      ).length;
      continue;
    }
    for (const line of text.split("\n")) {
      for (const [name, pattern] of Object.entries(TS_DIRECTIVES)) {
        if (pattern.test(line)) counts[name] += 1;
      }
    }
  }
  return counts;
}

export function risenCategories(counts, baseline) {
  return CATEGORIES.filter((name) => counts[name] > (baseline[name] ?? 0));
}

const invokedPath =
  process.argv[1] === undefined ? undefined : pathToFileURL(resolve(process.argv[1])).href;
if (invokedPath === import.meta.url) {
  const root = join(import.meta.dirname, "../..");
  const baseline = JSON.parse(readFileSync(join(root, BASELINE_PATH), "utf8"));
  const counts = countSuppressions(root);
  const risen = risenCategories(counts, baseline);
  if (process.argv.includes("--write")) {
    if (risen.length > 0) {
      process.stderr.write(`check-suppressions: refusing to raise ${risen.join(", ")}\n`);
      process.exit(1);
    }
    writeFileSync(join(root, BASELINE_PATH), `${JSON.stringify(counts, null, 2)}\n`);
    process.exit(0);
  }
  for (const name of risen) {
    process.stderr.write(
      `check-suppressions: ${name} is ${counts[name]} (baseline ${baseline[name] ?? 0})\n`,
    );
  }
  for (const name of CATEGORIES) {
    if (counts[name] < (baseline[name] ?? 0)) {
      process.stderr.write(
        `check-suppressions: ${name} fell to ${counts[name]}; run with --write to lower the baseline\n`,
      );
    }
  }
  process.exit(risen.length === 0 ? 0 : 1);
}
