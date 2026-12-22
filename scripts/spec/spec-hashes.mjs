import { createHash } from "node:crypto";
import { globSync, lstatSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(import.meta.dirname, "../..");
const LEDGER = "spec/artifact-hashes.json";
// Superseded revisions live in git history, not beside the current artifact.
const VERSIONED_COPY = /-\d+\.\d+\.json$/u;

function artifacts(root) {
  return globSync("spec/**/*", { cwd: root })
    .filter((path) => path !== LEDGER && lstatSync(join(root, path)).isFile())
    .toSorted();
}

function sha256(root, path) {
  const metadata = lstatSync(join(root, path));
  if (metadata.isSymbolicLink() || !metadata.isFile()) {
    throw new Error(`spec artifact must be a regular file: ${path}`);
  }
  return createHash("sha256")
    .update(readFileSync(join(root, path)))
    .digest("hex");
}

export function assertSpecHashes(root = ROOT) {
  const ledger = JSON.parse(readFileSync(join(root, LEDGER), "utf8"));
  const paths = artifacts(root);
  if (
    JSON.stringify(Object.keys(ledger).toSorted()) !== '["current","hashAlgorithm"]' ||
    ledger.hashAlgorithm !== "sha256" ||
    JSON.stringify(Object.keys(ledger.current).toSorted()) !== JSON.stringify(paths)
  ) {
    throw new Error("spec hash ledger does not close current artifacts");
  }
  for (const path of paths) {
    if (VERSIONED_COPY.test(path) || sha256(root, path) !== ledger.current[path]) {
      throw new Error(`spec artifact hash mismatch: ${path}`);
    }
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length === 3 && process.argv[2] === "--write") {
    const current = Object.fromEntries(artifacts(ROOT).map((path) => [path, sha256(ROOT, path)]));
    writeFileSync(
      join(ROOT, LEDGER),
      `${JSON.stringify({ hashAlgorithm: "sha256", current }, null, 2)}\n`,
    );
  } else if (process.argv.length === 2) {
    assertSpecHashes();
  } else {
    throw new Error("usage: spec-hashes.mjs [--write]");
  }
}
