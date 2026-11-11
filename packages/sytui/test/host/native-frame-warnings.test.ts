import { describe, expect, it } from "vitest";

import { loadedNativeSession } from "../../src/host/native-binding.ts";
import type { NativeSessionHandle } from "../../src/host/native-public-types.ts";

function loadedSession(lastFrameWarnings?: () => unknown): NativeSessionHandle {
  class NativeSession {
    readonly lastFrameWarnings = lastFrameWarnings;
    readonly commit = () => ({ accepted: true, queued: 0, transaction: "1", woke: false });
    readonly dispose = () => undefined;
    readonly drainEvents = () => [];
    readonly drainInputEvents = () => new Uint8Array();
    readonly drainOutput = () => new Uint8Array();
    readonly feedInput = () => 0;
    readonly isDisposed = () => false;
    readonly lastFrameRevision = () => "3";
    readonly pendingEvents = () => 0;
    readonly pendingInputEvents = () => 0;
    readonly pendingOutput = () => 0;
    readonly resize = () => ({ columns: 1, rows: 1, sequence: "1", woke: false });
    readonly setWakeHandler = () => undefined;
    readonly wakeCount = () => 0;
  }
  const LoadedSession = loadedNativeSession(NativeSession, "native-frame-warnings-test", undefined);
  return new LoadedSession();
}

describe("native frame warnings", () => {
  it("surface the latest frame's non-fatal warnings through session diagnostics", () => {
    const session = loadedSession(() => [
      {
        code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
        sourceOrder: "4",
        message: "shown without fading",
      },
    ]);
    expect(session.diagnostics().frameWarnings).toEqual([
      {
        code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
        sourceOrder: "4",
        message: "shown without fading",
      },
    ]);
  });

  it("report no warnings for a frame that rendered as authored or an artifact without the method", () => {
    expect(loadedSession(() => []).diagnostics().frameWarnings).toEqual([]);
    expect(loadedSession().diagnostics().frameWarnings).toEqual([]);
  });

  it("reject a malformed warning instead of publishing it", () => {
    const session = loadedSession(() => [{ code: "X", sourceOrder: 4, message: "m" }]);
    expect(() => session.diagnostics()).toThrow("invalid frame warning");
  });
});
