// The shipped (non-test) TypeScript and Rust sources the reference scans read.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = fileURLToPath(new URL("../..", import.meta.url));

const TEST_PATH = /(?:\.test\.|\/tests?\/|tests\.rs$|_tests?\.rs$|\/benches\/|\.d\.ts$)/u;

function shipped(path) {
  return !TEST_PATH.test(path) && /\.(?:ts|tsx|rs)$/u.test(path);
}

export function sourceFiles() {
  return execFileSync("git", ["ls-files", "packages/sytui/src", ":(glob)crates/*/src/**"], {
    cwd: ROOT,
    encoding: "utf8",
  })
    .split("\n")
    .filter((path) => path !== "" && shipped(path));
}

export function readSource(path) {
  return readFileSync(join(ROOT, path), "utf8");
}
