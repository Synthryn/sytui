import { describe, expect, it } from "vitest";

import {
  wm,
  createHarness,
  transaction,
  stageNativeTransaction,
  nativeTransaction,
} from "./host-node-harness.ts";
import { NodeTerminalHostError } from "../../src/host/index.ts";
import { NativeOutputBarrierQueue } from "../../src/host/native-output.ts";
import { NativeOutputCorrelationRegistry } from "../../src/host/native-output-correlation.ts";
import { frame } from "./host-frame-fixture.ts";

describe("SyTUI Node host native output", () => {
  it("uses unique accepted baselines for native output on the host writer", async () => {
    const harness = createHarness();
    await harness.host.open();

    const nativeReceipt = await harness.host.writeNativeOutput(
      Uint8Array.of(0x1b, 0x5b, 0x32, 0x4a),
    );
    expect(nativeReceipt.session.targetFrameId).toBe("native-1");
    expect(harness.session.snapshot.baselineFrameId).toBe("native-1");

    const nextNativeReceipt = await harness.host.writeNativeOutput(Uint8Array.of(0x1b, 0x5b, 0x48));
    expect(nextNativeReceipt.session.targetFrameId).toBe("native-2");
    expect(harness.session.snapshot.baselineFrameId).toBe("native-2");
    await harness.host.close();
  });

  it("suppresses TypeScript frame bytes when native output owns the host writer", async () => {
    const harness = createHarness();
    harness.host.enableNativeOutputAuthority();
    await harness.host.open();

    const frameValue = frame("1", "hi");
    const receipt = await harness.host.write(
      stageNativeTransaction(harness, { transactionId: "1", targetFrame: frameValue }),
    );
    expect(receipt.session.outcome).toBe("completed");
    expect(harness.written).toEqual([]);

    await harness.host.writeNativeOutput(Uint8Array.of(0x41), wm("1"));
    expect(harness.written).toEqual([0x41]);
    await harness.host.close();
  });

  it("waits for the applied watermark before settling a native-only write", async () => {
    const harness = createHarness();
    harness.host.enableNativeOutputAuthority();
    let starts = 0;
    harness.host.attachNativeOutputAuthority(() => {
      starts += 1;
    });
    await harness.host.open();

    const pending = harness.host.writeNativeOnly(nativeTransaction(harness, "1"));
    let settled = false;
    void pending.then(
      () => {
        settled = true;
        return undefined;
      },
      () => {
        settled = true;
        return undefined;
      },
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(starts).toBe(1);

    await harness.host.writeNativeOutput(Uint8Array.of(0x41), {
      transaction: "native-1",
      frame: "1",
      rootEpoch: "0",
    });
    await expect(pending).resolves.toMatchObject({ session: { outcome: "completed" } });
    await harness.host.close();
  });

  it("holds refresh receipts behind the next accepted native output", async () => {
    const harness = createHarness();
    harness.host.enableNativeOutputAuthority();
    await harness.host.open();

    await harness.host.write(nativeTransaction(harness, "1"));
    const refresh = harness.host.write(nativeTransaction(harness, "2"));
    let settled = false;
    void refresh.then(
      () => {
        settled = true;
        return undefined;
      },
      () => {
        settled = true;
        return undefined;
      },
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);

    await harness.host.writeNativeOutput(Uint8Array.of(0x41), {
      transaction: "2",
      frame: "2",
      rootEpoch: "0",
    });
    await expect(refresh).resolves.toMatchObject({
      session: { outcome: "completed" },
    });
    expect(settled).toBe(true);
    await harness.host.close();
  });

  it("assigns distinct native frames to writes admitted before output callbacks", async () => {
    const harness = createHarness();
    harness.host.enableNativeOutputAuthority();
    await harness.host.open();

    const first = harness.host.write(nativeTransaction(harness, "1"));
    const second = harness.host.write(nativeTransaction(harness, "2"));
    await expect(first).resolves.toMatchObject({ session: { outcome: "completed" } });
    let secondSettled = false;
    void second.then(
      () => {
        secondSettled = true;
        return undefined;
      },
      () => {
        secondSettled = true;
        return undefined;
      },
    );
    await Promise.resolve();
    expect(secondSettled).toBe(false);

    await harness.host.writeNativeOutput(Uint8Array.of(0x41), {
      transaction: "1",
      frame: "1",
      rootEpoch: "0",
    });
    expect(secondSettled).toBe(false);
    await harness.host.writeNativeOutput(Uint8Array.of(0x42), {
      transaction: "2",
      frame: "2",
      rootEpoch: "0",
    });
    await expect(second).resolves.toMatchObject({ session: { outcome: "completed" } });
    await harness.host.close();
  });

  it("serializes refresh receipts across native output receipts", async () => {
    const harness = createHarness();
    harness.host.enableNativeOutputAuthority();
    await harness.host.open();

    await harness.host.write(nativeTransaction(harness, "1"));
    const second = harness.host.write(nativeTransaction(harness, "2"));
    const third = harness.host.write(nativeTransaction(harness, "3"));
    let secondSettled = false;
    let thirdSettled = false;
    void second.then(
      () => {
        secondSettled = true;
        return undefined;
      },
      () => {
        secondSettled = true;
        return undefined;
      },
    );
    void third.then(
      () => {
        thirdSettled = true;
        return undefined;
      },
      () => {
        thirdSettled = true;
        return undefined;
      },
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(secondSettled).toBe(false);
    expect(thirdSettled).toBe(false);

    await harness.host.writeNativeOutput(Uint8Array.of(0x41), {
      transaction: "2",
      frame: "2",
      rootEpoch: "0",
    });
    await expect(second).resolves.toMatchObject({ session: { outcome: "completed" } });
    expect(thirdSettled).toBe(false);
    await harness.host.writeNativeOutput(Uint8Array.of(0x42), {
      transaction: "3",
      frame: "3",
      rootEpoch: "0",
    });
    await expect(third).resolves.toMatchObject({ session: { outcome: "completed" } });
    await harness.host.close();
  });

  it("retains a later barrier when an earlier watermark has a different frame", async () => {
    const harness = createHarness();
    harness.host.enableNativeOutputAuthority();
    await harness.host.open();

    await harness.host.writeNativeOutput(Uint8Array.of(0x41), {
      transaction: "native-a",
      frame: "1",
      rootEpoch: "0",
    });

    const later = harness.host.write(nativeTransaction(harness, "20", "2"));
    let settled = false;
    void later.then(
      () => {
        settled = true;
        return undefined;
      },
      () => {
        settled = true;
        return undefined;
      },
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);

    harness.host.acknowledgeNativeOutput({
      transaction: "native-a",
      frame: "1",
      rootEpoch: "0",
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    harness.host.acknowledgeNativeOutput({
      transaction: "20",
      frame: "2",
      rootEpoch: "0",
    });
    await expect(later).resolves.toMatchObject({ session: { outcome: "completed" } });
    await harness.host.close();
  });

  it("ignores a repeated watermark after a later native output", async () => {
    const harness = createHarness();
    harness.host.enableNativeOutputAuthority();
    await harness.host.open();

    await harness.host.write(nativeTransaction(harness, "1"));
    const second = harness.host.write(nativeTransaction(harness, "2"));
    await Promise.resolve();
    await Promise.resolve();
    await harness.host.writeNativeOutput(Uint8Array.of(0x41), {
      transaction: "1",
      frame: "1",
      rootEpoch: "0",
    });
    await harness.host.writeNativeOutput(Uint8Array.of(0x42), {
      transaction: "2",
      frame: "2",
      rootEpoch: "0",
    });
    await expect(second).resolves.toMatchObject({ session: { outcome: "completed" } });

    const third = harness.host.write(nativeTransaction(harness, "3"));
    await Promise.resolve();
    await Promise.resolve();
    harness.host.acknowledgeNativeOutput({
      transaction: "1",
      frame: "1",
      rootEpoch: "0",
    });
    await Promise.resolve();
    let thirdSettled = false;
    void third.then(
      () => {
        thirdSettled = true;
        return undefined;
      },
      () => {
        thirdSettled = true;
        return undefined;
      },
    );
    expect(thirdSettled).toBe(false);
    harness.host.acknowledgeNativeOutput({
      transaction: "3",
      frame: "3",
      rootEpoch: "0",
    });
    await expect(third).resolves.toMatchObject({ session: { outcome: "completed" } });
    await harness.host.close();
  });

  it("fails closed when a native watermark transaction differs from its barrier", async () => {
    const harness = createHarness();
    harness.host.enableNativeOutputAuthority();
    await harness.host.open();

    await harness.host.write(nativeTransaction(harness, "10", "1"));
    const pending = harness.host.write(nativeTransaction(harness, "20", "2"));
    await Promise.resolve();

    let settled = false;
    void pending.then(
      () => {
        settled = true;
        return undefined;
      },
      () => {
        settled = true;
        return undefined;
      },
    );
    await harness.host.writeNativeOutput(Uint8Array.of(0x41), wm("native-10", "1"));
    await Promise.resolve();
    expect(settled).toBe(false);

    await harness.host.writeNativeOutput(Uint8Array.of(0x42), {
      transaction: "native-20",
      frame: "1",
      rootEpoch: "0",
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    const close = harness.host.close();
    await expect(pending).rejects.toMatchObject({ code: "SYTUI_HOST_INVALID_STATE" });
    await expect(close).resolves.toMatchObject({ outcome: "closed" });
  });

  it("keeps physical frame identities unique across chunks of one native watermark", async () => {
    const harness = createHarness();
    harness.host.enableNativeOutputAuthority();
    await harness.host.open();

    await harness.host.write(nativeTransaction(harness, "1"));
    const refresh = harness.host.write(nativeTransaction(harness, "2"));
    await Promise.resolve();
    await Promise.resolve();

    const watermark = wm("2");
    const first = await harness.host.writeNativeOutput(Uint8Array.of(0x41), watermark);
    await expect(refresh).resolves.toMatchObject({ session: { outcome: "completed" } });
    const second = await harness.host.writeNativeOutput(Uint8Array.of(0x42), watermark);

    expect(first.session.targetFrameId).toBe("native-1");
    expect(second.session.targetFrameId).toBe("native-2");
    await harness.host.close();
  });

  it("completes only output barriers covered by an explicit watermark", async () => {
    const harness = createHarness();
    harness.host.enableNativeOutputAuthority();
    await harness.host.open();

    await harness.host.write(nativeTransaction(harness, "1"));
    const second = harness.host.write(nativeTransaction(harness, "2", "2", "1"));
    const third = harness.host.write(nativeTransaction(harness, "3", "3", "1"));
    await Promise.resolve();
    await Promise.resolve();

    harness.host.acknowledgeNativeOutput({
      transaction: "2",
      frame: "2",
      rootEpoch: "1",
    });
    await expect(second).resolves.toMatchObject({ session: { outcome: "completed" } });
    let thirdSettled = false;
    void third.then(
      () => {
        thirdSettled = true;
        return undefined;
      },
      () => {
        thirdSettled = true;
        return undefined;
      },
    );
    await Promise.resolve();
    expect(thirdSettled).toBe(false);

    harness.host.acknowledgeNativeOutput({
      transaction: "3",
      frame: "3",
      rootEpoch: "1",
    });
    await expect(third).resolves.toMatchObject({ session: { outcome: "completed" } });
    await harness.host.close();
  });

  it("retains a barrier when the native root epoch is not covered", async () => {
    const queue = new NativeOutputBarrierQueue();
    queue.register("seed", "native-seed", "0");
    queue.complete({ transaction: "seed", frame: "native-seed", rootEpoch: "0" });
    queue.register("native-tx", "native-frame", "1");
    const pending = queue.wait("native-tx");
    let settled = false;
    void pending.then(
      () => {
        settled = true;
        return undefined;
      },
      () => {
        settled = true;
        return undefined;
      },
    );

    queue.complete({ transaction: "native-tx", frame: "native-frame", rootEpoch: "0" });
    await Promise.resolve();
    expect(settled).toBe(false);

    queue.complete({ transaction: "native-tx", frame: "native-frame", rootEpoch: "1" });
    await expect(pending).resolves.toBeUndefined();
  });

  it("reorders native watermarks without consuming the later barrier", async () => {
    const queue = new NativeOutputBarrierQueue();
    queue.register("seed", "native-seed", "0");
    void queue.wait("seed");
    queue.complete({ transaction: "seed", frame: "native-seed", rootEpoch: "0" });
    queue.register("first", "native-first", "1");
    queue.register("second", "native-second", "1");
    const first = queue.wait("first");
    const second = queue.wait("second");
    let firstSettled = false;
    let secondSettled = false;
    void first.then(() => {
      firstSettled = true;
      return undefined;
    });
    void second.then(() => {
      secondSettled = true;
      return undefined;
    });

    queue.complete({ transaction: "second", frame: "native-second", rootEpoch: "1" });
    await Promise.resolve();
    expect(firstSettled).toBe(false);
    expect(secondSettled).toBe(false);

    queue.complete({ transaction: "first", frame: "native-first", rootEpoch: "1" });
    await expect(first).resolves.toBeUndefined();
    await expect(second).resolves.toBeUndefined();
  });

  it("consumes correlations and applies backpressure instead of evicting live frames", () => {
    const registry = new NativeOutputCorrelationRegistry();
    for (let index = 0; index < 256; index += 1) {
      registry.stage({ frame: String(index), rootEpoch: String(index) });
    }

    expect(() => registry.stage({ frame: "256", rootEpoch: "256" })).toThrow(NodeTerminalHostError);
    expect(registry.peek("0")).toBe("0");
    expect(registry.consume("0")).toBe("0");
    expect(registry.peek("0")).toBeUndefined();
    registry.stage({ frame: "256", rootEpoch: "256" });
    expect(registry.consume("256")).toBe("256");
    expect(() => registry.stage({ frame: "1", rootEpoch: "other" })).toThrow(NodeTerminalHostError);
  });

  it("rejects an authoritative frame without a staged correlation", async () => {
    const harness = createHarness();
    harness.host.enableNativeOutputAuthority();
    await harness.host.open();

    await expect(harness.host.write(transaction(harness))).rejects.toMatchObject({
      code: "SYTUI_HOST_TRANSACTION_INVALID",
    });
    await harness.host.close();
  });

  it("rejects a pending refresh when native output cannot be accepted", async () => {
    const harness = createHarness({
      writerWrite: () => ({ status: "uncertain", acceptedBytes: 0 }),
    });
    harness.host.enableNativeOutputAuthority();
    await harness.host.open();

    await harness.host.write(nativeTransaction(harness, "1"));
    const refresh = harness.host.write(nativeTransaction(harness, "2"));
    await Promise.resolve();
    await expect(harness.host.writeNativeOutput(Uint8Array.of(0x41))).rejects.toMatchObject({
      code: "SYTUI_HOST_TRANSACTION_INVALID",
    });
    await expect(refresh).rejects.toMatchObject({
      code: "SYTUI_HOST_TRANSACTION_INVALID",
    });
    await harness.host.close();
  });

  it("does not report a refresh receipt after host close interrupts native output", async () => {
    const harness = createHarness();
    harness.host.enableNativeOutputAuthority();
    await harness.host.open();

    await harness.host.write(nativeTransaction(harness, "1"));
    const refresh = harness.host.write(nativeTransaction(harness, "2"));
    await Promise.resolve();
    const close = harness.host.close();
    await expect(refresh).rejects.toMatchObject({ code: "SYTUI_HOST_INVALID_STATE" });
    await expect(close).resolves.toMatchObject({ outcome: "closed" });
  });

  it("reports a native writer fault without accepting a baseline", async () => {
    const harness = createHarness({
      writerWrite: () => ({ status: "uncertain", acceptedBytes: 0 }),
    });
    await harness.host.open();

    await expect(harness.host.writeNativeOutput(Uint8Array.of(0x41))).rejects.toMatchObject({
      code: "SYTUI_HOST_TRANSACTION_INVALID",
    });
    expect(harness.session.snapshot).toMatchObject({
      baselineFrameId: null,
      recoveryState: "full-frame-required",
      state: "desynchronized",
    });
    await harness.host.close();
  });
});
