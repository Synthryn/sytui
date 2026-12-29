import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NativeTerminalObservation } from "../src/host/index.ts";
import { createBackendRepaint, createBackendWatch } from "../src/native-backend-watch.ts";

describe("backend watch", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("leaves no timer after the first-frame check on a terminal that never upgrades", () => {
    const check = vi.fn<() => void>();
    const watch = createBackendWatch(check, () => false);
    watch.afterFirstFrame();
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(150);
    expect(check).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(120_000);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("re-checks a bounded number of times after a read, then goes quiet", () => {
    const check = vi.fn<() => void>();
    const watch = createBackendWatch(check, () => false);
    watch.afterRead();
    watch.afterRead();
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(10_000);
    expect(vi.getTimerCount()).toBe(0);
    expect(check).toHaveBeenCalledTimes(4);
  });

  it("stops re-checking once settled", () => {
    let settled = false;
    const watch = createBackendWatch(
      () => undefined,
      () => settled,
    );
    watch.afterRead();
    settled = true;
    vi.advanceTimersByTime(25);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("arms nothing for a read when already settled", () => {
    createBackendWatch(
      () => undefined,
      () => true,
    ).afterRead();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("backend repaint", () => {
  it("repaints a cell frame drawn while the route left pixels and came back unseen", async () => {
    let painted: "cell" | "kitty" = "kitty";
    const observed: NativeTerminalObservation = {
      route: "posix",
      columns: 80,
      rows: 24,
      colorDepth: "truecolor",
      inputIsTerminal: true,
      outputIsTerminal: true,
      headless: false,
      hostRoute: null,
      hostRouteGeneration: null,
      hostRouteEpoch: null,
      nativeSessionGeneration: "1",
      nativeRouteGeneration: "1",
      resizeGeneration: "2",
      graphicsReuploadGeneration: "0",
      renderBackend: "kitty",
      paintedReuploadGeneration: "0",
      graphicsLossReason: null,
      graphicsProof: "open",
    };
    const session = { terminalObservation: () => ({ ...observed, paintedBackend: painted }) };
    const invalidate = vi.fn<() => Promise<void>>(() => {
      painted = "kitty";
      return Promise.resolve();
    });
    const repaint = createBackendRepaint({
      bridge: {
        disposed: false,
        session,
        whenIdle: () => Promise.resolve(),
        forceNativeFullFrameAfterNextRoot: () => undefined,
      },
      app: { snapshot: { state: "active" }, invalidate },
      onObserved: () => undefined,
      onError: (cause) => {
        throw cause;
      },
    });
    repaint.check();
    expect(invalidate).not.toHaveBeenCalled();
    // A resize drew cells while the terminal was asked again, and the proof came before this look.
    painted = "cell";
    repaint.check();
    await vi.waitFor(() => expect(invalidate).toHaveBeenCalledTimes(1));
    repaint.check();
    expect(invalidate).toHaveBeenCalledTimes(1);
  });
});
