#!/usr/bin/env node

// Rejects a doc comment that only restates the name of the declaration under it, and a comment that
// narrates history or cites a task or decision code, because comments describe the code as it is.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const ROOTS = [
  "packages/sytui/src",
  "packages/sytui/test",
  "packages/sytui/scripts",
  "scripts",
  "crates",
];
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|rs|toml)$/u;
// This checker's test spells the rejected comments out as data.
const SELF_TEST = "scripts/check/check-comments.test.mjs";
const HISTORY = /\b(?:formerly|used to be|since removed|was renamed|[TRCPD]-\d{2})\b/u;
const CODE_COMMENT = /(?:\/\/|\/\*+|^\s*\*)\s?(.*)$/u;
const TOML_COMMENT = /(?:^|\s)#\s?(.*)$/u;
const DECLARATION =
  /^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:(?:function\*?|class|interface|type|enum|const|let)\s+)?(?:(?:public|private|protected|static|readonly|get|set|async)\s+)*#?([A-Za-z_$][\w$]*)/u;
const STOP = new Set([
  "a",
  "an",
  "the",
  "of",
  "for",
  "to",
  "and",
  "is",
  "in",
  "on",
  "this",
  "that",
  "its",
  "with",
  "by",
  "whether",
  "return",
  "get",
  "set",
  "current",
  "value",
  "true",
  "false",
  "when",
  "if",
  "are",
  "be",
]);

const words = (text) =>
  text
    .replace(/([a-z0-9])([A-Z])/gu, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((word) => word !== "" && !STOP.has(word))
    .map((word) => word.replace(/(?:es|s)$/u, ""));

/** True when every content word of a one-line doc is already a word of the declared name. */
export function restatesName(doc, name) {
  const docWords = words(doc);
  const nameWords = new Set(words(name));
  return docWords.length > 0 && docWords.every((word) => nameWords.has(word));
}

export function findFlaggedComments(path, text) {
  const lines = text.split("\n");
  const found = [];
  lines.forEach((line, index) => {
    const trimmed = line.trim();
    const single = /^\/\*\*\s*(.*?)\s*\*\/$/u.exec(trimmed)?.[1];
    if (single !== undefined) {
      const next = lines[index + 1] ?? "";
      const name = DECLARATION.exec(next)?.[1];
      if (name !== undefined && restatesName(single.replace(/\.$/u, ""), name))
        found.push({ path, line: index + 1, reason: `doc only restates \`${name}\`` });
    }
    const marker = path.endsWith(".toml") ? TOML_COMMENT : CODE_COMMENT;
    const comment = marker.exec(line)?.[1];
    if (comment !== undefined && HISTORY.test(comment))
      found.push({ path, line: index + 1, reason: "history comment" });
  });
  return found;
}

export function sourceFiles(root) {
  return execFileSync("git", ["ls-files", "-z", "--", ...ROOTS, "*.toml"], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\0")
    .filter((path) => SOURCE_FILE.test(path) && path !== SELF_TEST && existsSync(join(root, path)));
}

const invokedPath =
  process.argv[1] === undefined ? undefined : pathToFileURL(resolve(process.argv[1])).href;
if (invokedPath === import.meta.url) {
  const root = join(import.meta.dirname, "../..");
  const flagged = sourceFiles(root).flatMap((path) =>
    findFlaggedComments(path, readFileSync(join(root, path), "utf8")),
  );
  for (const { path, line, reason } of flagged)
    process.stderr.write(`check-comments: ${path}:${line} ${reason}\n`);
  process.exit(flagged.length === 0 ? 0 : 1);
}
