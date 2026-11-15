// Pixel visual regression of every showcase page on the Kitty route: each page is opened by its
// slug argument in the dark theme at 150x45 and compared with `fixtures/golden/pages/`, the same
// way `showcase-pixels.test.mjs` compares its six states. Part of the gate through the showcase
// `pty` script; on its own it is `npm --prefix showcase run pixels:pages`. After an intended
// visual change run with `SYTUI_QUAL_UPDATE=1`, look at the PNGs, and commit them.
//
// Requires `npm run build` (the showcase dist) and the native host build.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import { appNode, REPOSITORY_ROOT } from "./harness.mjs";
import {
  assertGolden,
  compose,
  GOLDEN_DIRECTORY,
  openShowcaseAsync,
  skip,
  STANDARD,
} from "./showcase-frame.mjs";

/** Pages whose first frame is not the same on every run, each with the reason. */
const EXCLUDED = new Map([]);
// Showcases open at once: at most four, and two cores stay free for the terminal side of each run.
const CONCURRENT = Math.max(1, Math.min(4, availableParallelism() - 2));

/** Every page slug of the built showcase, in sidebar order. */
function slugs() {
  const index = pathToFileURL(join(REPOSITORY_ROOT, "showcase", "dist", "index.js")).href;
  const listed = spawnSync(
    appNode() ?? "node",
    [
      "--input-type=module",
      "--eval",
      `import { ENTRIES } from ${JSON.stringify(index)};
       process.stdout.write(JSON.stringify(ENTRIES.map((entry) => entry.slug)));`,
    ],
    { encoding: "utf8" },
  );
  assert.equal(listed.status, 0, `the showcase lists its pages: ${listed.stderr}`);
  return JSON.parse(listed.stdout);
}

const size = `${String(STANDARD.columns)}x${String(STANDARD.rows)}`;
const pages = skip === false ? slugs() : [];

void test("every excluded page is a page of the showcase", { skip }, () => {
  assert.deepEqual(
    [...EXCLUDED.keys()].filter((slug) => !pages.includes(slug)),
    [],
  );
});

void describe(
  `every showcase page keeps its pixels on the Kitty route at ${size}`,
  { skip, concurrency: CONCURRENT },
  () => {
    for (const slug of pages) {
      void test(`the ${slug} page`, { skip: EXCLUDED.get(slug) ?? false }, async () => {
        const run = await openShowcaseAsync(STANDARD, [slug, "--dark"], []);
        assertGolden(
          join(GOLDEN_DIRECTORY, "pages", `${slug}-dark-${size}.png`),
          `${slug}-dark-${size}`,
          compose(run, STANDARD),
        );
      });
    }
  },
);
