// Emits the stable `SYTUI_*` error-code list from the shipped source into
// `docs/reference/error-codes.json` (code, area, file, message, remedy).
//
// The reference pages and `reference.mjs` read that JSON; nothing else scans the source for codes.
// `--check` fails when the JSON is stale, when a code has no cause and fix and is not in the
// shrinking baseline `docs/reference/error-codes-undocumented.json`, or when the baseline or the
// notes name a code the source no longer has. `--write` regenerates the JSON.
// Environment-variable names and error codes are different lists: names the notes file documents
// as variables are skipped here, and so is a bare area prefix such as `SYTUI_LIMIT`. A
// `SYTUI_LIMIT_*` id is documented by its row on docs/limitations.md.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { readSource, ROOT, sourceFiles } from "./source-files.mjs";

export const ERROR_CODES_PATH = "docs/reference/error-codes.json";
const NOTES_PATH = "docs/reference/environment-notes.json";
const BASELINE_PATH = "docs/reference/error-codes-undocumented.json";
const LIMITATIONS_PATH = "docs/limitations.md";

/** `{code, area, file, message, remedy}` for every `SYTUI_*` code the shipped source names. */
export function scanErrorCodes(environmentNames, files = sourceFiles(), read = readSource) {
  const codes = new Map();
  for (const path of files) {
    const lines = read(path).split("\n");
    for (const [index, line] of lines.entries()) {
      for (const match of line.matchAll(/"(SYTUI_[A-Z0-9_]+)"/gu)) {
        const code = match[1];
        if (environmentNames.has(code) || codes.has(code) || !code.slice(6).includes("_")) continue;
        const window = lines
          .slice(index, index + 8)
          .join(" ")
          .replace(match[0], "");
        const text = (pattern) => pattern.exec(window)?.[1] ?? "";
        codes.set(code, {
          code,
          area: code.split("_")[1],
          file: path,
          message:
            text(/\b(?:received|message)\s*:\s*"([^"\n]+)"/u) || text(/"([^"\n]{12,}\s[^"\n]*)"/u),
          remedy: text(/\bremedy\s*:\s*"([^"\n]+)"/u),
        });
      }
    }
  }
  return [...codes.values()].toSorted((a, b) => a.code.localeCompare(b.code));
}

const readJson = (path) => JSON.parse(readFileSync(join(ROOT, path), "utf8"));

export function loadErrorCodes() {
  return readJson(ERROR_CODES_PATH);
}

/** Problems with the committed list: stale against the source, or a new code with no cause and fix. */
export function checkErrorCodes(notes, codes = loadErrorCodes()) {
  const problems = [];
  const fresh = scanErrorCodes(new Set(Object.keys(notes.variables)));
  if (`${JSON.stringify(fresh, null, 2)}\n` !== `${JSON.stringify(codes, null, 2)}\n`)
    problems.push(`${ERROR_CODES_PATH} is out of date; run npm run docs:reference:write`);
  const known = new Set(fresh.map((entry) => entry.code));
  const baseline = new Set(readJson(BASELINE_PATH));
  const limitations = readFileSync(join(ROOT, LIMITATIONS_PATH), "utf8");
  for (const entry of fresh) {
    const documented =
      entry.remedy !== "" ||
      entry.code in notes.errorExplanations ||
      (entry.code.startsWith("SYTUI_LIMIT_") && limitations.includes(`\`${entry.code}\``));
    if (!documented && !baseline.has(entry.code))
      problems.push(
        `${entry.code} (${entry.file}) has no cause and fix: add a remedy string next to it or an errorExplanations entry in ${NOTES_PATH}`,
      );
    if (documented && baseline.has(entry.code))
      problems.push(`${entry.code} is documented now; remove it from ${BASELINE_PATH}`);
  }
  for (const code of baseline)
    if (!known.has(code))
      problems.push(`${BASELINE_PATH} names ${code}, which the source no longer has`);
  for (const code of Object.keys(notes.errorExplanations))
    if (!known.has(code))
      problems.push(`${NOTES_PATH} explains ${code}, which the source no longer names`);
  return problems;
}

export function writeErrorCodes(notes) {
  const codes = scanErrorCodes(new Set(Object.keys(notes.variables)));
  writeFileSync(join(ROOT, ERROR_CODES_PATH), `${JSON.stringify(codes, null, 2)}\n`);
  return codes;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const notes = readJson(NOTES_PATH);
  if (process.argv[2] === "--write") {
    console.log(`wrote ${writeErrorCodes(notes).length} error codes to ${ERROR_CODES_PATH}`);
  } else {
    const problems = checkErrorCodes(notes);
    if (problems.length > 0) {
      console.error(problems.join("\n"));
      process.exit(1);
    }
    console.log("error codes ok");
  }
}
