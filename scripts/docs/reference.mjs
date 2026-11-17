// Environment-variable and error-code references, generated from source.
//
// `docs/reference/environment-notes.json` is the only hand-written part: a description per
// variable. The scan finds every variable the shipped code reads and every `SYTUI_*` code it
// names; `--check` fails when a read variable has no note, a note names nothing the source
// mentions, or `docs/reference/error-codes.json` is out of date. `--write` regenerates the JSON.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const NOTES_PATH = "docs/reference/environment-notes.json";
const CODES_PATH = "docs/reference/error-codes.json";

const TEST_PATH = /(?:\.test\.|\/tests?\/|tests\.rs$|_tests?\.rs$|\/benches\/|\.d\.ts$)/u;
// Test, qualification and benchmark variables are not part of the user surface.
const MAINTAINER_ONLY = /^SYTUI_(?:TEST|QUAL|BENCH)_/u;
const NAME = String.raw`[A-Z][A-Z0-9_]+`;
const ENV_READS = [
  new RegExp(String.raw`\b(?:process\.env|env|#env)\.(${NAME})\b`, "gu"),
  new RegExp(String.raw`\benv\[\s*"(${NAME})"`, "gu"),
  new RegExp(
    String.raw`\b(?:environmentValue|environmentSet|readEnvironmentValue|hasAmbientValue)\(\s*"(${NAME})"`,
    "gu",
  ),
  new RegExp(String.raw`\bvar(?:_os)?\(\s*"(${NAME})"`, "gu"),
  new RegExp(String.raw`\b(?:env_set|env_value|env_var)\(\s*"(${NAME})"`, "gu"),
];
// A literal list of names that is iterated or handed to `environmentSet`.
const ENV_LISTS = [
  /\[((?:\s*"[A-Z][A-Z0-9_]+",?)+)\s*\]\.some\(environmentSet\)/gu,
  /for \(const name of \[((?:\s*"[A-Z][A-Z0-9_]+",?)+)\s*\]\)/gu,
];

const byCodePoint = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function shipped(path) {
  return !TEST_PATH.test(path) && /\.(?:ts|tsx|rs)$/u.test(path);
}

function sourceFiles() {
  return execFileSync("git", ["ls-files", "packages/sytui/src", ":(glob)crates/*/src/**"], {
    cwd: ROOT,
    encoding: "utf8",
  })
    .split("\n")
    .filter((path) => path !== "" && shipped(path));
}

/** Variables the shipped code reads, with the side(s) that read them. */
export function scanEnvironment(files = sourceFiles(), read = readSource) {
  const found = new Map();
  const add = (name, path) => {
    if (MAINTAINER_ONLY.test(name)) return;
    const sides = found.get(name) ?? new Set();
    sides.add(path.endsWith(".rs") ? "rust" : "typescript");
    found.set(name, sides);
  };
  for (const path of files) {
    const text = read(path);
    for (const pattern of ENV_READS)
      for (const match of text.matchAll(pattern)) add(match[1], path);
    for (const pattern of ENV_LISTS)
      for (const match of text.matchAll(pattern))
        for (const name of match[1].matchAll(/"([A-Z0-9_]+)"/gu)) add(name[1], path);
  }
  return found;
}

function readSource(path) {
  return readFileSync(join(ROOT, path), "utf8");
}

