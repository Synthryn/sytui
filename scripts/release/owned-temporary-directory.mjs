import { mkdtempSync, rmSync } from "node:fs";
import { constants as osConstants, tmpdir } from "node:os";
import { join } from "node:path";

const owned = new Set();

// A killed run (timeout, Ctrl-C) never reaches "exit", so the signals that end it clean up too.
function removeAll() {
  for (const directory of owned) rmSync(directory, { force: true, recursive: true });
  owned.clear();
}

process.once("exit", removeAll);
for (const signal of ["SIGHUP", "SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    removeAll();
    process.exit(128 + osConstants.signals[signal]);
  });
}

export function createOwnedDirectory(prefix, root = tmpdir()) {
  const directory = mkdtempSync(join(root, prefix));
  owned.add(directory);
  return directory;
}

export function removeOwnedDirectory(directory) {
  owned.delete(directory);
  rmSync(directory, { force: true, recursive: true });
}
