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

// A string literal in any of the three quotes; an inner quote of another kind belongs to the text.
const TEXT = String.raw`(["'\x60])((?:\\.|(?!\1)[^\\\n])+)\1`;
// Raised only where an app cannot reach it: the internal SSH session host, the theme checks of the
// class route that no JavaScript sends, and the keyframe timelines that no JavaScript compiles.
const UNREACHABLE =
  /^SYTUI_(?:SSH_|MOTION_|THEME_(?:CYCLE|DEPTH_EXCEEDED|SCHEMA_MISMATCH|UNKNOWN_PROPERTY)$)/u;
// A member of a type union: it names a code and raises nothing.
const UNION_MEMBER = /^\s*\|\s*"SYTUI_[A-Z0-9_]+";?\s*$/u;

const FIELD = new RegExp(String.raw`\b(?:message|received)\s*:\s*${TEXT}`, "u");
const SUPER = new RegExp(String.raw`\bsuper\(\s*${TEXT}`, "u");
const NEXT_ARGUMENT = new RegExp(String.raw`^\s*,\s*${TEXT}`, "u");
// The callees whose code argument is followed by the message, and the message's distance from it.
const MESSAGE_ARGUMENT = {
  adapterFailure: 1,
  toPublicError: 1,
  emit: 1,
  SemanticEventDecoderError: 1,
  limit: 2,
  createError: 2,
  brokerFailure: 2,
  TerminalAppError: 2,
  ModeLeaseError: 2,
  TerminalSessionError: 2,
  WriterError: 2,
};

/** The message the source states for the code at `match`, ranked by how directly it states it. */
function statedMessage(lines, index, match) {
  const line = lines[index];
  // The entry ends where its object closes or the next code starts.
  const following = lines.slice(index + 1, index + 8);
  const end = following.findIndex((text) => /^\s*\}|\bSYTUI_[A-Z0-9]+_[A-Z0-9_]+\b/u.test(text));
  const after = [
    line.slice(match.index + match[0].length),
    ...following.slice(0, end < 0 ? following.length : end),
  ].join("\n");
  const before = [...lines.slice(Math.max(0, index - 2), index), line.slice(0, match.index)].join(
    "\n",
  );
  // A table entry such as `SYTUI_X: Object.freeze({ received: "..." })` is the canonical text.
  const keyed = match[2] !== undefined;
  const field = FIELD.exec(after)?.[2];
  if (field !== undefined) return { message: field, rank: keyed ? 3 : 2 };
  if (/\bcode\s*=\s*$/u.test(before)) {
    const thrown = SUPER.exec(after)?.[2];
    if (thrown !== undefined) return { message: thrown, rank: 2 };
  }
  const callee = /\b(\w+)\(\s*$/u.exec(before)?.[1];
  let rest = after;
  let argument;
  for (let left = MESSAGE_ARGUMENT[callee] ?? 0; left > 0; left -= 1) {
    argument = NEXT_ARGUMENT.exec(rest);
    if (argument === null) break;
    rest = rest.slice(argument[0].length);
  }
  return { message: argument?.[2] ?? "", rank: argument ? 1 : 0 };
}

export function scanErrorCodes(environmentNames, files = sourceFiles(), read = readSource) {
  const codes = new Map();
  for (const path of files) {
    const lines = read(path).split("\n");
    for (const [index, line] of lines.entries()) {
      if (UNION_MEMBER.test(line)) continue;
      // A quoted code, or an unquoted object key such as `SYTUI_X: Object.freeze({ received: "..." })`.
      for (const match of line.matchAll(/"(SYTUI_[A-Z0-9_]+)"|^\s*(SYTUI_[A-Z0-9_]+):/gu)) {
        const code = match[1] ?? match[2];
        if (environmentNames.has(code) || !code.slice(6).includes("_")) continue;
        if (UNREACHABLE.test(code)) continue;
        if (code.startsWith("SYTUI_TEST_") || line.slice(0, match.index).endsWith("env!("))
          continue;
        const window = lines.slice(index, index + 8);
        const next = window.findIndex(
          (text, at) => at > 0 && /\bSYTUI_[A-Z0-9]+_[A-Z0-9_]+\b/u.test(text),
        );
        const remedy =
          /\bremedy\s*:\s*"([^"\n]+)"/u.exec(
            window.slice(0, next < 0 ? window.length : next).join(" "),
          )?.[1] ?? "";
        const { message, rank } = statedMessage(lines, index, match);
        const known = codes.get(code);
        if (known !== undefined && rank <= known.rank) {
          known.remedy ||= remedy;
          continue;
        }
        codes.set(code, {
          rank,
          file: path,
          // A template literal's `${value}` holes read as an ellipsis.
          message: message.replaceAll(/\$\{[^}]*\}/gu, "\u2026"),
          remedy: remedy || (known?.remedy ?? ""),
        });
      }
    }
  }
  return [...codes]
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([code, { file, message, remedy }]) => ({
      code,
      area: code.split("_")[1],
      file,
      ...(message === "" ? {} : { message }),
      remedy,
    }));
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
