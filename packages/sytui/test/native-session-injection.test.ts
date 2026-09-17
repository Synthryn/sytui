import { describe, expect, it, vi } from "vitest";

import { registerLoadedNativeSession } from "../../sytui-host-node/src/native.ts";
import { createApp } from "../src/index.ts";
import { resolvePublicNativeSession } from "../src/native-public-bridge.ts";
import { acquireNativeSessionLease } from "../src/native-session-lease.ts";
import { FramedFakeNativeSession } from "./native-facade-fixtures.ts";
import { appOptions, TestInput, TestOutput } from "./public-facade-fixtures.tsx";

describe("public native session injection", () => {
  it("borrows a supplied session", () => {
    const session = new FramedFakeNativeSession();
    registerLoadedNativeSession(session);
    const injection = resolvePublicNativeSession(session);

    expect(injection.sessionOwnership).toBe("caller");
    expect(injection.terminalOwnership).toBe("native");
    expect(injection.sessionFactory()).toBe(session);
    expect(session.isDisposed()).toBe(false);
  });

  it("rejects a headless session before it can claim physical output", () => {
    const session = new FramedFakeNativeSession(true);
    registerLoadedNativeSession(session);

    expect(() => resolvePublicNativeSession(session)).toThrow(
      "native session injection was rejected",
    );
  });

  it("creates and owns at most one factory session", () => {
    const session = new FramedFakeNativeSession();
    registerLoadedNativeSession(session);
    const factory = vi.fn<() => FramedFakeNativeSession>(() => session);
    const injection = resolvePublicNativeSession(factory);

    expect(injection.sessionOwnership).toBe("app");
    expect(injection.sessionFactory()).toBe(session);
    expect(factory).toHaveBeenCalledOnce();
    expect(() => injection.sessionFactory()).toThrow(/more than once/u);
  });

  it("rejects an incompatible session before mounting", () => {
    expect(() => resolvePublicNativeSession({})).toThrow("native session injection was rejected");
  });

  it("does not dispose an already-disposed factory result twice", () => {
    const session = new FramedFakeNativeSession();
    registerLoadedNativeSession(session);
    session.dispose();
    const injection = resolvePublicNativeSession(() => session);

    expect(() => injection.sessionFactory()).toThrow("native session injection was rejected");
    expect(session.disposeCalls()).toBe(1);
  });

  it("defers an app-owned native factory and keeps the provisional style conservative", async () => {
    const session = new FramedFakeNativeSession();
    Object.defineProperty(session, "terminalObservation", {
      value: () => ({
        route: "posix",
        columns: 80,
        rows: 24,
        colorDepth: "ansi16",
        inputIsTerminal: true,
        outputIsTerminal: true,
        headless: false,
      }),
    });
    registerLoadedNativeSession(session);
    const input = new TestInput();
    const output = new TestOutput();
    const factory = vi.fn<() => FramedFakeNativeSession>(() => session);
    const base = appOptions(input, output, {
      environment: {
        inputIsTTY: true,
        outputIsTTY: false,
        platform: "linux",
        rawModeAvailable: true,
      },
      nativeSession: factory,
    });
    const app = createApp({ ...base, styleEnvironment: { colorDepth: "truecolor" } });

    expect(factory).not.toHaveBeenCalled();
    expect(app.styleEnvironment).toMatchObject({ colorDepth: "monochrome", noColor: true });
    await app.dispose();
    expect(factory).not.toHaveBeenCalled();
    expect(session.disposeCalls()).toBe(0);
  });

  it("surfaces a native factory failure at start, not construction", async () => {
    const factory = vi.fn<() => FramedFakeNativeSession>(() => {
      throw new Error("native startup failed");
    });
    const app = createApp({
      ...appOptions(new TestInput(), new TestOutput(), { nativeSession: factory }),
    });

    expect(factory).not.toHaveBeenCalled();
    await expect(app.start()).rejects.toBeDefined();
    expect(factory).toHaveBeenCalledOnce();
  });

  it("keeps unstarted disposal retryable when restoration fails", () => {
    const session = new FramedFakeNativeSession();
    registerLoadedNativeSession(session);
    const configuration = resolvePublicNativeSession(() => session);
    configuration.sessionFactory();
    session.disposeError = new Error("restore failed");

    expect(() => configuration.disposeIfUnstarted?.()).toThrow("restore failed");
    session.disposeError = null;
    configuration.disposeIfUnstarted?.();

    expect(session.disposeCalls()).toBe(2);
  });

  it("cleans up a factory session when lease handoff fails", () => {
    const session = new FramedFakeNativeSession();
    registerLoadedNativeSession(session);
    const releaseExistingLease = acquireNativeSessionLease(session);
    const configuration = resolvePublicNativeSession(() => session);
    configuration.sessionFactory();

    expect(() => acquireNativeSessionLease(session)).toThrow(
      "native session is already attached to another application",
    );
    configuration.disposeIfUnstarted?.();
    releaseExistingLease();

    expect(session.disposeCalls()).toBe(1);
  });
});
