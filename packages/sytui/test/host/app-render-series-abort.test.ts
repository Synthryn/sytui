import { describe, expect, it, vi } from "vitest";

import {
  rebuildAfterNativeAbort,
  renderInputFrame,
  retryAfterNativeAbort,
} from "../../src/host/app-render-series.ts";
import {
  isNativeOutputAbortCancellation,
  NativeOutputBarrierQueue,
} from "../../src/host/native-output.ts";
import { fixture } from "./app-fixture.ts";

async function abortError(): Promise<unknown> {
  const queue = new NativeOutputBarrierQueue();
  queue.register("seed", "seed-frame", "1");
  queue.complete({ transaction: "seed", frame: "seed-frame", rootEpoch: "1" });
  queue.registerPending("tx", "frame", "2");
  const pending = queue.wait("tx");
  queue.cancel("frame", "2");
  return pending.catch((error: unknown) => error);
}

/** An operation that rejects with `error` for its first `failures` attempts, then resolves. */
function failingFirst<Value>(
  failures: number,
  error: unknown,
  value: () => Value,
  onAttempt: () => void,
): () => Promise<Value> {
  let attempts = 0;
  return () => {
    attempts += 1;
    onAttempt();
    return attempts <= failures ? Promise.reject(error) : Promise.resolve(value());
  };
}

describe("a frame owed to a request that came during a read", () => {
  it("is rebuilt when a resize aborts its root", async () => {
    const abort = await abortError();
    const onRender = vi
      .fn<(render: number) => void>()
      .mockReturnValueOnce()
      .mockImplementationOnce(() => {
        throw abort;
      });
    let interruptWaiting = false;
    const { app, frames } = fixture({
      reads: [{ outcome: "eof" }],
      // Nothing is drawn while a Ctrl+C may be waiting, so the request is owed its frame.
      interruptWaiting: () => interruptWaiting,
      readDelay: async () => {
        interruptWaiting = true;
        await app.requestRender();
        interruptWaiting = false;
      },
      onRender,
    });
    await app.run();
    expect(onRender.mock.results.map((result) => result.type)).toEqual([
      "return",
      "throw",
      "return",
    ]);
    expect(frames).toHaveLength(3);
  });
});

describe("retryAfterNativeAbort", () => {
  it("recognises an aborted root, also through a wrapping cause", async () => {
    const abort = await abortError();
    expect(isNativeOutputAbortCancellation(abort)).toBe(true);
    expect(isNativeOutputAbortCancellation(new Error("wrap", { cause: abort }))).toBe(true);
    expect(isNativeOutputAbortCancellation(new Error("plain"))).toBe(false);
  });

  it("rebuilds after aborts and returns the first settled render", async () => {
    const abort = await abortError();
    const render = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(abort)
      .mockRejectedValueOnce(abort)
      .mockResolvedValue("ok");
    const result = await retryAfterNativeAbort(render);
    expect([result, render.mock.calls.length]).toEqual(["ok", 3]);
  });

  it("keeps rebuilding through a long run of aborts and never retries other failures", async () => {
    const abort = await abortError();
    let calls = 0;
    const result = await retryAfterNativeAbort(
      failingFirst(
        40,
        abort,
        () => "settled",
        () => (calls += 1),
      ),
    );
    expect([result, calls]).toEqual(["settled", 41]);

    const failure = new Error("boom");
    calls = 0;
    await expect(
      retryAfterNativeAbort(() => {
        calls += 1;
        return Promise.reject(failure);
      }),
    ).rejects.toBe(failure);
    expect(calls).toBe(1);
  });

  it("lets events that arrive after an abort land before it rebuilds", async () => {
    const abort = await abortError();
    let size = 1;
    setImmediate(() => (size = 2));
    const built: number[] = [];
    await retryAfterNativeAbort(
      failingFirst(
        1,
        abort,
        () => size,
        () => built.push(size),
      ),
    );
    expect(built).toEqual([1, 2]);
  });
});

describe("rebuildAfterNativeAbort", () => {
  it("settles on the rebuild when the root of the first render is aborted, and runs the first once", async () => {
    const abort = await abortError();
    const first = vi.fn<() => Promise<string>>().mockRejectedValue(abort);
    const rebuild = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(abort)
      .mockResolvedValue("refreshed");
    const result = await rebuildAfterNativeAbort(first, rebuild);
    expect([result, first.mock.calls.length, rebuild.mock.calls.length]).toEqual([
      "refreshed",
      1,
      2,
    ]);
  });

  it("does not rebuild a render that settled or failed for another reason", async () => {
    const rebuild = vi.fn<() => Promise<string>>().mockResolvedValue("refreshed");
    expect(await rebuildAfterNativeAbort(() => Promise.resolve("input"), rebuild)).toBe("input");
    const failure = new Error("boom");
    await expect(rebuildAfterNativeAbort(() => Promise.reject(failure), rebuild)).rejects.toBe(
      failure,
    );
    expect(rebuild).not.toHaveBeenCalled();
  });
});

type Render = (reason: "input" | "refresh", events: readonly string[]) => Promise<string>;

describe("renderInputFrame", () => {
  it("delivers the input once and rebuilds an aborted frame as a refresh", async () => {
    const abort = await abortError();
    const render = vi.fn<Render>().mockRejectedValueOnce(abort).mockResolvedValue("frame");
    expect(await renderInputFrame(() => false, ["key"], render)).toBe("frame");
    expect(render.mock.calls).toEqual([
      ["input", ["key"]],
      ["refresh", []],
    ]);
  });

  it("renders nothing when a frame since the read already covers the input", async () => {
    const render = vi.fn<Render>().mockResolvedValue("frame");
    expect(await renderInputFrame(() => true, ["key"], render)).toBeNull();
    expect(render).not.toHaveBeenCalled();
  });
});
