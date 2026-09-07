#!/usr/bin/env node

import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { generate, validate } from "./tailwind-compat.mjs";

const root = resolve(new URL("..", import.meta.url).pathname);
const sourceIndex = process.argv.indexOf("--source");
const dateIndex = process.argv.indexOf("--date");
const source = sourceIndex >= 0 ? process.argv[sourceIndex + 1] : null;
const date = dateIndex >= 0 ? process.argv[dateIndex + 1] : "2026-09-07";
if (!source)
  throw new Error(
    "usage: tailwind-compat-generate.mjs --source saved-tailwind-build-response.html",
  );
const manifest = generate({ source, date });
validate(manifest);
if (process.argv.includes("--write")) {
  writeFileSync(
    resolve(root, "spec/tailwind-compat.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
} else {
  process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
}
