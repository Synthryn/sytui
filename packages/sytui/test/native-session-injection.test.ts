import { describe, expect, it, vi } from "vitest";

import { registerLoadedNativeSession } from "../../sytui-host-node/src/native.ts";
import { resolvePublicNativeSession } from "../src/native-public-bridge.ts";
import { FramedFakeNativeSession } from "./native-facade-fixtures.ts";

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
});
