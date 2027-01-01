import { lstatSync, type BigIntStats } from "node:fs";
import { count, fields, oneOf, text, time } from "./log-fields.ts";
import { CONSOLE_VERSION, type AppRecord } from "./schema.ts";

/** Why no console can be made or read, in the words the user gets. */
export class ConsoleFolderError extends Error {
  override readonly name = "ConsoleFolderError";
}

export interface ConsoleEndpoint {
  /** Settles once viewers can come; rejects, leaving nothing behind, where that is not safe. */
  readonly ready: Promise<void>;
  close(): void;
}

/** What is at a path. */
export interface Found {
  readonly kind: "folder" | "socket" | "file" | "other";
  readonly uid: number;
  readonly mode: number;
  /** Differs for another folder or file at the same path. */
  readonly identity: string;
}

/**
 * With `bigint` for a reason: after any other synchronous look at a socket, `realpathSync` of Node
 * 22 to 26 takes links for folders, and the app's next `require` loads a second copy of a package.
 */
export function lookAt(path: string): Found | null {
  const found = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (found === undefined) return null;
  return {
    kind: found.isDirectory()
      ? "folder"
      : found.isSocket()
        ? "socket"
        : found.isFile()
          ? "file"
          : "other",
    uid: Number(found.uid),
    mode: Number(found.mode),
    identity: identityOf(found),
  };
}

export function identityOf({ dev, ino }: BigIntStats): string {
  return `${dev}:${ino}`;
}

/** What an app says of itself in the text of its file; throws where no app wrote that. */
export function appIn(body: string, pid: number): AppRecord {
  const app = fields(JSON.parse(body));
  return {
    v: oneOf(CONSOLE_VERSION)(app["v"]),
    type: oneOf("app")(app["type"]),
    app: text(app["app"]),
    pid: oneOf(pid)(count(app["pid"])),
    folder: text(app["folder"]),
    command: text(app["command"]),
    started: time(app["started"]),
  };
}

export function byStart(first: AppRecord, second: AppRecord): number {
  return first.started.localeCompare(second.started);
}

/** An app's file is a few hundred bytes. */
export const LONGEST_FILE = 16_384;

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (cause: unknown) {
    return codeOf(cause) !== "ESRCH";
  }
}

export function codeOf(cause: unknown): unknown {
  return cause instanceof Error && "code" in cause ? cause.code : undefined;
}
