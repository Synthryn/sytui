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

/** Adopts a directory so it is removed with the process even when a signal or error ends it. */
export function ownDirectory(directory) {
  owned.add(directory);
  return directory;
}

export function createOwnedDirectory(prefix, root = tmpdir()) {
  return ownDirectory(mkdtempSync(join(root, prefix)));
}

export function removeOwnedDirectory(directory) {
  owned.delete(directory);
  rmSync(directory, { force: true, recursive: true });
}
