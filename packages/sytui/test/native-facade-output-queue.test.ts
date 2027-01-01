import { describe, expect, it, vi } from "vitest";
import type {
  NativeAppliedCommit,
  NativeOutputWatermark,
  NativeSessionHandle,
} from "../src/host/index.ts";
import { NativeFacadeOutputQueue } from "../src/native-facade-output-queue.ts";
import type { NativeOutputHandler } from "../src/native-output-boundary.ts";
import { FakeNativeSession } from "./native-facade-fake-session.ts";
import { nativeOutputReceipt } from "./native-facade-fixtures.ts";

const FRAME = Uint8Array.of(7, 8);
const WATERMARK: NativeOutputWatermark = { transaction: "1", frame: "frame-1", rootEpoch: "1" };

function applied(presented: boolean): NativeAppliedCommit {
  return {
    transaction: "1",
    sessionGeneration: "1",
    sceneRevision: "1",
    rootEpoch: "1",
    columns: 4,
    rows: 1,
    presented,
  };
}

function queueOver(session: NativeSessionHandle, written: Uint8Array[]): NativeFacadeOutputQueue {
  const onOutput: NativeOutputHandler = (bytes) => {
    written.push(new Uint8Array(bytes));
    return Promise.resolve(nativeOutputReceipt(bytes, written.length));
  };
  return new NativeFacadeOutputQueue({
    nativeOutputAuthority: false,
    onComplete: undefined,
    onOutput,
    recordError: (error) => {
      throw error;
    },
    session: () => session,
  });
}

describe("native facade output queue", () => {
  it("delivers a frame native wrote unasked, also when its commit is discarded", async () => {
    const session = new FakeNativeSession();
    const asked = vi.spyOn(session, "presentCommit");
    const written: Uint8Array[] = [];
    const queue = queueOver(session, written);
    session.output.push(FRAME);

    queue.prepare(applied(true));
    await queue.queue(WATERMARK, true);

    expect(written).toEqual([FRAME]);
    expect(asked).not.toHaveBeenCalled();
  });

  it("answers for a frame that waits, and drops what a discarded one wrote", async () => {
    const session = new FakeNativeSession();
    const asked = vi.spyOn(session, "presentCommit").mockResolvedValue();
    const written: Uint8Array[] = [];
    const queue = queueOver(session, written);
    session.output.push(FRAME);

    queue.prepare(applied(false));
    await queue.queue(WATERMARK, true);

    expect(written).toEqual([]);
    expect(asked).toHaveBeenCalledExactlyOnceWith("1", true);
  });

  it("fails nothing when the session closes under a frame the terminal never took", async () => {
    const session = new FakeNativeSession();
    const failed: unknown[] = [];
    const queue = new NativeFacadeOutputQueue({
      nativeOutputAuthority: false,
      onComplete: undefined,
      onOutput: undefined,
      recordError: (error) => failed.push(error),
      session: () => session,
    });
    const waiting = Promise.withResolvers<void>();
    vi.spyOn(session, "presentCommit").mockReturnValue(waiting.promise);
    vi.spyOn(session, "pendingOutput").mockImplementation(() => {
      throw new Error("native session is already disposed");
    });

    queue.prepare(applied(false));
    const frame = queue.queue(WATERMARK);
    const next = queue.queue();
    queue.abandon();
    waiting.resolve();

    await expect(frame).resolves.toEqual({ watermarkSettled: true });
    await expect(next).resolves.toEqual({ watermarkSettled: true });
    expect(failed).toEqual([]);
    expect(queue.failure).toBeNull();
  });

  it("reads nothing from the session after the last delivery, and joins that one", async () => {
    const session = new FakeNativeSession();
    const read = vi.spyOn(session, "pendingOutput");
    const taken = Promise.withResolvers<void>();
    const written: Uint8Array[] = [];
    const queue = new NativeFacadeOutputQueue({
      nativeOutputAuthority: false,
      onComplete: undefined,
      onOutput: async (bytes) => {
        written.push(new Uint8Array(bytes));
        await taken.promise;
        return nativeOutputReceipt(bytes, written.length);
      },
      recordError: (error) => {
        throw error;
      },
      session: () => session,
    });
    session.output.push(FRAME);

    const last = queue.finish();
    let joined = false;
    const late = queue.queue().then((result) => {
      joined = true;
      return result;
    });
    await vi.waitFor(() => expect(written).toEqual([FRAME]));
    expect(joined).toBe(false);
    taken.resolve();
    await last;
    const reads = read.mock.calls.length;

    await expect(late).resolves.toEqual({ watermarkSettled: true });
    await queue.queueAndSettle();
    expect(read).toHaveBeenCalledTimes(reads);
  });
});
