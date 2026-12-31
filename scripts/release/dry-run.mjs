#!/usr/bin/env node
// `pnpm run release:dry-run` (after the build): packs the current platform's package set and the showcase
// and draws with them from a clean consumer. Nothing is published.

import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "../..");
const out = join(ROOT, "dist/release-dry-run");
const stage = join(ROOT, "scripts/release/npm-stage.mjs");

rmSync(out, { force: true, recursive: true });
for (const command of ["natives", "main", "showcase", "verify"]) {
  execFileSync(process.execPath, [stage, command, `--out=${out}`], { cwd: ROOT, stdio: "inherit" });
}
