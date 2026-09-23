import { describe, expect, it } from "vitest";

import type {
  NativeCommitContext,
  NativeMotionCommitAcknowledgement,
  NativeMotionFrame,
  NativeMotionStart,
  NativeMotionStartRequest,
} from "@sytui/host-node";
import { Text, View, createElement, decodeSliceMutationBatch } from "@sytui/jsx";

import { createNativeFacadeBridge } from "../src/native-facade.ts";
import { FakeNativeSession } from "./native-facade-fixtures.ts";

class MotionNativeSession extends FakeNativeSession {
  readonly starts: NativeMotionStartRequest[] = [];
  readonly frameTransactions: string[] = [];
  readonly cancellations: string[] = [];
  readonly sampledOpacity: string[] = [];
  readonly committedOpacity: string[] = [];
  readonly motionContexts: NativeCommitContext[] = [];
  holdMotion = false;
  pollLimit = Number.POSITIVE_INFINITY;
  pauseAfterIntermediate = false;
  rejectMotionFrames = false;
  failMotionCommit = false;
  readonly #frames = new Map<string, NativeMotionFrame>();
  readonly #polled = new Set<string>();
  #currentCommitContext: NativeCommitContext | undefined;
  #generation = 0;

  override commit(bytes: Uint8Array) {
    if (this.failMotionCommit && isMotionFrame(bytes)) {
      this.failMotionCommit = false;
      throw new Error("native motion frame output failed");
    }
    this.recordStyles(bytes);
    return super.commit(bytes);
  }

  override commitWithContext(bytes: Uint8Array, context: NativeCommitContext) {
    this.recordStyles(bytes);
    this.#currentCommitContext = context;
    return super.commitWithContext(bytes, context);
  }

  private recordStyles(bytes: Uint8Array): void {
    for (const operation of decodeSliceMutationBatch(bytes).operations) {
      if (
        operation.kind === "set-style" &&
        operation.name === "opacity" &&
        operation.value.kind === "integer"
      ) {
        this.committedOpacity.push(operation.value.value.toString(10));
      }
    }
  }

