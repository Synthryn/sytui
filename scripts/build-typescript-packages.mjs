#!/usr/bin/env node

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { buildPackages } from "./build-packages.mjs";
import { buildStyleBundle } from "./build-style-bundle.mjs";

const invokedPath =
  process.argv[1] === undefined ? undefined : pathToFileURL(resolve(process.argv[1])).href;
if (invokedPath === import.meta.url) {
  try {
    if (process.argv.length > 2) {
      throw new Error("TypeScript package build does not accept options");
    }
    buildPackages({ script: "build:typescript" });
    buildStyleBundle();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`build:typescript: ${message}\n`);
    process.exitCode = 1;
  }
}
