#!/usr/bin/env node

// Makes a folder that tries programs in a pane on a computer with only Node on it: the packed
// SyTUI of a packaged closure, the third-party packages it needs, and the check itself.
//
//   node scripts/release/pane-check-bundle.mjs <packaged closure> <new folder>
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { packExternalDependencies } from "./offline-consumer-packages.mjs";
import { packagedClosureArchives, sourceRevision } from "./packaged-closure.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const PACKAGE = "@synthryn/sytui";
const PROGRAMS = ["windows-pane-check.mjs", "windows-pane-smoke.mjs", "windows-pane-app.mjs"];

function bundle(closure, output) {
  const revision = sourceRevision(ROOT);
  const archive = packagedClosureArchives(closure, [PACKAGE], {
    expectedSourceRevision: revision,
  }).get(PACKAGE);
  const packages = join(output, "packages");
  mkdirSync(output);
  mkdirSync(packages);
  copyFileSync(archive, join(packages, basename(archive)));
  const files = { [PACKAGE]: archive, ...packExternalDependencies([PACKAGE], packages) };
  // Relative, so the folder works wherever it is unpacked.
  const dependencies = Object.fromEntries(
    Object.entries(files).map(([name, file]) => [name, `file:packages/${basename(file)}`]),
  );
  for (const name of PROGRAMS) {
    copyFileSync(join(ROOT, "packages/sytui/test/host", name), join(output, name));
  }
  const { engines } = JSON.parse(readFileSync(join(ROOT, "packages/sytui/package.json"), "utf8"));
  const manifest = {
    name: "sytui-pane-check",
    private: true,
    type: "module",
    sourceRevision: revision,
    engines: { node: engines.node },
    dependencies,
  };
  writeFileSync(join(output, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return Object.keys(dependencies).length;
}

const [closure, output] = process.argv.slice(2);
if (closure === undefined || output === undefined) {
  throw new Error("usage: pane-check-bundle.mjs <packaged closure> <new folder>");
}
const count = bundle(resolve(closure), resolve(output));
process.stdout.write(`pane check: ${count} packages in ${resolve(output)}\n`);