  startMotion(request: NativeMotionStartRequest): NativeMotionStart {
    this.starts.push(request);
    this.#frames.clear();
    this.#polled.clear();
    const generation = String(++this.#generation);
    const firstTrack = request.tracks[0];
    if (firstTrack === undefined) throw new Error("motion request has no tracks");
    const frame = motionFrame(request, generation, "1", firstTrack.from, false);
    const intermediate = motionFrame(
      request,
      generation,
      "2",
      { ...firstTrack.to, raw: "500" },
      false,
    );
    const final = motionFrame(request, generation, "3", firstTrack.to, true);
    this.#frames.set(frame.sequence, frame);
    this.#frames.set(intermediate.sequence, intermediate);
    this.#frames.set(final.sequence, final);
    return {
      identity: request.identity,
      generation,
      frame,
      active: true,
      nextWakeMicros: "1000",
    };
  }

  pollMotion(maximum: number): readonly NativeMotionFrame[] {
    if (this.holdMotion) return [];
    const frames = [...this.#frames.values()]
      .filter((frame) => frame.sequence !== "1" && !this.#polled.has(frame.sequence))
      .slice(0, Math.min(maximum, this.pollLimit))
      .map((frame) => {
        this.#polled.add(frame.sequence);
        return frame;
      });
    if (this.pauseAfterIntermediate && frames.some((frame) => frame.sequence === "2")) {
      this.holdMotion = true;
    }
    return frames;
  }

  nextMotionWake(): string | null {
    return this.pendingMotion() === 0 ? null : "1000";
  }

  motionWakeDelayMicros(): string | null {
    return this.pendingMotion() === 0 ? null : "1000";
  }

  pendingMotion(): number {
    return Math.max(0, this.#frames.size - 1 - this.#polled.size);
  }

  commitMotionFrame(
    _identity: string,
    _generation: string,
    sequence: string,
    transaction: string,
    accepted: boolean,
  ): NativeMotionCommitAcknowledgement {
    if (accepted) {
      this.frameTransactions.push(transaction);
      if (this.#currentCommitContext !== undefined)
        this.motionContexts.push(this.#currentCommitContext);
      const frame = this.#frames.get(sequence);
      const value = frame?.values[0];
      if (value?.raw !== null && value?.raw !== undefined) this.sampledOpacity.push(value.raw);
    }
    if (accepted && this.rejectMotionFrames) {
      this.rejectMotionFrames = false;
      return {
        accepted: false,
        active: false,
        cancelled: true,
        transaction,
        nextWakeMicros: null,
      };
    }
    const active = accepted && sequence !== "3";
    return {
      accepted,
      active,
      cancelled: !accepted,
      transaction,
      nextWakeMicros: active ? "1000" : null,
    };
  }

  cancelMotion(identity: string, generation: string): boolean {
    this.cancellations.push(`${identity}:${generation}`);
    return true;
  }
}

function motionFrame(
  request: NativeMotionStartRequest,
  generation: string,
  sequence: string,
  value: NativeMotionStartRequest["tracks"][number]["from"],
  finalFrame: boolean,
): NativeMotionFrame {
  return {
    identity: request.identity,
    generation,
    sequence,
    timeMicros: String(Number(sequence) * 1_000),
    phase: finalFrame ? "after" : "active",
    progress: finalFrame ? 10_000 : Number(sequence) === 1 ? 0 : 5_000,
    easedProgress: finalFrame ? 10_000 : Number(sequence) === 1 ? 0 : 5_000,
    finalFrame,
    values: request.tracks.map(({ property }) => ({ ...value, property })),
  };
}

function isMotionFrame(bytes: Uint8Array): boolean {
  const batch = decodeSliceMutationBatch(bytes);
  return (
    batch.operations.some((operation) => operation.kind === "set-style") &&
    batch.operations.every(
      (operation) => operation.kind === "set-style" || operation.kind === "commit",
    )
  );
}

function motionFixture() {
  let opacity = 0;
  let motionEnabled = true;
  const subscription: { current: (() => void) | null } = { current: null };
  const source = {
    getSnapshot: () => ({ opacity, motionEnabled }),
    subscribe: (listener: () => void): (() => void) => {
      subscription.current = listener;
      return () => {
        subscription.current = null;
      };
    },
    render: (value: { readonly opacity: number; readonly motionEnabled: boolean }) =>
      View({
        children: [
          Text({
            className: value.motionEnabled ? "transition-opacity duration-200" : "transition-none",
            style: { paint: { opacity: value.opacity } },
            text: "motion",
          }),
        ],
      }),
    dispose: () => {
      subscription.current = null;
    },
  };
  const session = new MotionNativeSession();
  const bridge = createNativeFacadeBridge({
    source,
    viewport: { columns: 80, rows: 24 },
    sessionFactory: () => session,
  });
  return {
    bridge,
    session,
    update: (): void => {
      opacity = 1;
      subscription.current?.();
    },
    disableMotion: (): void => {
      motionEnabled = false;
      subscription.current?.();
    },
  };
}

function lifecycleReplacementFixture() {
  let phase = 0;
  const subscription: { current: (() => void) | null } = { current: null };
  const source = {
    getSnapshot: () => phase,
    subscribe: (listener: () => void): (() => void) => {
      subscription.current = listener;
      return () => {
        subscription.current = null;
      };
    },
    render: (value: number) =>
      View({
        children: [
          value < 2
            ? createElement(
                "input",
                {
                  className: "transition-opacity duration-200",
                  value: "motion",
                  style: { paint: { opacity: value === 0 ? 0 : 1 } },
                },
                undefined,
                "motion",
              )
            : createElement(
                "view",
                {
                  className: "transition-opacity duration-200",
                  lifecycleMotion: {
                    enter: { paint: { opacity: 0 } },
                    exit: { paint: { opacity: 0 } },
                  },
                  style: { paint: { opacity: 1 } },
                },
                undefined,
                "motion",
              ),
        ],
      }),
    dispose: () => {
      subscription.current = null;
    },
  };
  const session = new MotionNativeSession();
  const bridge = createNativeFacadeBridge({
    source,
    viewport: { columns: 80, rows: 24 },
    sessionFactory: () => session,
  });
  return {
    bridge,
    session,
    update: (next: number): void => {
      phase = next;
      subscription.current?.();
    },
  };
}

describe("native facade motion integration", () => {
  it("admits contextual motion frames and carries intermediate/final values", async () => {
    const fixture = motionFixture();
    await fixture.bridge.start();
    fixture.update();
    await fixture.bridge.flush();
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    await fixture.bridge.flush();

    expect(fixture.session.starts).toHaveLength(1);
    expect(fixture.session.starts[0]?.tracks[0]?.from).toMatchObject({
      kind: "fixed-point",
      raw: "0",
    });
    expect(fixture.session.starts[0]?.tracks[0]?.to).toMatchObject({
      kind: "fixed-point",
      raw: "1000",
    });
    expect(fixture.session.sampledOpacity).toEqual(["0", "500", "1000"]);
    expect(fixture.session.frameTransactions).toEqual(["3", "4", "5"]);
    const motionContexts = fixture.session.motionContexts;
    expect(motionContexts).toHaveLength(3);
    expect(motionContexts[0]).not.toHaveProperty("fullFrame");
    expect(motionContexts[0]).not.toHaveProperty("recoveryOfTransaction");
    expect(motionContexts.at(-1)).not.toHaveProperty("fullFrame");
    expect(motionContexts.at(-1)).not.toHaveProperty("recoveryOfTransaction");
    expect(fixture.session.commits).toHaveLength(5);
    await fixture.bridge.dispose();
  });

  it("cancels motion when native frame admission is rejected", async () => {
    const fixture = motionFixture();
    fixture.session.rejectMotionFrames = true;
    await fixture.bridge.start();
    fixture.update();
    await expect(fixture.bridge.flush()).rejects.toThrow(/native motion frame/u);
    await fixture.bridge.dispose().catch(() => undefined);
    expect(fixture.session.cancellations).toContain("2:1");
  });

  it("restores a declared target when motion is disabled at an intermediate frame", async () => {
    const fixture = motionFixture();
    fixture.session.holdMotion = true;
    await fixture.bridge.start();
    fixture.update();
    await fixture.bridge.flush();
    expect(fixture.session.sampledOpacity).toEqual(["0"]);
    expect(fixture.session.committedOpacity.at(-1)).toBe("0");

    fixture.session.holdMotion = false;
    fixture.session.pollLimit = 1;
    fixture.session.pauseAfterIntermediate = true;
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    await fixture.bridge.flush();
    expect(fixture.session.sampledOpacity).toEqual(["0", "500"]);
    expect(fixture.session.committedOpacity.at(-1)).toBe("128");

    fixture.disableMotion();
    await new Promise<void>((resolve) => setImmediate(resolve));
    await fixture.bridge.flush();
    expect(fixture.session.cancellations).toContain("2:1");
    expect(fixture.session.committedOpacity.at(-1)).toBe("255");
    await fixture.bridge.dispose();
  });

  it("cancels motion when output fails before the frame witness", async () => {
    const fixture = motionFixture();
    await fixture.bridge.start();
    fixture.session.delayNextCommit = true;
    fixture.session.failNextDrainWithRecovery = true;
    fixture.update();
    await expect(fixture.bridge.flush()).rejects.toThrow(/native output failed/u);
    await fixture.bridge.dispose().catch(() => undefined);
    expect(fixture.session.cancellations).toContain("2:1");
  });

  it("cancels an active motion timeline during facade disposal", async () => {
    const fixture = motionFixture();
    fixture.session.holdMotion = true;
    await fixture.bridge.start();
    fixture.update();
    await new Promise<void>((resolve) => setImmediate(resolve));
    await fixture.bridge.dispose();
    expect(fixture.session.cancellations).toContain("2:1");
  });

  it("does not cancel a replacement lifecycle owner with an old generation", async () => {
    const fixture = lifecycleReplacementFixture();
    await fixture.bridge.start();
    fixture.session.holdMotion = true;

    fixture.update(1);
    await fixture.bridge.flush();
    expect(fixture.session.cancellations).toEqual([]);

    fixture.update(2);
    await fixture.bridge.flush();
    expect(fixture.session.starts).toHaveLength(2);
    expect(fixture.session.cancellations).toEqual(["2:1"]);

    await fixture.bridge.dispose();
  });
});