/** `{code, area, file, message}` for every `SYTUI_*` code the shipped source names. */
export function scanErrorCodes(environmentNames, files = sourceFiles(), read = readSource) {
  const codes = new Map();
  for (const path of files) {
    const lines = read(path).split("\n");
    for (const [index, line] of lines.entries()) {
      for (const match of line.matchAll(/"(SYTUI_[A-Z0-9_]+)"/gu)) {
        const code = match[1];
        if (environmentNames.has(code) || codes.has(code)) continue;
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

export function loadNotes() {
  return JSON.parse(readFileSync(join(ROOT, NOTES_PATH), "utf8"));
}

/** Notes entries with the sides the scan saw them on; a read name with no note is a problem. */
export function environmentTable(notes = loadNotes(), found = scanEnvironment()) {
  const problems = [];
  const sourceText = sourceFiles().map(readSource).join("\n");
  for (const name of found.keys())
    if (!(name in notes.variables))
      problems.push(`${name} is read by the shipped code but has no note in ${NOTES_PATH}`);
  for (const name of Object.keys(notes.variables))
    if (!new RegExp(String.raw`\b${name}\b`, "u").test(sourceText))
      problems.push(`${NOTES_PATH} documents ${name}, which no shipped source mentions`);
  const rows = Object.entries(notes.variables).map(([name, note]) => ({
    name,
    reads: [...(found.get(name) ?? [])].toSorted(byCodePoint),
    ...note,
  }));
  return { rows, problems };
}

const cell = (text) => text.replaceAll("|", "\\|");

export function renderEnvironment({ rows }) {
  return [
    "# Environment variables",
    "",
    "Generated from the source by `scripts/docs/reference.mjs`; descriptions live in",
    "`docs/reference/environment-notes.json`. Variables used only by tests, qualification, benchmarks,",
    "CI and release tooling (`SYTUI_TEST_*`, `SYTUI_QUAL_*`, `SYTUI_BENCH_*`, `SYTUI_GNU_*`,",
    "`SYTUI_NATIVE_*`, `SYTUI_CI_*`, `SYTUI_CHECK_*`) are maintainer-only and not listed.",
    "",
    "| Variable | Read by | Values | Default | Effect |",
    "| --- | --- | --- | --- | --- |",
    ...rows.map(
      (row) =>
        `| \`${row.name}\` | ${row.reads.join(", ") || "-"} | ${cell(row.values)} | ${cell(row.default)} | ${cell(row.effect)} |`,
    ),
    "",
  ].join("\n");
}

export function renderErrorCodes(codes, explanations) {
  const byArea = Map.groupBy(codes, (entry) => entry.area);
  const lines = [
    "# Error codes",
    "",
    "Every `SYTUI_*` code the shipped source names, generated by `scripts/docs/reference.mjs` into",
    "`docs/reference/error-codes.json`. The message is the first descriptive string next to the",
    "code in the source; the fix is the remedy string the source carries, or the note in",
    "`docs/reference/environment-notes.json` when one exists.",
    "",
  ];
  for (const area of [...byArea.keys()].toSorted(byCodePoint)) {
    lines.push(
      `## ${area}`,
      "",
      "| Code | Message | Cause and fix | Source |",
      "| --- | --- | --- | --- |",
    );
    for (const entry of byArea.get(area)) {
      const note = explanations[entry.code];
      const text = note === undefined ? entry.remedy : `${note.cause} ${note.fix}`;
      lines.push(
        `| <a id="${entry.code.toLowerCase()}"></a>\`${entry.code}\` | ${entry.message.replaceAll("|", "\\|")} | ${text} | \`${entry.file}\` |`,
      );
    }
    lines.push("");
  }
  return lines.join("\n");
}

function main(mode) {
  const notes = loadNotes();
  const found = scanEnvironment();
  const table = environmentTable(notes, found);
  const problems = [...table.problems];
  const codes = scanErrorCodes(new Set(Object.keys(notes.variables)));
  for (const code of Object.keys(notes.errorExplanations))
    if (!codes.some((entry) => entry.code === code))
      problems.push(`${NOTES_PATH} explains ${code}, which the source no longer names`);
  const generated = `${JSON.stringify(codes, null, 2)}\n`;
  if (mode === "--write") writeFileSync(join(ROOT, CODES_PATH), generated);
  else if (readFileSync(join(ROOT, CODES_PATH), "utf8") !== generated)
    problems.push(`${CODES_PATH} is out of date; run npm run docs:reference:write`);
  if (problems.length > 0) {
    console.error(problems.join("\n"));
    process.exit(1);
  }
  console.log(`reference ok: ${table.rows.length} variables, ${codes.length} error codes`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href)
  main(process.argv[2] ?? "--check");
