import { describe, expect, it } from "vitest";
import { fixture } from "./app-fixture.ts";

const KEYS = 10;
const CTRL_C = "\u0003";
const NEVER = new Promise<void>(() => undefined);

const keyReads = (count: number) =>
  Array.from({ length: count }, () => ({ outcome: "input" as const, input: "\r" }));

describe("frames for the input in front of a Ctrl+C", () => {
  it.each([
    ["one at the end", CTRL_C, 1],
    ["one for each read when no Ctrl+C waits", "\r", KEYS + 1],
  ])("%s", async (_, last, expected) => {
    const reads = [...keyReads(KEYS), { outcome: "input" as const, input: last }];
    const { app, frames } = fixture({
      interruptWaiting: () => reads.some(({ input }) => input === CTRL_C),
      readDelay: () => {
        reads.shift();
        return Promise.resolve();
      },
      reads,
    });
    await app.run();
    // The first frame of the app is not one of them.
    expect(frames.length - 1).toBe(expected);
  });

  it("draws one that is asked for before the run, which would not begin without it", async () => {
    const { app, frames } = fixture({ interruptWaiting: () => true, reads: [] });
    await app.start();
    await app.requestRender();
    expect(frames).toHaveLength(2);
    await app.whenIdle();
    await app.close();
  });

  it("starts none between reading the Ctrl+C and handling it", async () => {
    const trace: string[] = [];
    const quitRead = Promise.withResolvers<void>();
    // The second chunk is read ahead, while the frame for the first is still being written.
    const reading = [undefined, quitRead];
    const writes = inTurn([Promise.resolve(), quitRead.promise.then(settled)], Promise.resolve());
    const requests = [undefined, () => app.requestRender()];
    const { app } = fixture({
      trace,
      reads: [...keyReads(1), { outcome: "input", input: `\r${CTRL_C}` }],
      readDelay: () => {
        reading.shift()?.resolve();
        return Promise.resolve();
      },
      onWriteStart: () => void requests.shift()?.(),
      writeDelay: writes,
      onCommand: () => {
        trace.push("enter");
        return undefined;
      },
      onKey: (event) => {
        trace.push(event.key);
      },
    });
    await app.run();
    // The first frame, a key and its frame; then nothing is drawn until both other keys are handled.
    expect(trace).toEqual(["render", "enter", "render", "enter", "c", "render"]);
  });

  it("draws again once a paste that holds the byte was handled, though its end never comes", async () => {
    const waiting = Promise.withResolvers<void>();
    const delays = inTurn([() => Promise.resolve()], () => {
      waiting.resolve();
      return NEVER;
    });
    const { app, frames, host } = fixture({
      reads: [{ outcome: "input", input: `\u001b[200~copied ${CTRL_C} text` }],
      readDelay: () => delays()(),
    });
    const running = app.run();
    await waiting.promise;
    expect(host.interruptWaiting).toBe(false);
    const drawn = frames.length;
    await app.requestRender();
    expect(frames.length).toBe(drawn + 1);
    await app.close();
    await running;
  });

  it("draws again after the handling of such a chunk failed", async () => {
    const { host } = fixture({ reads: [{ outcome: "input", input: CTRL_C }] });
    await host.open();
    const seen: boolean[] = [];
    host.attachNativeInputIngress({
      feedInput: () => {
        seen.push(host.interruptWaiting);
        throw new Error("a handler failed");
      },
      resize: () => undefined,
    });
    expect((await host.read()).outcome).toBe("unavailable");
    expect(seen).toEqual([true]);
    expect(host.interruptWaiting).toBe(false);
    await host.close();
  });
});

/** Long enough for a chunk that was handed over to be parsed. */
async function settled(): Promise<void> {
  for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
}

function inTurn<Value>(first: Value[], rest: Value): () => Value {
  return () => first.shift() ?? rest;
}
