import { setImmediate } from "node:timers/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { run, type SytuiHandle } from "../src/index.ts";
import { TestInputStream, TestOutputStream } from "../src/testing-streams.ts";
import { eventually } from "./support/eventually.ts";

setFlagsFromString("--expose-gc");
const isCollector = (value: unknown): value is () => void => typeof value === "function";
const collect: unknown = runInNewContext("gc");

const SESSIONS = 8;

/** Breaks the page of the session that rendered last. */
let breakPage: () => void = () => undefined;

function Page() {
  const [broken, setBroken] = useState(false);
  breakPage = () => setBroken(true);
  if (broken) throw new Error("the page broke");
  return (
    <div className="flex h-full flex-col overflow-y-auto">
      {Array.from({ length: 40 }, (_, index) => (
        <div key={index}>{`row ${String(index)}`}</div>
      ))}
    </div>
  );
}

interface Session {
  readonly handle: SytuiHandle;
  readonly input: TestInputStream;
}
type End = (session: Session) => void;

const wheel = "\u001b[<65;5;5M";
const leave: End = ({ handle }) => handle.exit();

/** Opens a session on a channel of its own and scrolls once. */
async function open(channels: WeakRef<object>[]): Promise<Session> {
  const input = new TestInputStream(40, 10);
  const output = new TestOutputStream(40, 10);
  channels.push(new WeakRef(output));
  const handle = run(<Page />, {
    onError: () => undefined,
    advanced: { input, output, remote: true, environment: { term: "xterm-256color" } },
  });
  await eventually(() => expect(output.cellAt(4, 0).text).toBe("0"));
  input.feed(wheel);
  await eventually(() => expect(output.cellAt(4, 0).text).not.toBe("0"));
  return { handle, input };
}

async function close(session: Session, end: End): Promise<void> {
  end(session);
  await session.handle.waitUntilExit().catch(() => undefined);
}

/** Opens and closes sessions, the oldest first while `together` are open. */
async function serve(end: End, together: number): Promise<readonly WeakRef<object>[]> {
  const channels: WeakRef<object>[] = [];
  const sessions: Session[] = [];
  for (let count = 0; count < SESSIONS; count += 1) {
    sessions.push(await open(channels));
    const oldest = sessions.length < together ? undefined : sessions.shift();
    if (oldest !== undefined) await close(oldest, end);
  }
  for (const session of sessions) await close(session, end);
  breakPage = () => undefined;
  return channels;
}

/** How many are still held after a collection. */
async function alive(channels: readonly WeakRef<object>[]): Promise<number> {
  if (!isCollector(collect)) throw new Error("no garbage collector to ask");
  // A target that was just referred to stays until the current job is over.
  await setImmediate();
  collect();
  return channels.filter((channel) => channel.deref() !== undefined).length;
}

describe("closed sessions", () => {
  it.each<readonly [string, End, number]>([
    ["one after the other", leave, 1],
    ["while newer ones are open", leave, 3],
    ["whose input ended", ({ input }) => input.emit("end"), 1],
    ["whose page threw", () => breakPage(), 1],
    [
      "with a frame on its way",
      ({ handle, input }) => {
        input.feed(wheel);
        handle.exit();
      },
      1,
    ],
  ])("leave nothing in memory: %s", async (_, end, together) => {
    const channels = await serve(end, together);
    // A session's last check of its screen may still be due for a moment.
    await eventually(async () => expect(await alive(channels)).toBe(0));
  });
});
