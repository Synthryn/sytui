#!/usr/bin/env node

import { existsSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const TARGETS = ["packages"];

function removeIfPresent(path) {
  if (!existsSync(path)) return;
  rmSync(path, { force: true, recursive: true });
  process.stdout.write(`clean: ${path.slice(ROOT.length + 1)}\n`);
}

for (const target of TARGETS) {
  const root = join(ROOT, target);
  if (!existsSync(root)) continue;
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    removeIfPresent(join(root, entry.name, "dist"));
    removeIfPresent(join(root, entry.name, "coverage"));
  }
}

removeIfPresent(join(ROOT, "showcase", "dist"));
removeIfPresent(join(ROOT, "showcase", "coverage"));
removeIfPresent(join(ROOT, "dist", "packaged-closure"));
removeIfPresent(join(ROOT, ".cache"));
removeIfPresent(join(ROOT, "coverage"));
