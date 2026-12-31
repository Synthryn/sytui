// Environment-variable, error-code and public-name references, generated from source. The only hand-written part
// is `docs/reference/environment-notes.json`. `--check` (the default) fails when a variable the
// code reads has no note, a note names nothing the source mentions, or a generated file is stale.
// `--write` regenerates the error-code list and the Markdown pages, which are committed so the
// links to them work outside the built site.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { checkErrorCodes, loadErrorCodes, writeErrorCodes } from "./error-codes.mjs";
import { renderExports } from "./exports.mjs";
import { readSource, ROOT, sourceFiles } from "./source-files.mjs";

const NOTES_PATH = "docs/reference/environment-notes.json";

const MAINTAINER_ONLY = /^SYTUI_(?:TEST|QUAL|BENCH)_/u;
const NAME = String.raw`[A-Z][A-Z0-9_]+`;
const ENV_READS = [
  new RegExp(String.raw`\b(?:process\.env|env|#env)\.(${NAME})\b`, "gu"),
  new RegExp(String.raw`\benv(?:ironment)?\[\s*"(${NAME})"`, "gu"),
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

export function loadNotes() {
  return JSON.parse(readFileSync(join(ROOT, NOTES_PATH), "utf8"));
}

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
    reads: [...(found.get(name) ?? [])].toSorted((a, b) => (a < b ? -1 : 1)),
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
    "`docs/reference/environment-notes.json`. Variables used only by tests, benchmarks,",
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

const ERRORS_DIRECTORY = "docs/reference/errors";
const byCodeUnit = (a, b) => (a < b ? -1 : 1);
/** An area with fewer codes than this is listed on the shared page. */
const OWN_PAGE = 7;

function errorTable(entries, explanations) {
  const hasMessages = entries.some((entry) => entry.message !== undefined);
  const row = (code, message, text, source) =>
    `| ${[code, ...(hasMessages ? [message] : []), text, source].join(" | ")} |`;
  return [
    row("Code", "Message", "Cause and fix", "Source"),
    row("---", "---", "---", "---"),
    ...entries.map((entry) => {
      const note = explanations[entry.code];
      return row(
        `<a id="${entry.code.toLowerCase()}"></a>\`${entry.code}\``,
        (entry.message ?? "").replaceAll("|", "\\|"),
        note === undefined ? entry.remedy : `${note.cause} ${note.fix}`,
        `\`${entry.file}\``,
      );
    }),
    "",
  ];
}

/** The index and one page per larger area, keyed by path under `docs/`. */
export function renderErrorCodes(codes, explanations) {
  const byPage = Map.groupBy(codes, (entry) => entry.area);
  const other = [];
  for (const [area, entries] of byPage)
    if (entries.length < OWN_PAGE) {
      other.push(area);
      byPage.delete(area);
    }
  const pages = {};
  const index = [
    "# Error codes",
    "",
    "Every `SYTUI_*` code the shipped source names, generated by `scripts/docs/reference.mjs`. The",
    "word after `SYTUI_` says which page lists a code. The message is the one the source states for",
    "the code; a code whose text is only built at run time has none. The fix is the remedy string the",
    "source carries, or the note in `docs/reference/environment-notes.json` when one exists.",
    "",
    "| Codes | Page |",
    "| --- | --- |",
  ];
  const add = (name, title, areas, tables) => {
    index.push(
      `| ${areas.map((area) => `\`SYTUI_${area}_*\``).join(", ")} | [${title}](errors/${name}.md) |`,
    );
    pages[`reference/errors/${name}.md`] = [`# ${title}`, "", ...tables].join("\n");
  };
  for (const area of [...byPage.keys()].toSorted(byCodeUnit))
    add(area.toLowerCase(), `${area} errors`, [area], errorTable(byPage.get(area), explanations));
  if (other.length > 0) {
    const areas = other.toSorted(byCodeUnit);
    add(
      "other",
      "Other errors",
      areas,
      areas.flatMap((area) => [
        `## ${area}`,
        "",
        ...errorTable(
          codes.filter((entry) => entry.area === area),
          explanations,
        ),
      ]),
    );
  }
  pages["reference/error-codes.md"] = [...index, ""].join("\n");
  return pages;
}

function main(mode) {
  const notes = loadNotes();
  const table = environmentTable(notes);
  if (mode === "--write") writeErrorCodes(notes);
  const problems = [...table.problems, ...checkErrorCodes(notes)];
  const pages = {
    "docs/reference/environment.md": renderEnvironment(table),
    "docs/reference/exports.md": renderExports(),
    ...Object.fromEntries(
      Object.entries(renderErrorCodes(loadErrorCodes(), notes.errorExplanations)).map(
        ([path, text]) => [`docs/${path}`, text],
      ),
    ),
  };
  const directory = join(ROOT, ERRORS_DIRECTORY);
  if (mode === "--write") {
    rmSync(directory, { recursive: true, force: true });
    mkdirSync(directory);
  } else if (existsSync(directory)) {
    for (const name of readdirSync(directory))
      if (!(`${ERRORS_DIRECTORY}/${name}` in pages))
        problems.push(
          `${ERRORS_DIRECTORY}/${name} is left over; run pnpm run docs:reference:write`,
        );
  }
  for (const [path, text] of Object.entries(pages)) {
    const file = join(ROOT, path);
    if (mode === "--write") writeFileSync(file, text);
    else if (!existsSync(file) || readFileSync(file, "utf8") !== text)
      problems.push(`${path} is out of date; run pnpm run docs:reference:write`);
  }
  if (problems.length > 0) {
    console.error(problems.join("\n"));
    process.exit(1);
  }
  console.log(
    `reference ok: ${table.rows.length} variables, ${loadErrorCodes().length} error codes`,
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href)
  main(process.argv[2] ?? "--check");
