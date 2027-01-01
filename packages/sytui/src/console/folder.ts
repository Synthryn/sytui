import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { dirname, join, win32 } from "node:path";
import { environmentValue } from "../env/env.ts";
import {
  appIn,
  byStart,
  codeOf,
  ConsoleFolderError,
  isAlive,
  LONGEST_FILE,
  lookAt,
  type ConsoleEndpoint,
  type Found,
} from "./folder-shared.ts";
import { PipePlace } from "./folder-windows.ts";
import type { AppRecord } from "./schema.ts";

export { ConsoleFolderError, type ConsoleEndpoint };

/** Where the apps of one user are found on a system with Unix sockets and owner ids. */
export interface UnixPlace {
  readonly folder: string;
  readonly uid: number;
  /** Without following a link, which is `other`; null when nothing is there. */
  readonly look: (path: string) => Found | null;
}

export type ConsolePlace = UnixPlace | PipePlace;

/**
 * Another folder than the user's own, for tests. The default is short and fixed: a socket path holds
 * about a hundred characters, and `$TMPDIR` differs between the shells of one user.
 */
export const consoleFolder: { current: string | null } = { current: null };

const DRIVE = /^[a-z]:[\\/]/iu;

/** Where a Windows user keeps what stays on this computer; throws where it does not. */
function localFolder(): string {
  const local = environmentValue("LOCALAPPDATA") ?? "";
  if (!win32.isAbsolute(local)) {
    throw new ConsoleFolderError(
      "the folder for running apps is not known: LOCALAPPDATA is not set",
    );
  }
  let real = local;
  try {
    // A junction or the letter of a drive can stand for a folder of another computer.
    if (DRIVE.test(local)) real = realpathSync.native(local);
  } catch (cause: unknown) {
    throw new ConsoleFolderError(`${local} is not used: it cannot be read`, { cause });
  }
  if (!DRIVE.test(real)) {
    throw new ConsoleFolderError(`${local} is not used: it is not on a drive of this computer`);
  }
  return real;
}

/** Throws on a platform where nobody can tell whose a file is. */
export function consolePlace(): ConsolePlace {
  if (process.platform === "win32") {
    return new PipePlace(consoleFolder.current ?? join(localFolder(), "sytui", "console"));
  }
  const uid = process.getuid?.();
  if (uid === undefined) throw new ConsoleFolderError("this system has no user ids");
  return {
    folder: consoleFolder.current ?? `/tmp/sytui-${uid}`,
    uid,
    look: lookAt,
  };
}

/** The identity of the folder, null without one; throws where anybody else could have a hand in it. */
function checkFolder({ folder, uid, look }: UnixPlace): string | null {
  const found = look(folder);
  if (found === null) return null;
  if (found.kind !== "folder") {
    throw new ConsoleFolderError(`${folder} is not used: it is a link or no folder`);
  }
  if (found.uid !== uid) {
    throw new ConsoleFolderError(`${folder} is not used: it belongs to another user`);
  }
  if ((found.mode & 0o077) !== 0) {
    throw new ConsoleFolderError(
      `${folder} is not used: other users have rights on it; run chmod 700 ${folder}`,
    );
  }
  // Its owner can put another folder in this one's place, and without the sticky bit others can too.
  const parent = look(realpathSync(dirname(folder)));
  if (
    parent === null ||
    (parent.uid !== 0 && parent.uid !== uid) ||
    ((parent.mode & 0o022) !== 0 && (parent.mode & 0o1000) === 0)
  ) {
    throw new ConsoleFolderError(
      `${folder} is not used: other users can replace it in ${dirname(folder)}`,
    );
  }
  return found.identity;
}

/** Whoever comes first to a shared folder owns what it makes there, so the check follows. */
function makeFolder(place: UnixPlace): string {
  try {
    mkdirSync(place.folder, { mode: 0o700 });
  } catch (cause: unknown) {
    if (codeOf(cause) !== "EEXIST") throw cause;
  }
  const identity = checkFolder(place);
  if (identity === null) throw new ConsoleFolderError(`${place.folder} was removed`);
  return identity;
}

const KINDS = { sock: "socket", json: "file" } as const;
type Kind = keyof typeof KINDS;

function pathOf({ folder }: UnixPlace, pid: number, kind: Kind): string {
  return join(folder, `${pid}.${kind}`);
}

/** Whether this user's own socket or file is there; a link, or anything else, is not. */
function isOwn(place: UnixPlace, path: string, kind: Kind): boolean {
  const found = place.look(path);
  return found?.kind === KINDS[kind] && found.uid === place.uid;
}

function removeOwn(place: UnixPlace, pid: number, identity: string): void {
  for (const kind of ["sock", "json"] as const) {
    removePath(place, pathOf(place, pid, kind), kind, identity);
  }
}

/** Removes it from the folder of this identity only: one put in its place since is not touched. */
function removePath(place: UnixPlace, path: string, kind: Kind, identity: string): void {
  try {
    const folder = place.look(place.folder);
    if (folder?.kind !== "folder" || folder.identity !== identity) return;
    if (folder.uid === place.uid && isOwn(place, path, kind)) unlinkSync(path);
  } catch {
    // Gone already, or no longer writable: the next start tries again.
  }
}

