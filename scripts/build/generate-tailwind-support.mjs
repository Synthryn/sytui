#!/usr/bin/env node
// Writes docs/tailwind-support.md from the probe's class inventory and recorded verdicts.
// `--check` fails on drift.
//
//   tsx scripts/build/generate-tailwind-support.mjs [--check]
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fidelity } from "../../packages/sytui/test/fixtures/tailwind-probe/fidelity.ts";
import { inventory } from "../../packages/sytui/test/fixtures/tailwind-probe/inventory.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const FIXTURES = join(ROOT, "packages/sytui/test/fixtures/tailwind-probe");
const OUTPUT = join(ROOT, "docs/tailwind-support.md");

const MEASURED = ["works", "approximate", "partial", "no effect", "rejected"];

function excludedState(reason) {
  const note = reason.replace(/^cell [^:]+: /u, "");
  if (/cell (?:no-op|route-limited)/u.test(reason)) return ["no effect", note];
  return ["n/a", note];
}

function routeState(className, exclusion, verdicts, approximation) {
  if (exclusion !== null) return excludedState(exclusion);
  const verdict = verdicts[className];
  if (!MEASURED.includes(verdict)) {
    throw new Error(`no recorded verdict for ${className}: record the probe baseline again`);
  }
  return approximation === undefined || verdict !== "works"
    ? [verdict, ""]
    : ["approximate", approximation];
}

