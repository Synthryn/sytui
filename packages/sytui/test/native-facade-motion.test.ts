import { describe, expect, it } from "vitest";

import type {
  NativeMotionCommitAcknowledgement,
  NativeMotionFrame,
  NativeMotionStart,
  NativeMotionStartRequest,
} from "@sytui/host-node";
import type { MotionAuthoringNativeAdapter } from "@sytui/core";
import { Text, View } from "@sytui/jsx";

import { createNativeFacadeBridge } from "../src/native-facade.ts";
import { FakeNativeSession } from "./native-facade-fixtures.ts";

class MotionNativeSession extends FakeNativeSession {
  readonly starts: NativeMotionStartRequest[] = [];
  readonly frameTransactions: string[] = [];
  readonly cancellations: string[] = [];

  startMotion(request: NativeMotionStartRequest): NativeMotionStart {
    this.starts.push(request);
    const firstTrack = request.tracks[0];
    if (firstTrack === undefined) throw new Error("motion request has no tracks");
    const frame: NativeMotionFrame = {
      identity: request.identity,
      generation: "1",
      sequence: "1",
      timeMicros: "0",
      phase: "after",
      progress: 10_000,
      easedProgress: 10_000,
      finalFrame: true,
      values: request.tracks.map(({ property, to }) => ({ ...to, property })),
    };
    return {
      identity: request.identity,
      generation: "1",
      frame,
      active: false,
      nextWakeMicros: null,
    };
  }

  pollMotion(): readonly NativeMotionFrame[] {
    return [];
  }

  nextMotionWake(): string | null {
    return null;
  }

  motionWakeDelayMicros(): string | null {
    return null;
  }

  pendingMotion(): number {
    return 0;
  }

  commitMotionFrame(
    _identity: string,
    _generation: string,
    _sequence: string,
    transaction: string,
    accepted: boolean,
  ): NativeMotionCommitAcknowledgement {
    this.frameTransactions.push(transaction);
    return {
      accepted,
      active: false,
      cancelled: !accepted,
      transaction,
      nextWakeMicros: null,
    };
  }

  cancelMotion(identity: string, generation: string): boolean {
    this.cancellations.push(`${identity}:${generation}`);
    return true;
  }
}

const motionAuthoring: MotionAuthoringNativeAdapter = {
  compile: () => ({
    policy: "full",
    transitions: [
      {
        properties: [
          {
            id: 140,
            name: "opacity",
            mode: "interpolated",
            valueKind: "fixed-point",
            invalidation: "paint",
          },
        ],
        timing: {
          durationMs: 200,
          delayMs: 0,
          easing: "linear",
          cubicBezier: null,
          steps: null,
          repeat: 1,
          infinite: false,
          fill: "none",
          direction: "normal",
          playState: "running",
        },
        status: "enabled",
        diagnostics: [],
      },
    ],
    keyframes: [],
    animations: [],
    diagnostics: [],
  }),
};

describe("native facade motion integration", () => {
  it("shares transactions and carries JSX motion into the native final frame", async () => {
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
      motionAuthoring,
      sessionFactory: () => session,
    });

    await bridge.start();
    opacity = 1;
    subscription.current?.();
    await bridge.flush();

    expect(session.starts).toHaveLength(1);
    expect(session.starts[0]?.tracks[0]?.from).toMatchObject({ kind: "fixed-point", raw: "0" });
    expect(session.starts[0]?.tracks[0]?.to).toMatchObject({ kind: "fixed-point", raw: "1000" });
    expect(session.frameTransactions).toEqual(["3"]);
    expect(session.commits).toHaveLength(3);
    await bridge.dispose();
  });
});
