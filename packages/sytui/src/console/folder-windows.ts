import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { connect, createServer, type Server, type Socket } from "node:net";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { askWindows, privateFiles, type AccessQuestion, type AskAccess } from "./folder-access.ts";
import { ConsoleGate, greetApp, randomText, type PipeSecret } from "./folder-proof.ts";
import {
  appIn,
  byStart,
  codeOf,
  ConsoleFolderError,
  identityOf,
  isAlive,
  LONGEST_FILE,
  lookAt,
  type ConsoleEndpoint,
} from "./folder-shared.ts";
import { fields } from "./log-fields.ts";
import { REAL_CLOCK, type ConsoleClock } from "./log-clock.ts";
import type { AppRecord } from "./schema.ts";

/** What of Windows a test puts its own in place of. */
export interface PipeSystem {
  readonly ask: AskAccess;
  /** Where the pipe of this name is listened at. */
  readonly address: (pipe: string) => string;
  readonly dial: (pipe: string) => Socket;
  readonly clock: ConsoleClock;
}

/**
 * How much of an answer may wait in the reader. Node reads 64 KiB of a pipe at once; with its usual
 * mark of 64 KiB a full piece stops the reading and the next step of the reader starts it again, all
 * while that piece is handed over. Node then waits for ever in a call that blocks the process, where
 * no time limit runs. With a higher mark reading stops only while the reader waits for something else.
 */
const READ_AHEAD = { highWaterMark: 1_048_576 };

const WINDOWS: PipeSystem = {
  ask: askWindows,
  address: (pipe) => pipe,
  dial: (pipe) => connect({ path: pipe, ...READ_AHEAD }),
  clock: REAL_CLOCK,
};

/** A local pipe only: a name with a computer in it would send the user's login there. */
const PIPE = /^\\\\\.\\pipe\\sytui-[\w-]{43}$/u;

/** PowerShell starts in a second or so, and in several on a busy computer. */
const ASK_MS = 30_000;

/** A pipe that is there and not busy takes a connection at once, whatever its app is doing. */
const PROBE_MS = 500;

const RETRY_MS = 1000;

/** What an app wrote into its file. */
interface AppFile {
  readonly app: AppRecord;
  readonly known: PipeSecret;
  /** When its process started, as Windows tells it: with the pid that is one process only. */
  readonly process: string;
}

/**
 * Where the apps of one user are found on Windows. Node makes pipes that everybody may open to read,
 * and their names can be listed. So each app has a pipe and a secret of its own, in a file that only
 * this user can read, and both ends prove that they know it.
 */
export class PipePlace {
  readonly folder: string;
  readonly #system: PipeSystem;
  readonly #found = new Map<number, AppFile>();

  constructor(folder: string, system: Partial<PipeSystem> = {}) {
    this.folder = folder;
    this.#system = { ...WINDOWS, ...system };
  }

