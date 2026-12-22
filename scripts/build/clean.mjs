#!/usr/bin/env node

import { existsSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function removeIfPresent(path) {
  if (!existsSync(path)) return;
  rmSync(path, { force: true, recursive: true });
  process.stdout.write(`clean: ${path.slice(ROOT.length + 1)}\n`);
}

const PACKAGES = join(ROOT, "packages");
for (const entry of readdirSync(PACKAGES, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  removeIfPresent(join(PACKAGES, entry.name, "dist"));
  removeIfPresent(join(PACKAGES, entry.name, "coverage"));
}

removeIfPresent(join(ROOT, "showcase", "dist"));
removeIfPresent(join(ROOT, "showcase", "coverage"));
removeIfPresent(join(ROOT, "dist", "packaged-closure"));
removeIfPresent(join(ROOT, ".cache"));
removeIfPresent(join(ROOT, "coverage"));
