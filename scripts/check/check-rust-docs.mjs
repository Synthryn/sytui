#!/usr/bin/env node

// Rust documentation hygiene for `crates/*/src`, checked on comment syntax rather than semantics:
//  - a source file over 200 lines needs a `//!` module doc (test modules are exempt);
//  - a one-line `///` doc that only restates the name of the item under it (`/// Row` on `Row`,
//    `/// Read the snapshot.` on `read_snapshot`) tells the reader nothing the name does not;
//  - a doc comment is not a changelog: wording about past behavior and task ids is rejected.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { restatesName } from "./check-comments.mjs";

export const MODULE_DOC_LINES = 200;

const HISTORY =
  /\b(?:previously (?:was|were|had|used|returned|did|accepted|allowed)|used to be|no longer|was changed|legacy)\b/iu;
const TASK_ID = /\b[A-Z]-\d{2,3}\b/u;
// Test modules are named `tests`, `*_tests` or `test_*` (file or directory) and need no module doc.
const TEST_FILE = /(?:^|\/)(?:[a-z_]*tests|test_[a-z_]+)(?:\/|\.rs$)/u;
const IDENT = "[A-Za-z_][A-Za-z0-9_]*";
const ITEM = new RegExp(
  `^\\s*(?:pub(?:\\([^)]*\\))?\\s+)?(?:(?:const|unsafe|async|extern\\s+"[^"]*")\\s+)*(?:fn|struct|enum|trait|type|mod|union|static|const)\\s+(${IDENT})`,
  "u",
);
const FIELD = new RegExp(`^\\s*(?:pub(?:\\([^)]*\\))?\\s+)?(${IDENT})\\s*:`, "u");
const VARIANT = new RegExp(`^\\s*(${IDENT})\\s*(?:[,({=]|$)`, "u");

function* rustSources(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "target" || entry.name === "node_modules") continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* rustSources(path);
    else if (entry.name.endsWith(".rs") && /\/src\//u.test(path.split("\\").join("/"))) yield path;
  }
}

const docText = (line) => /^\s*\/\/[/!]\s?(.*)$/u.exec(line)?.[1];
const isOuterDoc = (line) => /^\s*\/\/\/(?!\/)/u.test(line);
const isInnerDoc = (line) => /^\s*\/\/!/u.test(line);

/** The name of the item a doc block documents: the first line after it that is not an attribute. */
function documentedName(lines, from) {
  for (let index = from; index < lines.length; index += 1) {
    const line = lines[index];
    if (/^\s*(?:#\[|#!\[|\/\/)/u.test(line) || line.trim() === "") continue;
    return (ITEM.exec(line) ?? FIELD.exec(line) ?? VARIANT.exec(line))?.[1];
  }
  return undefined;
}

// An `include!`d fragment is part of its includer, where the module doc lives.
export function findFlaggedRustDocs(path, text, fragment = false) {
  const lines = text.split("\n");
  const found = [];
  if (
    lines.length > MODULE_DOC_LINES &&
    !fragment &&
    !TEST_FILE.test(path) &&
    !lines.some(isInnerDoc)
  )
    found.push({
      path,
      line: 1,
      reason: `over ${MODULE_DOC_LINES} lines without a //! module doc`,
    });
  for (let index = 0; index < lines.length; index += 1) {
    const doc = docText(lines[index]);
    if (doc === undefined || (!isOuterDoc(lines[index]) && !isInnerDoc(lines[index]))) continue;
    if (HISTORY.test(doc) || TASK_ID.test(doc))
      found.push({ path, line: index + 1, reason: "history in a doc comment" });
    const single =
      isOuterDoc(lines[index]) &&
      !isOuterDoc(lines[index - 1] ?? "") &&
      !isOuterDoc(lines[index + 1] ?? "");
    if (!single) continue;
    const name = documentedName(lines, index + 1);
    if (name !== undefined && restatesName(doc.replace(/\.$/u, ""), name))
      found.push({ path, line: index + 1, reason: `doc only restates \`${name}\`` });
  }
  return found;
}

export function rustDocFindings(root) {
  const files = [...rustSources(join(root, "crates"))].map((path) => [
    path,
    readFileSync(path, "utf8"),
  ]);
  const fragments = new Set(
    files.flatMap(([path, text]) =>
      [...text.matchAll(/\binclude!\("([^"]+)"\)/gu)].map((match) =>
        resolve(dirname(path), match[1]),
      ),
    ),
  );
  return files.flatMap(([path, text]) =>
    findFlaggedRustDocs(
      relative(root, path).split("\\").join("/"),
      text,
      fragments.has(resolve(path)),
    ),
  );
}

const invokedPath =
  process.argv[1] === undefined ? undefined : pathToFileURL(resolve(process.argv[1])).href;
if (invokedPath === import.meta.url) {
  const flagged = rustDocFindings(join(import.meta.dirname, "../.."));
  for (const { path, line, reason } of flagged)
    process.stderr.write(`check-rust-docs: ${path}:${line} ${reason}\n`);
  process.exit(flagged.length === 0 ? 0 : 1);
}
