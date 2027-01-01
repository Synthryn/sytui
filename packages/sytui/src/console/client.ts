import type { Socket } from "node:net";
import { StringDecoder } from "node:string_decoder";
import type { Timer } from "../runtime/timers.ts";
import { readRecord } from "./client-records.ts";
import { connectTo, type ConsolePlace } from "./folder.ts";
import type { ConsoleClock } from "./log-clock.ts";
import { inline } from "./print.ts";
import { CONSOLE_LIMITS, type AnswerRecord, type ConsoleRequest } from "./schema.ts";

/** The app is there and no answer can be had of it. */
export class ConsoleClientError extends Error {
  override readonly name = "ConsoleClientError";
}

export interface AskOptions {
  readonly place: ConsolePlace;
  readonly clock: ConsoleClock;
  /** How long the app may take to answer. */
  readonly timeoutMs: number;
}

/** The greeting and the text around the records of one answer. */
const ROOM = 65_536;

/** How long a whole answer may be waited for, however steadily its parts come. */
const ANSWER_MS = CONSOLE_LIMITS.slowReaderMs;

/** What an answer to each request is made of. An app could send the rest without end. */
const BELONGS: Readonly<Record<ConsoleRequest["kind"], ReadonlySet<AnswerRecord["type"]>>> = {
  console: new Set(["hello", "console", "dropped", "failure"]),
  elements: new Set(["hello", "element", "failure"]),
  screen: new Set(["hello", "screen", "failure"]),
  frames: new Set(["hello", "frame", "resize", "input", "failure"]),
};

/** Each record of the answer, checked. The app is read only as fast as the records are taken. */
export async function* ask(
  pid: number,
  request: ConsoleRequest,
  { place, clock, timeoutMs }: AskOptions,
): AsyncGenerator<AnswerRecord, void, undefined> {
  const socket = await connectTo(place, pid, timeoutMs);
  const follow = request.kind === "console" && request.follow;
  let greeted = false;
  try {
    socket.write(`${JSON.stringify(request)}\n`);
    let length = 0;
    let waited = 0;
    /** Only the time the app takes counts, not that of whoever takes the records. */
    const silence = (): Timer | null => {
      if (greeted && follow) return null;
      const since = clock.now().getTime();
      const allowed = Math.min(timeoutMs, ANSWER_MS - waited);
      const timer = clock.after(Math.max(0, allowed), () =>
        socket.destroy(
          new ConsoleClientError(
            `the app with pid ${pid} did not answer in ${(allowed < timeoutMs ? ANSWER_MS : timeoutMs) / 1000} s: it is busy or stuck`,
          ),
        ),
      );
      return {
        cancel: () => {
          waited += Math.max(0, clock.now().getTime() - since);
          timer.cancel();
        },
      };
    };
    for await (const line of linesOf(socket, pid, silence)) {
      length += line.length;
      if (!follow && length > CONSOLE_LIMITS.answerBytes + ROOM) throw unreadable(pid);
      const record = checked(line, pid);
      if (!BELONGS[request.kind].has(record.type)) throw unreadable(pid);
      if (record.type === "failure") throw new ConsoleClientError(inline(record.message));
      if (greeted === (record.type === "hello")) throw unreadable(pid);
      greeted = true;
      yield record;
    }
    if (!greeted) throw new ConsoleClientError(`the app with pid ${pid} ended before it answered`);
  } catch (cause: unknown) {
    if (cause instanceof ConsoleClientError) throw cause;
    // Followed until its end, however it ended.
    if (greeted && follow) return;
    throw new ConsoleClientError(`the connection to the app with pid ${pid} broke`, { cause });
  } finally {
    socket.destroy();
  }
}

function unreadable(pid: number, cause?: unknown): ConsoleClientError {
  return new ConsoleClientError(
    `the app with pid ${pid} sent something else than an answer: use the sytui command of its own package`,
    { cause },
  );
}

function checked(line: string, pid: number): AnswerRecord {
  try {
    return readRecord(line);
  } catch (cause: unknown) {
    throw unreadable(pid, cause);
  }
}

/** The ended lines `socket` sends; `silence` starts the wait for the next part of them. */
async function* linesOf(
  socket: Socket,
  pid: number,
  silence: () => Timer | null,
): AsyncGenerator<string, void, undefined> {
  const decoder = new StringDecoder("utf8");
  let partial = "";
  let waiting = silence();
  try {
    for await (const chunk of socket as AsyncIterable<Buffer>) {
      waiting?.cancel();
      const text = decoder.write(chunk);
      let from = 0;
      for (let end = text.indexOf("\n"); end >= 0; end = text.indexOf("\n", from)) {
        yield partial + text.slice(from, end);
        partial = "";
        from = end + 1;
      }
      partial += text.slice(from);
      if (partial.length > CONSOLE_LIMITS.answerBytes) throw unreadable(pid);
      waiting = silence();
    }
    if (partial !== "") throw new Error("the app ended in the middle of its answer");
  } finally {
    waiting?.cancel();
  }
}
