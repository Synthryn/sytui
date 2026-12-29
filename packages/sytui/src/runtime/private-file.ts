import {
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";

/** The file is trusted only when this user alone can write it and the directory holding it. */
function privateToUser(file: string): boolean {
  const uid = process.getuid?.();
  if (uid === undefined) return inLocalAppData(file);
  const stats = lstatSync(file, { throwIfNoEntry: false });
  return (
    stats !== undefined &&
    stats.isFile() &&
    stats.uid === uid &&
    (stats.mode & 0o077) === 0 &&
    privateDirectory(dirname(file))
  );
}

/** Whether only this user can put files into `directory`. */
function privateDirectory(directory: string): boolean {
  const uid = process.getuid?.();
  if (uid === undefined) {
    const local = join(homedir(), "AppData", "Local");
    return isInside(local, directory) || realpathSync.native(directory) === local;
  }
  const stats = lstatSync(directory, { throwIfNoEntry: false });
  return (
    stats !== undefined && stats.isDirectory() && stats.uid === uid && (stats.mode & 0o022) === 0
  );
}

/**
 * Windows has no owner ids or mode bits to ask. The default access list of the user's own
 * application data folder keeps other users out, so only a regular file really inside it (links
 * resolved) is trusted.
 */
function inLocalAppData(file: string): boolean {
  if (lstatSync(file, { throwIfNoEntry: false })?.isFile() !== true) return false;
  return isInside(join(homedir(), "AppData", "Local"), file);
}

function isInside(root: string, file: string): boolean {
  if (lstatSync(root, { throwIfNoEntry: false }) === undefined) return false;
  const path = relative(realpathSync.native(root), realpathSync.native(file));
  return path !== "" && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

/**
 * Whether an unchanged file identity proves unchanged bytes. Elsewhere no unprivileged process can
 * set a ctime; on Windows whoever can write a file can set all its times, so the identity counts
 * only inside the user's profile folder, which other users cannot write to by default.
 */
export function identityProvesContent(file: string): boolean {
  return process.getuid !== undefined || isInside(homedir(), file);
}

/**
 * The text of a cache file only this user can have written, or undefined when absent or not private;
 * `refused` is told why a file that is there was not read.
 */
export function readPrivateFile(
  file: string,
  refused?: (reason: Error) => void,
): string | undefined {
  if (privateToUser(file)) return readFileSync(file, "utf8");
  if (lstatSync(file, { throwIfNoEntry: false }) !== undefined) {
    refused?.(
      new Error(
        `${file} is ignored: only this user may own and write it, and its directory must not be writable by others (on Windows it must be inside AppData\\Local)`,
      ),
    );
  }
  return undefined;
}

/**
 * Replaces `file` atomically with `body`, readable by this user only; creates the directory
 * (`0700`). Throws, writing nothing, where others could write into the directory.
 */
export function writePrivateFile(file: string, body: string): void {
  const directory = dirname(file);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!privateDirectory(directory)) {
    throw new Error(`${file} is not written: ${directory} is not this user's alone`);
  }
  const temporary = `${file}.${randomUUID()}.tmp`;
  writeFileSync(temporary, body, { mode: 0o600, flag: "wx" });
  renameSync(temporary, file);
}
