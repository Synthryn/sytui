// Pixel visual regression of every showcase page on the Kitty route: each page is opened by its
// slug argument in the dark theme at 150x45 and compared with `fixtures/golden/pages/`, the same
// way `showcase-pixels.test.mjs` compares its six states. Not part of `npm run qualification`;
// run it with `npm --prefix showcase run pixels:pages`. After an intended visual change run with
// `SYTUI_QUAL_UPDATE=1`, look at the PNGs, and commit them.
//
// Requires `npm run build` (the showcase dist) and the native host build.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { appNode, REPOSITORY_ROOT } from "./harness.mjs";
import {
  assertGolden,
  compose,
  GOLDEN_DIRECTORY,
  openShowcase,
  skip,
  STANDARD,
} from "./showcase-frame.mjs";

/** Pages whose first frame is not the same on every run, each with the reason. */
const EXCLUDED = new Map([]);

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

for (const slug of pages) {
  void test(
    `the ${slug} page keeps its pixels on the Kitty route at ${size}`,
    { skip: EXCLUDED.get(slug) ?? false },
    () => {
      const run = openShowcase(STANDARD, [slug, "--dark"], []);
      assertGolden(
        join(GOLDEN_DIRECTORY, "pages", `${slug}-dark-${size}.png`),
        `${slug}-dark-${size}`,
        compose(run, STANDARD),
      );
    },
  );
}