/** Listens for viewers and tells where; throws, leaving nothing behind, where that is not safe. */
export async function openEndpoint(
  place: ConsolePlace,
  app: AppRecord,
  welcome: (viewer: Socket) => void,
): Promise<ConsoleEndpoint> {
  if (place instanceof PipePlace) return place.open(app, welcome);
  const identity = makeFolder(place);
  const { pid } = app;
  // An earlier process had this number, or it lives in another container that shares the folder.
  const own = pathOf(place, pid, "sock");
  if (isOwn(place, own, "sock") && (await isAnswered(own))) {
    throw new ConsoleFolderError(`another app uses ${own}`);
  }
  removeOwn(place, pid, identity);
  for (const kind of ["sock", "json"] as const) {
    const path = pathOf(place, pid, kind);
    if (place.look(path) !== null) {
      throw new ConsoleFolderError(`${path} is in the way: it is a link or not this user's`);
    }
  }
  // Half-open: a viewer that closes its own side after the request still gets the answer.
  const server = createServer({ allowHalfOpen: true }, welcome);
  const listening = Promise.withResolvers<void>();
  server.once("error", listening.reject);
  // Exclusive: a cluster's workers would otherwise all share the socket of the first.
  // Node removes the path it was given when the server or the process ends, whatever is there then.
  // So it gets a name that stands for nothing, and the socket is moved to its own.
  const given = join(place.folder, `${pid}.${randomBytes(4).toString("hex")}`);
  server.listen({ path: given, exclusive: true }, listening.resolve);
  server.unref();
  await listening.promise;
  server.on("error", () => undefined);
  const remove = (): void => removeOwn(place, pid, identity);
  try {
    chmodSync(given, 0o600);
    renameSync(given, pathOf(place, pid, "sock"));
    writeNew(pathOf(place, pid, "json"), `${JSON.stringify(app)}\n`);
  } catch (cause: unknown) {
    server.close();
    remove();
    throw cause;
  }
  process.once("exit", remove);
  return {
    ready: Promise.resolve(),
    close: () => {
      process.off("exit", remove);
      server.close();
      remove();
    },
  };
}

function writeNew(path: string, body: string): void {
  const descriptor = openSync(
    path,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
    0o600,
  );
  try {
    writeSync(descriptor, body);
  } finally {
    closeSync(descriptor);
  }
}

/** The running apps, oldest first. Files of this user's dead apps are removed on the way. */
export async function findApps(place: ConsolePlace): Promise<AppRecord[]> {
  if (place instanceof PipePlace) return await place.find();
  const identity = checkFolder(place);
  if (identity === null) return [];
  const names = readdirSync(place.folder);
  await removeUnnamed(place, names, identity);
  const pids = new Set(
    names.flatMap((name) => {
      const pid = /^([1-9]\d{0,9})\.(?:sock|json)$/u.exec(name)?.[1];
      return pid === undefined ? [] : [Number(pid)];
    }),
  );
  const found = await Promise.all(
    [...pids].map(async (pid) => {
      const path = pathOf(place, pid, "sock");
      if (isOwn(place, path, "sock") && (await isAnswered(path))) return readApp(place, pid);
      // A process that lives keeps its files: it may be starting, or have too many viewers waiting.
      if (!isAlive(pid)) removeOwn(place, pid, identity);
      return null;
    }),
  );
  return found.filter((app) => app !== null).toSorted(byStart);
}

/** Removes the sockets of apps that were killed before they gave them their name. */
async function removeUnnamed(
  place: UnixPlace,
  names: readonly string[],
  identity: string,
): Promise<void> {
  for (const name of names) {
    const pid = /^([1-9]\d{0,9})\.[\da-f]{8}$/u.exec(name)?.[1];
    if (pid === undefined || isAlive(Number(pid))) continue;
    const path = join(place.folder, name);
    // Its process can also live in another container that shares the folder.
    if (isOwn(place, path, "sock") && !(await isAnswered(path))) {
      removePath(place, path, "sock", identity);
    }
  }
}

/** Removes what dead apps left. */
export async function cleanFolder(place: ConsolePlace): Promise<void> {
  // A pipe's endpoint does it when it opens, where Windows has just told about the folder.
  if (!(place instanceof PipePlace)) await findApps(place);
}

/** A connection to the app; what comes of it is told by its events. */
export async function connectTo(
  place: ConsolePlace,
  pid: number,
  timeoutMs: number,
): Promise<Socket> {
  if (place instanceof PipePlace) return await place.connect(pid, timeoutMs);
  if (checkFolder(place) === null || !isOwn(place, pathOf(place, pid, "sock"), "sock")) {
    throw new ConsoleFolderError(`the app with pid ${pid} is gone`);
  }
  const socket = connect({ path: pathOf(place, pid, "sock") });
  // It can fail before its reader listens, who still hears of it then.
  socket.on("error", () => undefined);
  return socket;
}

/** False only when nobody listens at the socket: that is a dead app, a stuck one is still there. */
function isAnswered(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = connect({ path });
    probe.once("connect", () => {
      resolve(true);
      probe.destroy();
    });
    probe.on("error", (cause) => {
      const code = codeOf(cause);
      resolve(code !== "ECONNREFUSED" && code !== "ENOENT");
    });
  });
}

/** What the app says of itself; null where its file is not as an app writes it. */
function readApp(place: UnixPlace, pid: number): AppRecord | null {
  let descriptor: number | null = null;
  try {
    descriptor = openSync(
      pathOf(place, pid, "json"),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    const found = fstatSync(descriptor);
    if (!found.isFile() || found.uid !== place.uid || (found.mode & 0o077) !== 0) return null;
    if (found.size > LONGEST_FILE) return null;
    return appIn(readFileSync(descriptor, "utf8"), pid);
  } catch {
    return null;
  } finally {
    if (descriptor !== null) closeSync(descriptor);
  }
}
