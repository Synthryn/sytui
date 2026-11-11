import { describe, expect, it } from "vitest";

import { NativeOutputBarrierQueue } from "../../src/host/native-output.ts";

describe("NativeOutputBarrierQueue", () => {
  it("rejects and removes a suppressed write when its root is aborted", async () => {
    const queue = new NativeOutputBarrierQueue();
    queue.register("seed", "seed-frame", "1");
    queue.complete({ transaction: "seed", frame: "seed-frame", rootEpoch: "1" });
    queue.registerPending("native-tx", "native-frame", "2");
    const pending = queue.wait("native-tx");

    expect(queue.cancel("native-frame", "2")).toBe(true);
    await expect(pending).rejects.toMatchObject({
      code: "SYTUI_HOST_TRANSACTION_INVALID",
    });
    await expect(queue.wait("native-tx")).rejects.toMatchObject({
      code: "SYTUI_HOST_TRANSACTION_INVALID",
    });
    queue.complete({ transaction: "native-tx", frame: "native-frame", rootEpoch: "2" });
  });

  it("drains later accepted watermarks after cancelling the head barrier", async () => {
    const queue = new NativeOutputBarrierQueue();
    queue.register("seed", "seed-frame", "0");
    queue.complete({ transaction: "seed", frame: "seed-frame", rootEpoch: "0" });
    queue.register("head", "head-frame", "1");
    queue.register("later", "later-frame", "1");
    const head = queue.wait("head");
    const later = queue.wait("later");

    queue.complete({ transaction: "later", frame: "later-frame", rootEpoch: "1" });
    let laterSettled = false;
    void later.then(() => {
      laterSettled = true;
      return undefined;
    });
    await Promise.resolve();
    expect(laterSettled).toBe(false);

    expect(queue.cancel("head-frame", "1")).toBe(true);
    await expect(head).rejects.toMatchObject({
      code: "SYTUI_HOST_TRANSACTION_INVALID",
    });
    await expect(later).resolves.toBeUndefined();
  });

  it("tolerates a follow-up record that reuses the last commit's watermark", async () => {
    const queue = new NativeOutputBarrierQueue();
    queue.register("commit", "commit-frame", "1");
    const commit = queue.wait("commit");
    const watermark = { transaction: "commit", frame: "commit-frame", rootEpoch: "1" };
    queue.complete(watermark);
    await expect(commit).resolves.toBeUndefined();

    // A deferred-upload follow-up carries the same watermark again, with and
    // without a later barrier in flight; it must not settle or reject it.
    queue.complete(watermark);
    queue.register("next", "next-frame", "1");
    const next = queue.wait("next");
    queue.complete(watermark);
    let settled = false;
    void next.then(() => {
      settled = true;
      return undefined;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    queue.complete({ transaction: "next", frame: "next-frame", rootEpoch: "1" });
    await expect(next).resolves.toBeUndefined();
  });
});
