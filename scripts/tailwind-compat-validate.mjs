#!/usr/bin/env node

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { sourceOverridesFromArgs, validate } from "./tailwind-compat.mjs";

const root = resolve(new URL("..", import.meta.url).pathname);
const sourceIndex = process.argv.indexOf("--source");
const source = sourceIndex >= 0 ? process.argv[sourceIndex + 1] : null;
const sources = sourceOverridesFromArgs();
if (source) sources["tailwind.build"] = source;
const manifest = JSON.parse(readFileSync(resolve(root, "spec/tailwind-compat.json"), "utf8"));
const result = validate(manifest, { sources });
console.log(
  `tailwind compatibility: ${result.entries} unique entries, ${result.listings} listings, ${result.namespaces} v4 namespaces, ${result.variants} variants`,
);
