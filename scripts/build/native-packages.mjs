#!/usr/bin/env node
// Stages the per-platform native packages (`native/<cell>`, `@synthryn/sytui-<cell>`, D-16) from the
// host's own native build output. Each package receives the same trust-root layout the host
// loader verifies in the workspace (`dist/native/**`, `native-artifacts.json`, notices), minus
// the other cells' binaries. A cell that was not built on this machine is left empty, so the
// loader falls back to the in-repo build.

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const ROOT_FILES = Object.freeze(["native-artifacts.json", "LICENSE", "THIRD-PARTY-NOTICES"]);

const NOTICE = "THIRD-PARTY-NOTICES";

/** The repository root legal files are canonical; packages that list them receive an untracked copy. */
export function syncPackageNotices(root = ROOT) {
  const packagesRoot = join(root, "packages");
  if (!existsSync(packagesRoot)) return;
  for (const entry of readdirSync(packagesRoot, { withFileTypes: true })) {
    const manifestPath = join(packagesRoot, entry.name, "package.json");
    if (!entry.isDirectory() || !existsSync(manifestPath)) continue;
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    for (const file of ["LICENSE", NOTICE]) {
      if (Array.isArray(manifest.files) && manifest.files.includes(file)) {
        copyFileSync(join(root, file), join(packagesRoot, entry.name, file));
      }
    }
  }
}

/** Returns the ids of the cells whose package now carries an artifact. */
export function stageNativePackages(root = ROOT) {
  const hostRoot = join(root, "packages/sytui");
  const config = JSON.parse(readFileSync(join(hostRoot, "native-artifacts.json"), "utf8"));
  const hostNative = join(hostRoot, "dist/native");
  const staged = [];
  for (const cell of config.cells) {
    const packageRoot = join(root, "native", cell.id);
    rmSync(join(packageRoot, "dist"), { recursive: true, force: true });
    for (const file of ROOT_FILES) rmSync(join(packageRoot, file), { force: true });
    if (!existsSync(join(hostRoot, cell.artifact))) continue;
    const destination = join(packageRoot, "dist/native");
    mkdirSync(destination, { recursive: true });
    for (const entry of readdirSync(hostNative, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      // Binaries belong to their own cell; every record and sidecar stays with all of them.
      if (entry.name.endsWith(".node") && entry.name !== basename(cell.artifact)) continue;
      copyFileSync(join(hostNative, entry.name), join(destination, entry.name));
    }
    for (const file of ROOT_FILES) {
      copyFileSync(join(file === NOTICE ? root : hostRoot, file), join(packageRoot, file));
    }
    staged.push(cell.id);
  }
  process.stdout.write(
    `native packages: ${staged.length > 0 ? staged.join(", ") : "none staged"}\n`,
  );
  return staged;
}

const invokedPath =
  process.argv[1] === undefined ? undefined : pathToFileURL(resolve(process.argv[1])).href;
if (invokedPath === import.meta.url) {
  try {
    const [command] = process.argv.slice(2);
    if (command === "notices") syncPackageNotices();
    else if (command === undefined) stageNativePackages();
    else throw new Error(`unknown command: ${command}`);
  } catch (error) {
    process.stderr.write(
      `native packages: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
