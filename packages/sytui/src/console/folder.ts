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
import { dirname, join } from "node:path";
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
import type { AppRecord } from "./schema.ts";

export { ConsoleFolderError, type ConsoleEndpoint };

/** Where the apps of one user are found. */
export interface ConsolePlace {
  readonly folder: string;
  readonly uid: number;
  /** Without following a link, which is `other`; null when nothing is there. */
  readonly look: (path: string) => Found | null;
}

/**
 * Another folder than the user's own, for tests. The default is short and fixed: a socket path holds
 * about a hundred characters, and `$TMPDIR` differs between the shells of one user.
 */
export const consoleFolder: { current: string | null } = { current: null };

/** Throws on a platform where nobody can tell whose a file is. */
export function consolePlace(): ConsolePlace {
  const uid = process.getuid?.();
  if (uid === undefined) throw new ConsoleFolderError("this system has no user ids");
  return {
    folder: consoleFolder.current ?? `/tmp/sytui-${uid}`,
    uid,
    look: lookAt,
  };
}

/** The identity of the folder, null without one; throws where anybody else could have a hand in it. */
function checkFolder({ folder, uid, look }: ConsolePlace): string | null {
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
function makeFolder(place: ConsolePlace): string {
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

function pathOf({ folder }: ConsolePlace, pid: number, kind: Kind): string {
  return join(folder, `${pid}.${kind}`);
}

/** Whether this user's own socket or file is there; a link, or anything else, is not. */
function isOwn(place: ConsolePlace, pid: number, kind: Kind): boolean {
  const found = place.look(pathOf(place, pid, kind));
  return found?.kind === KINDS[kind] && found.uid === place.uid;
}

/** Removes them from the folder of this identity only: one put in its place since is not touched. */
function removeOwn(place: ConsolePlace, pid: number, identity: string): void {
  for (const kind of ["sock", "json"] as const) {
    try {
      const folder = place.look(place.folder);
      if (folder?.kind !== "folder" || folder.identity !== identity) return;
      if (folder.uid === place.uid && isOwn(place, pid, kind)) {
        unlinkSync(pathOf(place, pid, kind));
      }
    } catch {
      // Gone already, or no longer writable: the next start tries again.
    }
  }
}

/** Listens for viewers and tells where; throws, leaving nothing behind, where that is not safe. */
export async function openEndpoint(
  place: ConsolePlace,
  app: AppRecord,
  welcome: (viewer: Socket) => void,
): Promise<ConsoleEndpoint> {
  const identity = makeFolder(place);
  const { pid } = app;
  // An earlier process had this number, or it lives in another container that shares the folder.
  if (isOwn(place, pid, "sock") && (await isAnswered(place, pid))) {
    throw new ConsoleFolderError(`another app uses ${pathOf(place, pid, "sock")}`);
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
  const identity = checkFolder(place);
  if (identity === null) return [];
  const pids = new Set(
    readdirSync(place.folder).flatMap((name) => {
      const pid = /^([1-9]\d{0,9})\.(?:sock|json)$/u.exec(name)?.[1];
      return pid === undefined ? [] : [Number(pid)];
    }),
  );
  const found = await Promise.all(
    [...pids].map(async (pid) => {
      if (isOwn(place, pid, "sock") && (await isAnswered(place, pid))) return readApp(place, pid);
      // A process that lives keeps its files: it may be starting, or have too many viewers waiting.
      if (!isAlive(pid)) removeOwn(place, pid, identity);
      return null;
    }),
  );
  return found.filter((app) => app !== null).toSorted(byStart);
}

/** A connection to the app; what comes of it is told by its events. */
export function connectTo(place: ConsolePlace, pid: number): Socket {
  if (checkFolder(place) === null || !isOwn(place, pid, "sock")) {
    throw new ConsoleFolderError(`the app with pid ${pid} is gone`);
  }
  return connect({ path: pathOf(place, pid, "sock") });
}

/** False only when nobody listens at the socket: that is a dead app, a stuck one is still there. */
function isAnswered(place: ConsolePlace, pid: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = connect({ path: pathOf(place, pid, "sock") });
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
function readApp(place: ConsolePlace, pid: number): AppRecord | null {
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
