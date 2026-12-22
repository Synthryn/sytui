#!/usr/bin/env node

// Rejects bare TODO/FIXME/HACK/XXX markers in tracked first-party source. A marker must name an
// owner and a date: `TODO(name, YYYY-MM-DD): text`. Vendored Tailwind compatibility files are exempt.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|rs|mjs)$/u;
const EXEMPT = [/(?:^|\/)tailwind-compat[^/]*$/u, /(?:^|\/)check-todo-markers\.(?:test\.)?mjs$/u];
const MARKER = /\b(TODO|FIXME|HACK|XXX)\b(?!\([^),]+,\s*\d{4}-\d{2}-\d{2}\):)/gu;
// Only comment text counts: a marker inside a string literal is data.
const COMMENT = /(?:\/\/|\/\*|^\s*\*)(.*)$/u;

export function findBareMarkers(path, text) {
  const found = [];
  text.split("\n").forEach((line, index) => {
    const comment = COMMENT.exec(line)?.[1];
    if (comment === undefined) return;
    for (const match of comment.matchAll(MARKER)) {
      found.push({ path, line: index + 1, marker: match[1] });
    }
  });
  return found;
}

export function trackedSourceFiles(root) {
  return execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" })
    .split("\0")
    .filter((path) => SOURCE_FILE.test(path) && !EXEMPT.some((pattern) => pattern.test(path)));
}

const invokedPath =
  process.argv[1] === undefined ? undefined : pathToFileURL(resolve(process.argv[1])).href;
if (invokedPath === import.meta.url) {
  const root = join(import.meta.dirname, "../..");
  const bare = trackedSourceFiles(root).flatMap((path) =>
    findBareMarkers(path, readFileSync(join(root, path), "utf8")),
  );
  for (const { path, line, marker } of bare) {
    process.stderr.write(
      `check-todo-markers: ${path}:${line} bare ${marker}; use ${marker}(owner, YYYY-MM-DD): text\n`,
    );
  }
  process.exit(bare.length === 0 ? 0 : 1);
}
