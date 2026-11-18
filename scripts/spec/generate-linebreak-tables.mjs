import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const sourcePath = resolve(repositoryRoot, "spec/sytui/unicode/LineBreak-17.0.0.txt");
export const outputPaths = [0, 1, 2].map((index) =>
  resolve(repositoryRoot, `crates/sytui-engine-text/src/line_layout/break_data_ranges_${index}.rs`),
);

const expectedSha256 = "e6a18fa91f8f6a6f8e534b1d3f128c21ada45bfe152eb6b1bcc5e15fd8ac92e6";
const shardSizes = [674, 673, 672];
const breakClasses = [
  "AL",
  "AK",
  "AP",
  "AS",
  "B2",
  "BA",
  "BB",
  "BK",
  "CB",
  "CJ",
  "CL",
  "CM",
  "CP",
  "CR",
  "EB",
  "EM",
  "EX",
  "GL",
  "HH",
  "H2",
  "H3",
  "HL",
  "HY",
  "ID",
  "IN",
  "IS",
  "JL",
  "JT",
  "JV",
  "LF",
  "NL",
  "NS",
  "NU",
  "OP",
  "PO",
  "PR",
  "QU",
  "RI",
  "SA",
  "SP",
  "SY",
  "VF",
  "VI",
  "WJ",
  "ZW",
  "Zwj",
];
const breakClassIndices = new Map(breakClasses.map((name, index) => [name, index]));
const dataRow = /^\s*([0-9A-F]{4,6})(?:\.\.([0-9A-F]{4,6}))?\s*;\s*([A-Z0-9]{2,3})\b/;

export function generateLineBreakTables(sourceBytes) {
  const source = Buffer.from(sourceBytes);
  const actualSha256 = createHash("sha256").update(source).digest("hex");
  if (actualSha256 !== expectedSha256) {
    throw new Error(`Unicode 17.0.0 LineBreak.txt SHA-256 mismatch: ${actualSha256}`);
  }

  const classes = new Uint8Array(0x110000);
  let previousEnd = -1;
  for (const [index, line] of source.toString("ascii").split("\n").entries()) {
    if (line.trimStart().startsWith("#") || line.trim() === "") continue;
    const match = dataRow.exec(line);
    if (match === null) throw new Error(`invalid LineBreak.txt row at line ${index + 1}`);

    const start = Number.parseInt(match[1], 16);
    const end = Number.parseInt(match[2] ?? match[1], 16);
    if (start <= previousEnd || end < start || end > 0x10ffff) {
      throw new Error(`invalid code point range at LineBreak.txt line ${index + 1}`);
    }
    previousEnd = end;

    // AI, SG, and XX follow the existing table's AL fallback.
    const className = { AI: "AL", SG: "AL", XX: "AL", ZWJ: "Zwj" }[match[3]] ?? match[3];
    const classIndex = breakClassIndices.get(className);
    if (classIndex === undefined) {
      throw new Error(`unsupported line-break class ${match[3]} at line ${index + 1}`);
    }
    classes.fill(classIndex, start, end + 1);
  }

  const ranges = [];
  let start = -1;
  let previousClass = 0;
  for (let codePoint = 0; codePoint <= classes.length; codePoint += 1) {
    const classIndex = classes[codePoint] ?? 0;
    if (classIndex === 0) {
      if (start >= 0) ranges.push([start, codePoint - 1, breakClasses[previousClass]]);
      start = -1;
    } else if (classIndex !== previousClass || start < 0) {
      if (start >= 0) ranges.push([start, codePoint - 1, breakClasses[previousClass]]);
      start = codePoint;
    }
    previousClass = classIndex;
  }

  if (ranges.length !== shardSizes.reduce((total, size) => total + size, 0)) {
    throw new Error(
      `expected ${shardSizes.reduce((total, size) => total + size, 0)} ranges, got ${ranges.length}`,
    );
  }

  const artifacts = new Map();
  let offset = 0;
  for (const [index, size] of shardSizes.entries()) {
    const rows = ranges
      .slice(offset, offset + size)
      .map(
        ([rangeStart, rangeEnd, className]) =>
          `    (${formatCodePoint(rangeStart)}, ${formatCodePoint(rangeEnd)}, BreakClass::${className}),\n`,
      )
      .join("");
    artifacts.set(
      outputPaths[index],
      `//! Line break classes of Unicode 17.0.0 code point ranges, part ${index}.\n// Generated from Unicode 17.0.0 LineBreak.txt (SHA-256\n// ${expectedSha256}).\n// Unicode, Inc. data; see spec/sytui/unicode/UNICODE-LICENSE.txt.\nuse super::break_types::BreakClass;\n\npub(super) const LINE_BREAK_RANGES_${index}: &[(u32, u32, BreakClass)] = &[\n${rows}];\n`,
    );
    offset += size;
  }
  return artifacts;
}

function formatCodePoint(value) {
  const digits = String(value);
  return digits.length > 4 ? `${digits.slice(0, -3)}_${digits.slice(-3)}` : digits;
}

function run(mode) {
  if (mode !== "--check" && mode !== "--write") {
    throw new Error("use --check to verify or --write to regenerate the line-break tables");
  }

  const artifacts = generateLineBreakTables(readFileSync(sourcePath));
  for (const [path, expected] of artifacts) {
    if (mode === "--write") {
      writeFileSync(path, expected, "utf8");
    } else if (readFileSync(path, "utf8") !== expected) {
      throw new Error(`${path} is stale`);
    }
  }
  process.stdout.write(
    `Unicode 17.0.0 line-break tables are ${mode === "--check" ? "clean" : "updated"}\n`,
  );
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run(process.argv[2] ?? "--check");
}
