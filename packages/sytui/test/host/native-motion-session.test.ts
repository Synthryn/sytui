import { describe, expect, it } from "vitest";

import {
  nativeMotionSession,
  type NativeMotionFrame,
  type NativeSessionHandle,
} from "../../src/host/index.ts";
import { nativeSessionHandle } from "../../src/host/native.ts";

function frame(): NativeMotionFrame {
  return {
    identity: "2",
    generation: "1",
    sequence: "1",
    timeMicros: "16000",
    phase: "active",
    progress: 1600,
    easedProgress: 1600,
    finalFrame: false,
    values: [],
  };
}

function sessionWithMotion(): NativeSessionHandle {
  const value = frame();
  return {
    dispose: () => undefined,
    close: () => undefined,
    isDisposed: () => false,
    commit: () => ({ accepted: true, transaction: "1", queued: 1, woke: true }),
    drainEvents: () => [],
    pendingEvents: () => 0,
    feedInput: () => 0,
    drainInputEvents: () => new Uint8Array(),
    pendingInputEvents: () => 0,
    resize: () => ({ columns: 80, rows: 24, sequence: "1", woke: false }),
    drainOutput: () => new Uint8Array(),
    pendingOutput: () => 0,
    lastFrameRevision: () => null,
    diagnostics: () => ({
      disposed: false,
      pendingEvents: 0,
      pendingInputEvents: 0,
      pendingOutputBytes: 0,
      wakeCount: 0,
      lastFrameRevision: null,
      frameWarnings: [],
    }),
    setWakeHandler: () => undefined,
    wakeCount: () => 0,
    startMotion: () => ({
      identity: value.identity,
      generation: value.generation,
      frame: value,
      active: false,
      nextWakeMicros: null,
    }),
    pollMotion: () => [value],
    nextMotionWake: () => "16000",
    motionWakeDelayMicros: () => "4000",
    pendingMotion: () => 1,
    commitMotionFrame: (_identity, _generation, _sequence, transaction, accepted) => ({
      accepted,
      active: accepted,
      cancelled: !accepted,
      transaction,
      nextWakeMicros: accepted ? "32000" : null,
    }),
    cancelMotion: () => true,
  };
}

describe("native motion session adapter", () => {
  it("forwards native samples and settles the exact owning frame", () => {
    const adapter = nativeMotionSession(sessionWithMotion());
    expect(adapter).toBeDefined();
    const started = adapter?.start({
      identity: "2",
      tracks: [],
      timing: {
        durationMs: 100,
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
    });
    expect(started?.active).toBe(false);
    expect(adapter?.poll(1)).toHaveLength(1);
    expect(adapter?.nextWake()).toBe("16000");
    expect(adapter?.nextWakeDelay()).toBe("4000");
    expect(adapter?.pending()).toBe(1);
    expect(
      adapter?.commit({ identity: "2", generation: "1", sequence: "1" }, "2", true),
    ).toMatchObject({
      accepted: true,
      active: true,
      transaction: "2",
    });
    expect(adapter?.cancel("2", "1")).toBe(true);
  });

  it("binds the snake-case native artifact methods to the loaded session", () => {
    const raw = {
      dispose: () => undefined,
      isDisposed: () => false,
      commit: () => ({ accepted: true, transaction: "1", queued: 1, woke: true }),
      drainEvents: () => [],
      pendingEvents: () => 0,
      feedInput: () => 0,
      drainInputEvents: () => new Uint8Array(),
      pendingInputEvents: () => 0,
      resize: () => ({ columns: 80, rows: 24, sequence: "1", woke: false }),
      drainOutput: () => new Uint8Array(),
      pendingOutput: () => 0,
      lastFrameRevision: () => null,
      setWakeHandler: () => undefined,
      wakeCount: () => 0,
      start_motion: () => ({
        identity: "2",
        generation: "1",
        frame: frame(),
        active: false,
        next_wake_micros: null,
      }),
      poll_motion: () => [frame()],
      next_motion_wake: () => "16000",
      motion_wake_delay_micros: () => "4000",
      pending_motion: () => 1,
      commit_motion_frame: (
        identity: string,
        generation: string,
        sequence: string,
        transaction: string,
        accepted: boolean,
      ) => ({
        accepted,
        active: accepted,
        cancelled: !accepted,
        transaction,
        next_wake_micros: null,
        identity,
        generation,
        sequence,
      }),
      cancel_motion: () => true,
    };
    const session = nativeSessionHandle(raw, "native-motion-session-test");
    const adapter = nativeMotionSession(session);
    expect(adapter?.nextWake()).toBe("16000");
    expect(adapter?.nextWakeDelay()).toBe("4000");
    expect(adapter?.poll(1)).toHaveLength(1);
    expect(
      adapter?.commit({ identity: "2", generation: "1", sequence: "1" }, "1", true),
    ).toMatchObject({ accepted: true });
    session.dispose();
  });
});