  /** Returns at once: Windows takes its time to tell about the folder, and the app does not wait. */
  open(app: AppRecord, welcome: (viewer: Socket) => void): ConsoleEndpoint {
    const known = { pipe: `\\\\.\\pipe\\sytui-${randomText()}`, secret: randomText() };
    const gate = new ConsoleGate(known, this.#system.clock, welcome);
    let question: AccessQuestion | null = null;
    let server: Server | null = null;
    let file: string | null = null;
    let closed = false;
    const clear = (): boolean => {
      question?.stop();
      return this.#remove(app.pid, file);
    };
    // The file goes first. While another program holds it, viewers still follow it to the pipe, and
    // once that is free anybody could listen there: so it stays taken, and nobody gets through.
    const release = (): void => {
      if (!clear() && server !== null) {
        this.#system.clock.after(RETRY_MS, release);
        return;
      }
      process.off("exit", clear);
      server?.close();
    };
    const close = (): void => {
      if (closed) return;
      closed = true;
      gate.close();
      release();
    };
    const start = async (): Promise<void> => {
      // One of this number is of an app that ended.
      this.#remove(app.pid);
      // Windows makes what is missing, and would make it where a link leads.
      this.#isThere();
      question = this.#system.ask(this.folder, app.pid);
      question.unref();
      const files = privateFiles(await this.#answerTo(question), this.folder);
      question = null;
      const started = files.get(app.pid) ?? null;
      // Looked at now, when only this user can change the folder any more.
      const made = this.#isThere() ? lookAt(this.#path(app.pid)) : null;
      if (made?.kind !== "file" || started === null) {
        throw new ConsoleFolderError(`${this.#path(app.pid)} is not used: it is not private`);
      }
      file = made.identity;
      this.#removeDead();
      if (closed) return;
      // Half-open as on Unix, where a viewer may close its own side first.
      server = createServer({ allowHalfOpen: true }, gate.admit);
      await listen(server, this.#system.address(known.pipe));
      if (closed) return;
      const body = `${JSON.stringify({ ...app, ...known, process: started })}\n`;
      fill(this.#path(app.pid), made.identity, body);
    };
    process.once("exit", clear);
    return {
      ready: start().catch((cause: unknown) => {
        // A question that was stopped is how the start of a closed app ends.
        if (closed) return;
        close();
        throw cause;
      }),
      close,
    };
  }

  /** The running apps, oldest first. Files of this user's dead apps are removed on the way. */
  async find(): Promise<AppRecord[]> {
    this.#found.clear();
    // Without any file nothing is read, and Windows need not be asked.
    if (!this.#isThere() || this.#pids().length === 0) return [];
    const answer = await this.#answerTo(this.#system.ask(this.folder, null));
    const files = privateFiles(answer, this.folder);
    if (!this.#isThere()) return [];
    this.#removeDead();
    const apps = await Promise.all(
      this.#pids().map(async (pid) => {
        // Null too for a process that Windows tells nothing about, which is then left alone.
        const started = files.get(pid) ?? null;
        const file = started === null ? null : this.#read(pid);
        if (file === null) return null;
        // Whoever listens at the pipe of an app that ended is somebody else, and a service could act
        // as the user who only connects to it. So a process that has the app's number by now is told
        // apart before. Without its pipe the app has closed its console: the pipe is made first.
        if (file.process !== started || !(await this.#isListenedAt(file.known.pipe))) {
          this.#remove(pid);
          return null;
        }
        this.#found.set(pid, file);
        return file.app;
      }),
    );
    return apps.filter((app) => app !== null).toSorted(byStart);
  }

  /** A connection to an app that has proved to be the one that wrote the file. */
  async connect(pid: number, timeoutMs: number): Promise<Socket> {
    if (!this.#found.has(pid)) await this.find();
    const file = this.#found.get(pid);
    // Read again: an app that closes its console removes the file before the pipe, and then anybody
    // can listen there.
    if (file === undefined || !isAlive(pid) || !isDeepStrictEqual(this.#read(pid), file)) {
      throw new ConsoleFolderError(`the app with pid ${pid} is gone`);
    }
    const { known } = file;
    const socket = this.#system.dial(known.pipe);
    socket.on("error", () => undefined);
    // Its end is not waited for: while all of a pipe is taken Windows holds a connection for half a
    // minute, and a socket that is destroyed meanwhile closes only after that.
    const proved = await this.#inTime(greetApp(socket, known), timeoutMs, () => {
      socket.destroy();
      return new ConsoleFolderError(
        `the app with pid ${pid} did not answer in ${timeoutMs / 1000} s: it is busy or stuck`,
      );
    });
    if (proved) return socket;
    socket.destroy();
    throw new ConsoleFolderError(
      `the app with pid ${pid} did not prove that it is the one that was started: nothing was asked`,
      { cause: socket.errored },
    );
  }

  #answerTo(question: AccessQuestion): Promise<string> {
    return this.#inTime(question.answer, ASK_MS, () => {
      question.stop();
      return new ConsoleFolderError(
        `${this.folder} is not used: Windows did not tell in ${ASK_MS / 1000} s who owns it`,
      );
    });
  }

  /** Fails with what `late` returns when `work` takes longer. */
  async #inTime<Value>(work: Promise<Value>, ms: number, late: () => Error): Promise<Value> {
    const over = Promise.withResolvers<never>();
    const timer = this.#system.clock.after(ms, () => over.reject(late()));
    try {
      return await Promise.race([work, over.promise]);
    } finally {
      timer.cancel();
    }
  }

  /** False only when there is no such pipe: that of a stuck app, or a busy one, is still there. */
  #isListenedAt(pipe: string): Promise<boolean> {
    return new Promise((resolve) => {
      const probe = this.#system.dial(pipe);
      const settle = (there: boolean): void => {
        timer.cancel();
        resolve(there);
        probe.destroy();
      };
      const timer = this.#system.clock.after(PROBE_MS, () => settle(true));
      probe.once("connect", () => settle(true));
      probe.on("error", (cause) => {
        const code = codeOf(cause);
        settle(code !== "ENOENT" && code !== "ECONNREFUSED");
      });
    });
  }

