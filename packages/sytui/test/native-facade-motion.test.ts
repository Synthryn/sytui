import { describe, expect, it } from "vitest";

import type {
  NativeMotionCommitAcknowledgement,
  NativeMotionFrame,
  NativeMotionStart,
  NativeMotionStartRequest,
} from "@sytui/host-node";
import { Text, View, decodeSliceMutationBatch } from "@sytui/jsx";

import { createNativeFacadeBridge } from "../src/native-facade.ts";
import { FakeNativeSession } from "./native-facade-fixtures.ts";

class MotionNativeSession extends FakeNativeSession {
  readonly starts: NativeMotionStartRequest[] = [];
  readonly frameTransactions: string[] = [];
  readonly cancellations: string[] = [];
  readonly sampledOpacity: string[] = [];
  holdMotion = false;
  rejectMotionFrames = false;
  failMotionCommit = false;
  readonly #frames = new Map<string, NativeMotionFrame>();
  readonly #polled = new Set<string>();

  override commit(bytes: Uint8Array) {
    if (this.failMotionCommit && isMotionFrame(bytes)) {
      this.failMotionCommit = false;
      throw new Error("native motion frame output failed");
    }
    return super.commit(bytes);
  }

  startMotion(request: NativeMotionStartRequest): NativeMotionStart {
    this.starts.push(request);
    const firstTrack = request.tracks[0];
    if (firstTrack === undefined) throw new Error("motion request has no tracks");
    const frame = motionFrame(request, "1", firstTrack.from, false);
    const intermediate = motionFrame(request, "2", { ...firstTrack.to, raw: "500" }, false);
    const final = motionFrame(request, "3", firstTrack.to, true);
    this.#frames.set(frame.sequence, frame);
    this.#frames.set(intermediate.sequence, intermediate);
    this.#frames.set(final.sequence, final);
    return {
      identity: request.identity,
      generation: "1",
      frame,
      active: true,
      nextWakeMicros: "1000",
    };
  }

  pollMotion(maximum: number): readonly NativeMotionFrame[] {
    if (this.holdMotion) return [];
    return [...this.#frames.values()]
      .filter((frame) => frame.sequence !== "1" && !this.#polled.has(frame.sequence))
      .slice(0, maximum)
      .map((frame) => {
        this.#polled.add(frame.sequence);
        return frame;
      });
  }

  nextMotionWake(): string | null {
    return this.holdMotion || this.pendingMotion() === 0 ? null : "1000";
  }

  motionWakeDelayMicros(): string | null {
    return this.holdMotion || this.pendingMotion() === 0 ? null : "1000";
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
  sequence: string,
  value: NativeMotionStartRequest["tracks"][number]["from"],
  finalFrame: boolean,
): NativeMotionFrame {
  return {
    identity: request.identity,
    generation: "1",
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
  const subscription: { current: (() => void) | null } = { current: null };
  const source = {
    getSnapshot: () => opacity,
    subscribe: (listener: () => void): (() => void) => {
      subscription.current = listener;
      return () => {
        subscription.current = null;
      };
    },
    render: (value: number) =>
      View({
        children: [
          Text({
            className: "transition-opacity duration-200",
            style: { paint: { opacity: value } },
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
  };
}

describe("native facade motion integration", () => {
  it("uses the default native authoring adapter and carries intermediate/final frames", async () => {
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
});
