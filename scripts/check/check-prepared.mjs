#!/usr/bin/env node

// Prepared-output bookkeeping for the parallel check graph. The "before build"
// identity captured by `capture` is handed to `record` through a state file so
// the two steps can run in separate processes around concurrent builds.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertPreparedOutputs,
  capturePreparedInputs,
  recordPreparedOutputs,
} from "./prepared-output.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const STATE_ENV = "SYTUI_CHECK_STATE";

function stateFile() {
  const path = process.env[STATE_ENV];
  if (path === undefined || path.length === 0) throw new Error(`${STATE_ENV} is not set`);
  return path;
}

try {
  const action = process.argv.length === 3 ? process.argv[2] : undefined;
  if (action === "capture") {
    writeFileSync(stateFile(), JSON.stringify(capturePreparedInputs(ROOT)));
  } else if (action === "record") {
    recordPreparedOutputs(ROOT, JSON.parse(readFileSync(stateFile(), "utf8")));
  } else if (action === "assert") {
    assertPreparedOutputs(ROOT);
  } else {
    throw new Error("usage: check-prepared.mjs capture|record|assert");
  }
} catch (error) {
  process.stderr.write(
    `check-prepared: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
}