// Why a row is not `works`, as [predicate, cause, id] with the cause names of docs/limitations.md.
// The first match wins, and an unmatched row fails the generator.
/** @type {readonly (readonly [(c: string, r: string, note: string, state: string) => boolean, string, string])[]} */
const CAUSES = [
  [
    (c) => /^print:|^(?:any-)?pointer-coarse:|^\[mask-type:/u.test(c),
    "HARD",
    "SYTUI_LIMIT_NO_TERMINAL_FEATURE",
  ],
  [(c, r) => r === "cell" && /^(?:blur|backdrop-blur)/u.test(c), "HARD", "SYTUI_LIMIT_CELL_FILTER"],
  [(c, r) => r === "cell" && /^(?:mix-blend|isolate)/u.test(c), "HARD", "SYTUI_LIMIT_CELL_BLEND"],
  [(c, r) => r === "cell" && c.startsWith("text-shadow"), "HARD", "SYTUI_LIMIT_CELL_SHADOW_TEXT"],
  [(c, r) => r === "cell" && c.startsWith("bg-[url"), "HARD", "SYTUI_LIMIT_CELL_IMAGE_BACKGROUND"],
  [
    (c, r) => r === "cell" && /^(?:\*\*:)?text-|^font-|^tracking-|^leading-/u.test(c),
    "DESIGN",
    "SYTUI_LIMIT_CELL_TEXT_STYLE",
  ],
  [
    (c) => /^(?:tracking-|leading-|text-\[length:)/u.test(c),
    "ENGINE",
    "SYTUI_LIMIT_ENGINE_TEXT_STYLE",
  ],
  [(c) => c.startsWith("starting:"), "ENGINE", "SYTUI_LIMIT_ENGINE_MOTION_STARTING"],
  [
    (c) => /^(?:mix-blend|isolate|blur|backdrop-blur|bg-\[url)/u.test(c),
    "ENGINE",
    "SYTUI_LIMIT_ENGINE_EFFECTS",
  ],
  [
    (c) => /^(?:rotate|skew|origin|perspective|transform)/u.test(c),
    "ENGINE",
    "SYTUI_LIMIT_ENGINE_TRANSFORM",
  ],
  [(c) => /^(?:fill|accent|caret)-/u.test(c), "UNKNOWN", "SYTUI_LIMIT_UNKNOWN_COLOR_UTILITIES"],
  // A move of less than half a cell rounds to none.
  [(c, r) => r === "cell" && /^-?translate-/u.test(c), "DESIGN", "SYTUI_LIMIT_CELL_QUANTIZATION"],
  [(c, r, note, state) => state === "partial", "UNKNOWN", "SYTUI_LIMIT_UNKNOWN_STATE_PROBE"],
  // Every stand-in in the fidelity table comes from drawing in whole cells.
  [(c, r, note, state) => state === "approximate", "DESIGN", "SYTUI_LIMIT_CELL_QUANTIZATION"],
];

/** @param {string} id */
function limitCause(id) {
  const family = id.slice("SYTUI_LIMIT_".length).split("_")[0];
  return family === "CELL" || family === "NO" ? "HARD" : family;
}

/**
 * @param {string} className
 * @param {string} route
 * @param {string} state
 * @param {string} note
 * @param {string | null} [limit]
 */
export function causeOf(className, route, state, note, limit = null) {
  if (state === "works") return "";
  // A `CELL_*` limit says nothing about the Kitty route, which gets its cause from the rules.
  if (limit !== null && !(route === "kitty" && limit.startsWith("SYTUI_LIMIT_CELL_")))
    return `${limitCause(limit)} \`${limit}\``;
  const rule = CAUSES.find(([matches]) => matches(className, route, note, state));
  if (rule === undefined) {
    throw new Error(`no cause for ${className} on the ${route} route (${state}): add a rule`);
  }
  return `${rule[1]} \`${rule[2]}\``;
}

export function supportRows(rows, cellVerdicts, kittyVerdicts, fidelityRows = []) {
  const approximation = (className, route) => {
    const row = fidelityRows.find((candidate) => candidate.className === className);
    return row?.[route] === "approximate" ? row.note : undefined;
  };
  return rows.map(({ category, className, exclusion, kittyExclusion, limit = null }) => {
    const [cell, cellNote] = routeState(
      className,
      exclusion,
      cellVerdicts,
      approximation(className, "cell"),
    );
    const [kitty, kittyNote] = routeState(
      className,
      kittyExclusion,
      kittyVerdicts,
      approximation(className, "kitty"),
    );
    const notes =
      cellNote === kittyNote
        ? [cellNote]
        : [cellNote && `Cell: ${cellNote}`, kittyNote && `Kitty: ${kittyNote}`];
    const causes = [
      ["Cell", causeOf(className, "cell", cell, cellNote, limit)],
      ["Kitty", causeOf(className, "kitty", kitty, kittyNote, limit)],
    ].filter(([, cause]) => cause !== "");
    const cause =
      causes.length === 2 && causes[0][1] === causes[1][1]
        ? causes[0][1]
        : causes.map(([route, text]) => `${route}: ${text}`).join("; ");
    return {
      category,
      className,
      cell,
      kitty,
      cause,
      note: notes.filter(Boolean).join(" "),
    };
  });
}

const CATEGORY_NOTES = {
  Spacing: [
    "A cell is half a rem wide and one rem tall, and one step of the default `--spacing: 0.25rem`",
    "is a quarter row, so the vertical steps 1 to 4 collapse into one row (a non-zero value never rounds below one",
    "cell): measured on a bordered box, `py-1` to `py-4` all add one row above and one below. Horizontally a step is",
    "half a column: `px-1` and `px-2` add one column, `px-4` two. Setting `@theme { --spacing: 0.5rem }` makes",
    "`px-N` and `gap-N` exactly N columns and `py-N` exactly N/2 rows (`py-4` adds two rows above and two below,",
    '`px-4` four columns). It also works on a subtree: `style={{ "--spacing": "0.5rem" }}`.',
    "",
    "Padding rounds to the nearest whole cell and a half goes up, so on cells these steps look the",
    "same: `px-0.5`, `px-1` and `px-2` (one column), `px-3` and `px-4` (two), `px-5` and `px-6`",
    "(three); `py-0.5` to `py-5` (one row), `py-6` and `py-8` (two), `py-10` and `py-12` (three).",
  ],
  "Borders/radius": [
    "On cells a border is one line glyph, so these look the same on a bordered box: every width from",
    "`border-2` to `border-8` (heavy lines; `border` is light); every ring width from `ring-1` to",
    "`ring-8`; every radius from `rounded-xs` to `rounded-full`. Measured on the cell route only.",
  ],
  Effects: [
    "On cells every shadow size from `shadow-xs` to `shadow-lg` looks the same on a small bordered",
    "box; `shadow-2xl` is narrower, as its negative spread makes it. Measured on the cell route only.",
  ],
  Transitions: [
    "Five properties animate: `color`, `background-color`, `opacity`, `translate` and `scale`. A",
    "change of any other property applies at once, also under `transition-all`.",
  ],
  "State variants": [
    "Variants are evaluated by the Tailwind lowering and the engine's condition evaluator, not by the",
    "variant catalogue in `style_catalog/variants/unsupported.rs`. That list is only read by the style-cache",
    "and inspection routes, so its `supported: false` rows (`dark`, `data`, `aria`, `max`, `min`, ...) do not",
    "stop a class that works here. Measured by mounting a view and comparing the indent of its text with the",
    "variant on and off: `dark:` (with a dark colour scheme), `max-md:`, `aria-*` and `data-*` activate.",
    "A breakpoint `rem` is two columns, as for a width: `sm:` and `min-[40rem]:` apply from 80 columns,",
    "`md:` from 96, and `max-[40rem]:` below 80.",
    "`print:` and `pointer-coarse:` never activate (a terminal is not printed and has no touch pointer);",
    "`min-[60ch]:` switches at 60 columns; `portrait:` and `landscape:` follow the viewport; `ltr:` and `rtl:`",
    "follow the nearest `dir`; `supports-[...]` is decided by the supported-property catalogue; `has-[...]`",
    'tracks its descendants. See `docs/limitations.md`, "Media and environment variants".',
    "",
    "`cell:` applies while surfaces are drawn on terminal cells and `pixel:` while they are drawn as",
    "pixels, so `cell:h-3 pixel:h-2` follows the route, also when it changes during a session. With",
    '`text: "terminal"` surfaces are pixels and `pixel:` applies, though the text stays on its cells.',
  ],
};

export function renderSupport(rows) {
  const count = (route, state) => rows.filter((row) => row[route] === state).length;
  const totals = (route) =>
    [...MEASURED, "n/a"].map((state) => `${String(count(route, state))} ${state}`).join(", ");
  const lines = [
    "# Tailwind support by route",
    "",
    "Generated by `scripts/build/generate-tailwind-support.mjs` from the probe matrix in",
    "`packages/sytui/test/fixtures/tailwind-probe/` (`inventory.ts`, `baseline.json` for the cell",
    "route, `baseline-kitty.json` for the Kitty route). Do not edit by hand.",
    "",
    `The probe renders ${String(rows.length)} representative class strings and compares each against a control: on the`,
    "cell route in a headless session whose cell frame is read back, on the Kitty (pixel) route in a",
    "real application on a pseudo-terminal that answers like a Kitty terminal, read back as cells plus",
    "the pixels of the placed images. Rows marked `works` are held by a regression test per route.",
    "",
    "- `works`: the official Tailwind compiler emits the class, the engine accepts it and the output",
    "  differs from the control; a conditional class also equals the control while inactive and",
    "  comes back after a live switch.",
    "- `approximate`: the effect shows and is a stand-in for what CSS means (a line glyph for a",
    "  border, a whole-cell length); the note says which. The twenty most used classes are checked",
    "  for this in `fidelity.ts`.",
    "- `partial`: the effect shows, but the inactive state differs from the control or a live switch",
    "  does not come back.",
    "- `no effect`: the class is accepted and the output equals the control. With a note on the cell",
    "  route it is a known no-op by design, recorded rather than measured.",
    "- `rejected`: the compiler or the engine refuses the class; it is dropped with a warning.",
    "- `n/a`: no terminal has the feature.",
    "",
    "Every row that is not `works` names its cause, from the cause names on the",
    "[Limitations](limitations.md) page, and the `SYTUI_LIMIT_*` id that page, the probe and",
    "development-mode warnings share:",
    "",
    "- `HARD`: the cell route cannot do it, or no terminal has the feature.",
    "- `DESIGN`: a deliberate choice.",
    "- `ENGINE`: possible on the Kitty route, not built yet.",
    "- `UNKNOWN`: the probe cannot measure it, so no claim is made.",
    "",
    "A row that sits in a status without a cause fails the generator.",
    "",
    "The probe detects a change; `fidelity.ts` says, for the twenty most used classes, whether the",
    "change is exact or approximate. Other rows marked `works` are not graded for fidelity.",
    "",
    `- Cell route: ${totals("cell")}.`,
    `- Kitty route: ${totals("kitty")}.`,
    "",
  ];
  for (const category of new Set(rows.map((row) => row.category))) {
    lines.push(
      `## ${category}`,
      "",
      ...(CATEGORY_NOTES[category] ? [...CATEGORY_NOTES[category], ""] : []),
    );
    lines.push(
      "| Utility | Cell route | Kitty route | Cause | Note |",
      "| --- | --- | --- | --- | --- |",
    );
    for (const row of rows.filter((candidate) => candidate.category === category)) {
      const utility = row.className.replaceAll("|", "\\|");
      lines.push(`| \`${utility}\` | ${row.cell} | ${row.kitty} | ${row.cause} | ${row.note} |`);
    }
    lines.push("");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

const verdicts = (name) => JSON.parse(readFileSync(join(FIXTURES, name), "utf8"));

function main() {
  const text = renderSupport(
    supportRows(inventory, verdicts("baseline.json"), verdicts("baseline-kitty.json"), fidelity),
  );
  if (!process.argv.includes("--check")) {
    writeFileSync(OUTPUT, text);
    process.stdout.write(`wrote ${OUTPUT}\n`);
    return;
  }
  let current = "";
  try {
    current = readFileSync(OUTPUT, "utf8");
  } catch {
    current = "";
  }
  if (current !== text) {
    process.stderr.write(
      "docs/tailwind-support.md is stale: run `tsx scripts/build/generate-tailwind-support.mjs`\n",
    );
    process.exitCode = 1;
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main();
