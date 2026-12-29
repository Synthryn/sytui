#!/usr/bin/env node
// Checks every built native module: each bundled font is embedded exactly once, and the module
// stays within its size budget. A font declared `const` in Rust is copied into each user of it.
//
//   node scripts/check/native-size.mjs [module.node ...]     default: the modules in dist/native

import { readdirSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = resolve(import.meta.dirname, "../..");
const FONTS = join(ROOT, "crates/sytui-engine-text/assets/fonts");
const NATIVE = join(ROOT, "packages/sytui/dist/native");
/** A tenth above the largest release module; raise it on purpose, with the reason in the commit. */
export const MAX_MODULE_BYTES = 25_000_000;

/** How often `needle` occurs in `haystack`. */
function occurrences(haystack, needle) {
  let count = 0;
  for (let at = haystack.indexOf(needle); at >= 0; at = haystack.indexOf(needle, at + 1))
    count += 1;
  return count;
}

/** What is wrong with one module; empty when it passes. `fonts` maps a file name to its bytes. */
export function sizeProblems(name, module, fonts, limit = MAX_MODULE_BYTES) {
  const problems = [];
  if (module.length > limit) {
    problems.push(`${name} is ${module.length} bytes, above the budget of ${limit}`);
  }
  for (const [font, bytes] of fonts) {
    const count = occurrences(module, bytes);
    if (count !== 1) problems.push(`${name} embeds ${font} ${count} times, not once`);
  }
  return problems;
}

function main(paths) {
  const fonts = new Map(
    readdirSync(FONTS)
      .filter((file) => /\.[ot]tf$/u.test(file))
      .map((file) => [file, readFileSync(join(FONTS, file))]),
  );
  const modules =
    paths.length > 0
      ? paths
      : readdirSync(NATIVE)
          .filter((file) => file.endsWith(".node"))
          .map((file) => join(NATIVE, file));
  if (modules.length === 0) throw new Error(`no native module in ${NATIVE}; build first`);
  const problems = [];
  for (const path of modules) {
    const module = readFileSync(path);
    console.log(`${basename(path)}: ${module.length} bytes of ${MAX_MODULE_BYTES}`);
    problems.push(...sizeProblems(basename(path), module, fonts));
  }
  for (const problem of problems) console.error(`native-size: ${problem}`);
  return problems.length === 0 ? 0 : 1;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`native-size: ${error.message}`);
    process.exitCode = 1;
  }
}
