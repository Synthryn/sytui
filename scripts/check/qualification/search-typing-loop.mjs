// Types a filter into the showcase search field while the start-up graphics replies are still
// arriving, presses Enter, and requires the Chart page to open with an empty field: a terminal
// reply delivered as typed text leaves `_Gi=…;OK` in the field and opens no page.
//
// usage: node scripts/check/qualification/search-typing-loop.mjs [runs=30] [replyTailDelaySeconds=0]
// With a delay, the first reply after each pause arrives as ESC and the rest that much later.
// Requires `npm run build && npm --prefix showcase run build`.
import process from "node:process";
import {
  afterDrawn,
  appNode,
  CONTENT_UPLOAD,
  runInPty,
  SETTLED_QUIET_SECONDS,
} from "./harness.mjs";
import { renderCells } from "./screen-model.mjs";
import { SHOWCASE_MAIN, skip, STANDARD } from "./showcase-frame.mjs";

if (skip) {
  console.error(skip);
  process.exit(1);
}

const runs = Number(process.argv[2] ?? 30);
const replyTailDelaySeconds = Number(process.argv[3] ?? 0);
const size = { columns: STANDARD.columns, rows: STANDARD.rows };
let failures = 0;
for (let run = 1; run <= runs; run += 1) {
  const result = runInPty([appNode() ?? "node", SHOWCASE_MAIN], {
    cols: size.columns,
    rows: size.rows,
    cellPixelWidth: STANDARD.cell.width,
    cellPixelHeight: STANDARD.cell.height,
    term: "xterm-kitty",
    env: { COLORTERM: "truecolor" },
    replyTailDelaySeconds,
    steps: [
      // No quiet time: the keys go in as soon as the first content upload was seen.
      afterDrawn({ send: "chart" }, CONTENT_UPLOAD, 0),
      afterDrawn({ send: "\r" }, CONTENT_UPLOAD, 0),
      afterDrawn({ send: "\u0003" }, CONTENT_UPLOAD, SETTLED_QUIET_SECONDS),
    ],
    timeoutSeconds: 90,
    gapMs: 50,
  });
  const rows = renderCells(result.transcript.subarray(0, result.stepOffsets.at(-1).offset), size);
  const opened = rows.some((row) => row.includes("vector canvas on Kitty graphics terminals."));
  const emptyField = rows.some((row) => row.includes("Search components"));
  const leaked = rows.find((row) => /_G|;OK/u.test(row));
  const ok = result.exit === 0 && opened && emptyField && leaked === undefined;
  if (!ok) failures += 1;
  console.log(
    `run ${String(run)}/${String(runs)}: ${ok ? "ok" : "FAILED"}${
      ok
        ? ""
        : ` exit=${String(result.exit)} opened=${String(opened)} emptyField=${String(emptyField)} top=${JSON.stringify(leaked ?? rows[0])}`
    }`,
  );
}
console.log(`${String(runs - failures)} of ${String(runs)} runs typed into the search field`);
process.exit(failures === 0 ? 0 : 1);
