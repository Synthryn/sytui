// Lists the `SYTUI_*` error codes of the shipped source in `docs/reference/error-codes.json`.
// `--write` regenerates it. Otherwise the check fails when the list is stale, a code has no cause
// and fix, or the notes explain a code the source no longer names.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { readSource, ROOT, sourceFiles } from "./source-files.mjs";

const ERROR_CODES_PATH = "docs/reference/error-codes.json";
const NOTES_PATH = "docs/reference/environment-notes.json";
const LIMITATIONS_PATH = "docs/limitations.md";

export function scanErrorCodes(environmentNames, files = sourceFiles(), read = readSource) {
  const codes = new Map();
  for (const path of files) {
    const lines = read(path).split("\n");
    for (const [index, line] of lines.entries()) {
      // A quoted code, or an unquoted object key such as `SYTUI_X: Object.freeze({ received: "..." })`.
      for (const match of line.matchAll(/"(SYTUI_[A-Z0-9_]+)"|^\s*(SYTUI_[A-Z0-9_]+):/gu)) {
        const code = match[1] ?? match[2];
        if (environmentNames.has(code) || !code.slice(6).includes("_")) continue;
        const known = codes.get(code);
        // A later place that names the code can still supply the message the first one lacks.
        if (known !== undefined && known.message !== "") continue;
        if (code.startsWith("SYTUI_TEST_") || line.slice(0, match.index).endsWith("env!("))
          continue;
        // The entry ends where the next code starts, so its neighbour's strings are not read as its own.
        const following = lines.slice(index, index + 8);
        const next = following.findIndex(
          (text, at) => at > 0 && /\bSYTUI_[A-Z0-9]+_[A-Z0-9_]+\b/u.test(text),
        );
        const window = following
          .slice(0, next < 0 ? following.length : next)
          .join(" ")
          .replace(match[0], "");
        const text = (pattern) => pattern.exec(window)?.[1] ?? "";
        const stated =
          text(/\b(?:received|message)\s*:\s*["`]([^"`\n]+)["`]/u) ||
          (/^\s*,\s*["`]([^"`\n]+)["`]/u.exec(line.slice(match.index + match[0].length))?.[1] ??
            "");
        // Only an explicit message upgrades a code seen before; any long string would be a guess.
        const message = known === undefined ? stated || text(/"([^"\n]{12,}\s[^"\n]*)"/u) : stated;
        if (known !== undefined && message === "") continue;
        codes.set(code, {
          code,
          area: code.split("_")[1],
          file: path,
          // A template literal's `${value}` holes read as an ellipsis.
          message: message.replaceAll(/\$\{[^}]*\}/gu, "\u2026"),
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

export function checkErrorCodes(notes, codes = loadErrorCodes()) {
  const problems = [];
  const fresh = scanErrorCodes(new Set(Object.keys(notes.variables)));
  if (`${JSON.stringify(fresh, null, 2)}\n` !== `${JSON.stringify(codes, null, 2)}\n`)
    problems.push(`${ERROR_CODES_PATH} is out of date; run pnpm run docs:reference:write`);
  const known = new Set(fresh.map((entry) => entry.code));
  const limitations = readFileSync(join(ROOT, LIMITATIONS_PATH), "utf8");
  for (const entry of fresh) {
    const documented =
      entry.remedy !== "" ||
      entry.code in notes.errorExplanations ||
      (entry.code.startsWith("SYTUI_LIMIT_") && limitations.includes(`\`${entry.code}\``));
    if (!documented)
      problems.push(
        `${entry.code} (${entry.file}) has no cause and fix: add a remedy string next to it or an errorExplanations entry in ${NOTES_PATH}`,
      );
  }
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
