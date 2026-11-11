// Pixel visual regression of three showcase pages on the Kitty route: each page opens at 150x45 under
// the PTY harness, and the pixels the page left resident when it was last drawn (every uploaded
// surface, size and RGBA) are hashed to one digest per page. The digests are stable because the
// surfaces are rasterised by the engine, not by a terminal; a changed digest is a visual change of
// the page. After an intended visual change, regenerate them with `SYTUI_QUAL_UPDATE=1`.
//
// Requires `npm run build` (the example's dist) and the native host build.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  afterDrawn,
  appNode,
  CONTENT_UPLOAD,
  ptyUnavailableReason,
  REPOSITORY_ROOT,
  runInPty,
  SETTLED_QUIET_SECONDS,
} from "./harness.mjs";
import { decodeRgbaUploads, replayGraphics } from "./kitty-model.mjs";

const SHOWCASE_MAIN = join(REPOSITORY_ROOT, "examples", "sytui-showcase", "dist", "main.js");
const GOLDEN = join(
  REPOSITORY_ROOT,
  "scripts",
  "check",
  "qualification",
  "fixtures",
  "golden",
  "showcase-pixels-150x45.json",
);
const skip =
  ptyUnavailableReason() ??
  (existsSync(SHOWCASE_MAIN) ? false : "build examples/sytui-showcase first (npm run build)");

const VIEWPORT = { columns: 150, rows: 45 };
// Sidebar rows of the page list (column 5): Button, ToggleButton and Table.
const PAGES = { Button: 5, ToggleButton: 12, Table: 37 };
const click = (row) => `\u001b[<0;5;${row}M\u001b[<0;5;${row}m`;

function pixelDigest(run) {
  const quit = run.stepOffsets.at(-1).offset;
  const replay = replayGraphics(
    run.transcript.subarray(0, quit),
    VIEWPORT,
    run.frameBoundaries.filter((boundary) => boundary < quit),
  );
  const resident = new Set(replay.leftoverImages);
  const surfaces = [];
  for (const [id, { width, height, rgba }] of decodeRgbaUploads(run.transcript)) {
    if (!resident.has(id) || width * height === 1) continue;
    surfaces.push(
      createHash("sha256")
        .update(`${String(width)}x${String(height)}:`)
        .update(rgba)
        .digest("hex"),
    );
  }
  surfaces.sort((left, right) => left.localeCompare(right));
  return {
    surfaces: surfaces.length,
    sha256: createHash("sha256").update(surfaces.join("\n")).digest("hex"),
  };
}

function page(row) {
  const run = runInPty([appNode() ?? "node", SHOWCASE_MAIN], {
    cols: VIEWPORT.columns,
    rows: VIEWPORT.rows,
    term: "xterm-kitty",
    env: { COLORTERM: "truecolor" },
    steps: [
      afterDrawn({ send: click(row) }, CONTENT_UPLOAD, SETTLED_QUIET_SECONDS),
      afterDrawn({ send: "\u0003" }, CONTENT_UPLOAD, SETTLED_QUIET_SECONDS),
    ],
    timeoutSeconds: 90,
    gapMs: 50,
  });
  assert.equal(run.exit, 0, "Ctrl-C exits cleanly");
  return pixelDigest(run);
}

void test("three showcase pages keep their pixels on the Kitty route", { skip }, () => {
  const digests = Object.fromEntries(Object.entries(PAGES).map(([name, row]) => [name, page(row)]));
  for (const [name, digest] of Object.entries(digests)) {
    assert.ok(digest.surfaces >= 1, `${name} left surfaces resident`);
  }
  assert.equal(
    new Set(Object.values(digests).map((digest) => digest.sha256)).size,
    Object.keys(PAGES).length,
    "each page draws different pixels",
  );
  if (process.env.SYTUI_QUAL_UPDATE === "1") {
    writeFileSync(GOLDEN, `${JSON.stringify(digests, null, 2)}\n`);
  }
  assert.deepEqual(digests, JSON.parse(readFileSync(GOLDEN, "utf8")));
});
