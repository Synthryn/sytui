/** Synchronous writes that must still happen when the process ends. */
const pendingSaves = new Set<() => void>();
let exitHooked = false;

/** Runs every save that has not run or been cancelled; for a path that ends without `exit` listeners. */
export function runExitSaves(): void {
  pendingSaves.forEach((save) => save());
}

/** Runs `save` when the process exits unless it was cancelled before. */
export function saveAtExit(save: () => void): void {
  if (!exitHooked) {
    exitHooked = true;
    process.once("exit", runExitSaves);
  }
  pendingSaves.add(save);
}

export function cancelExitSave(save: () => void): void {
  pendingSaves.delete(save);
}