  #path(pid: number): string {
    return join(this.folder, `${pid}.json`);
  }

  /** False where nothing is; throws for a link, a junction or a file, there or right above. */
  #isThere(): boolean {
    for (const folder of [dirname(this.folder), this.folder]) {
      const found = lookAt(folder);
      if (found === null) return false;
      if (found.kind !== "folder") {
        throw new ConsoleFolderError(`${folder} is not used: it is a link or no folder`);
      }
    }
    return true;
  }

  #pids(): number[] {
    return readdirSync(this.folder).flatMap((name) => {
      const pid = /^([1-9]\d{0,9})\.json$/u.exec(name)?.[1];
      return pid === undefined ? [] : [Number(pid)];
    });
  }

  #removeDead(): void {
    for (const pid of this.#pids()) if (!isAlive(pid)) this.#remove(pid);
  }

  /** False when the file is still there; with an `identity`, another one at its place is not it. */
  #remove(pid: number, identity: string | null = null): boolean {
    try {
      const path = this.#path(pid);
      const found = lookAt(this.folder)?.kind === "folder" ? lookAt(path) : null;
      if (found?.kind !== "file" || (identity !== null && found.identity !== identity)) return true;
      unlinkSync(path);
      return true;
    } catch {
      return false;
    }
  }

  /** Null where the file is not as an app writes it, as while it starts. */
  #read(pid: number): AppFile | null {
    const path = this.#path(pid);
    let descriptor: number | null = null;
    try {
      if (lookAt(path)?.kind !== "file") return null;
      descriptor = openSync(path, constants.O_RDONLY);
      if (fstatSync(descriptor).size > LONGEST_FILE) return null;
      const body = readFileSync(descriptor, "utf8");
      const { pipe, secret, process: started } = fields(JSON.parse(body));
      if (typeof pipe !== "string" || !PIPE.test(pipe)) return null;
      if (typeof secret !== "string" || !/^[\w-]{43}$/u.test(secret)) return null;
      if (typeof started !== "string") return null;
      return { app: appIn(body, pid), known: { pipe, secret }, process: started };
    } catch {
      return null;
    } finally {
      if (descriptor !== null) closeSync(descriptor);
    }
  }
}

async function listen(server: Server, path: string): Promise<void> {
  const listening = Promise.withResolvers<void>();
  server.once("error", listening.reject);
  // Exclusive: a cluster's workers would otherwise all share the pipe of the first.
  server.listen({ path, exclusive: true }, listening.resolve);
  server.unref();
  await listening.promise;
  server.on("error", () => undefined);
}

/**
 * Writes into the file that Windows made for this app, with its access list already on it. Opening
 * follows a link that took its place, and an elevated app could then write over any file.
 */
function fill(path: string, identity: string, body: string): void {
  const descriptor = openSync(path, constants.O_WRONLY);
  try {
    if (identityOf(fstatSync(descriptor, { bigint: true })) !== identity) {
      throw new ConsoleFolderError(`${path} is not used: another file took its place`);
    }
    writeSync(descriptor, body);
  } finally {
    closeSync(descriptor);
  }
}
