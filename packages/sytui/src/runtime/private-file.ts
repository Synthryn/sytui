import { lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** The file is trusted only when this user alone can write it and the directory holding it. */
function privateToUser(file: string): boolean {
  const uid = process.getuid?.();
  if (uid === undefined) return false;
  const stats = lstatSync(file, { throwIfNoEntry: false });
  const directory = lstatSync(dirname(file), { throwIfNoEntry: false });
  return (
    stats !== undefined &&
    directory !== undefined &&
    stats.isFile() &&
    stats.uid === uid &&
    (stats.mode & 0o077) === 0 &&
    directory.isDirectory() &&
    directory.uid === uid &&
    (directory.mode & 0o022) === 0
  );
}

/** The text of a cache file only this user can have written, or undefined when absent or not private. */
export function readPrivateFile(file: string): string | undefined {
  return privateToUser(file) ? readFileSync(file, "utf8") : undefined;
}

/** Replaces `file` atomically with `body`, readable by this user only; creates the directory (`0700`). */
export function writePrivateFile(file: string, body: string): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, body, { mode: 0o600 });
  renameSync(temporary, file);
}
