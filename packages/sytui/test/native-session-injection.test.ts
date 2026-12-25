import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";

import { registerLoadedNativeSession } from "../src/host/native.ts";
import { resolvePublicNativeSession } from "../src/native-public-bridge.ts";
import { acquireNativeSessionLease } from "../src/native-session-lease.ts";
import { FramedFakeNativeSession } from "./native-facade-fake-session.ts";
import { appOptions, TestInput, TestOutput } from "./public-facade-fixtures.ts";
import { createSourceApp } from "../src/host-app.ts";
import { staticSource } from "./support/host-source.ts";
import { omitUndefined } from "../src/runtime/optional.ts";
import { eventually } from "./support/eventually.ts";

function physicalNativeSession(
  columns = 20,
  rows = 4,
  colorDepth: () => string = () => "truecolor",
): Readonly<{
  readonly session: FramedFakeNativeSession;
  readonly observationCalls: () => number;
}> {
  const session = new FramedFakeNativeSession();
  let observationCalls = 0;
  Object.defineProperty(session, "terminalObservation", {
    value: () => {
      observationCalls += 1;
      return {
        route: "posix",
        columns,
        rows,
        colorDepth: colorDepth(),
        inputIsTerminal: true,
        outputIsTerminal: true,
        headless: false,
        hostRoute: null,
        hostRouteGeneration: null,
        hostRouteEpoch: null,
        nativeSessionGeneration: "1",
        nativeRouteGeneration: "direct",
        resizeGeneration: "0",
      };
    },
  });
  let mouseModeActive = false;
  Object.defineProperty(session, "setMouseModeLease", {
    value: (request: { readonly operation: "acquire" | "release" }) => {
      mouseModeActive = request.operation === "acquire";
      return Promise.resolve();
    },
  });
  Object.defineProperty(session, "mouseModeRestoreStatus", {
    value: () => (mouseModeActive ? "Unknown" : "ConfirmedRestored"),
  });
  return Object.freeze({ session, observationCalls: () => observationCalls });
}

function provedSshNativeSession(initialProofAvailable = true): Readonly<{
  readonly session: FramedFakeNativeSession;
  readonly setProof: (available: boolean) => void;
}> {
  const session = new FramedFakeNativeSession();
  let witness: {
    readonly route: string;
    readonly routeGeneration: string;
    readonly epoch: string;
  } | null = null;
  let proofAvailable = initialProofAvailable;
  let columns = 20;
  let rows = 4;
  let resizeGeneration = 0;
  const originalResize = session.resize.bind(session);
  Object.defineProperties(session, {
    terminalObservation: {
      value: () => ({
        route: process.platform === "win32" ? "windows" : "posix",
        columns,
        rows,
        colorDepth: "truecolor",
        inputIsTerminal: true,
        outputIsTerminal: true,
        headless: false,
        hostRoute: witness?.route ?? null,
        hostRouteGeneration: witness?.routeGeneration ?? null,
        hostRouteEpoch: witness?.epoch ?? null,
        nativeSessionGeneration: "1",
        nativeRouteGeneration: witness === null ? "direct" : "native-graphics-1",
        resizeGeneration: String(resizeGeneration),
      }),
    },
    bindHostRouteWitness: {
      value: (next: typeof witness): boolean => {
        witness = next;
        return true;
      },
    },
    nativeVectorGraphicsEvidence: {
      value: () =>
        proofAvailable && witness !== null
          ? {
              ...witness,
              nativeSessionGeneration: "1",
              nativeRouteGeneration: "native-graphics-1",
              resizeGeneration: String(resizeGeneration),
            }
          : null,
    },
    resize: {
      value: (nextColumns: number, nextRows: number) => {
        const result = originalResize(nextColumns, nextRows);
        columns = nextColumns;
        rows = nextRows;
        resizeGeneration += 1;
        proofAvailable = false;
        return result;
      },
    },
  });
  registerLoadedNativeSession(session);
  return Object.freeze({
    session,
    setProof: (available: boolean): void => {
      proofAvailable = available;
    },
  });
}

async function waitForColorDepth(
  app: Readonly<{ readonly styleEnvironment: Readonly<{ readonly colorDepth?: string }> }>,
  expected: string,
): Promise<void> {
  await eventually(() => expect(app.styleEnvironment.colorDepth).toBe(expected));
}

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

  it("keeps missing observation generations unknown and rejects them for SSH trust", async () => {
    const session = new FramedFakeNativeSession();
    registerLoadedNativeSession(session);
    const configuration = resolvePublicNativeSession(session);
    expect(configuration.observation).toMatchObject({
      route: "native",
      hostRoute: null,
      hostRouteGeneration: null,
      hostRouteEpoch: null,
      nativeSessionGeneration: "0",
      nativeRouteGeneration: "unknown",
      resizeGeneration: "0",
    });

    const app = createSourceApp(
      appOptions(new TestInput(), new TestOutput(), {
        nativeSession: session,
        remote: false,
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          route: "ssh",
          term: "xterm-256color",
        },
      }),
    );

    await app.start();
    await app.whenIdle();
    expect(app.styleEnvironment).toMatchObject({
      ascii: true,
      colorDepth: "monochrome",
      noColor: true,
    });
    await app.close();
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
        hostRoute: null,
        hostRouteGeneration: null,
        hostRouteEpoch: null,
        nativeSessionGeneration: "1",
        nativeRouteGeneration: "direct",
        resizeGeneration: "0",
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
    const app = createSourceApp({ ...base, styleEnvironment: { colorDepth: "truecolor" } });

    expect(factory).not.toHaveBeenCalled();
    expect(app.styleEnvironment).toMatchObject({ colorDepth: "monochrome", noColor: true });
    await app.dispose();
    expect(factory).not.toHaveBeenCalled();
    expect(session.disposeCalls()).toBe(0);
  });

  it("adopts a factory session's current physical color observation before rendering", async () => {
    const { session, observationCalls } = physicalNativeSession();
    registerLoadedNativeSession(session);
    const factory = vi.fn<() => FramedFakeNativeSession>(() => session);
    const base = appOptions(new TestInput(), new TestOutput(), {
      nativeSession: factory,
      remote: false,
    });
    const app = createSourceApp({ ...base, styleEnvironment: { colorScheme: "light" } });

    expect(app.styleEnvironment).toMatchObject({
      ascii: true,
      colorDepth: "monochrome",
      noColor: true,
    });
    await app.start();
    await app.whenIdle();

    expect(factory).toHaveBeenCalledOnce();
    expect(observationCalls()).toBeGreaterThan(0);
    expect(app.styleEnvironment).toMatchObject({
      ascii: false,
      colorDepth: "truecolor",
      colorScheme: "light",
      noColor: false,
    });
    expect(session.contexts.at(-1)).toMatchObject({ colorDepth: "truecolor", noColor: false });
    await app.close();
    expect(session.disposeCalls()).toBe(1);
  });

  it.each([
    { style: {}, first: "ansi256", expected: "truecolor" },
    { style: { colorDepth: "ansi16" }, first: "ansi16", expected: "ansi16" },
  ] as const)(
    "raises a local app from $first to $expected once its terminal confirms 24-bit colour",
    async ({ style, first, expected }) => {
      let reported = "ansi256";
      const { session } = physicalNativeSession(20, 4, () => reported);
      registerLoadedNativeSession(session);
      const input = new TestInput();
      const base = appOptions(input, new TestOutput(), {
        nativeSession: () => session,
        remote: false,
      });
      const app = createSourceApp({ ...base, styleEnvironment: style });
      await app.start();
      await app.whenIdle();
      expect(app.styleEnvironment.colorDepth).toBe(first);

      reported = "truecolor";
      input.emit("data", Uint8Array.of(0x1b, 0x5b, 0x3f, 0x36, 0x32, 0x63));
      const wanted = { colorDepth: expected, noColor: false };
      await eventually(() => expect(session.contexts.at(-1)).toMatchObject(wanted));
      await app.whenIdle();
      expect(app.styleEnvironment).toMatchObject(wanted);

      await app.close();
    },
  );

  it("keeps the native terminal colour over SSH across a resize that drops the graphics proof", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const native = provedSshNativeSession();
    let label = "first";
    const base = appOptions(input, output, {
      nativeSession: () => native.session,
      remote: false,
      environment: {
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: true,
        platform: process.platform,
        rawModeAvailable: true,
        route: "ssh",
        term: "xterm-kitty",
      },
    });
    const app = createSourceApp({
      ...base,
      source: { ...base.source, getSnapshot: () => ({ label }) },
    });

    await app.start();
    await app.whenIdle();
    expect(app.styleEnvironment).toMatchObject({ colorDepth: "truecolor", noColor: false });
    expect(native.session.contexts.at(-1)).toMatchObject({
      colorDepth: "truecolor",
      noColor: false,
    });

    output.columns = 21;
    output.rows = 5;
    input.columns = 21;
    input.rows = 5;
    const resizeStep = app.step();
    output.emit("resize");
    await resizeStep;
    await app.whenIdle();
    label = "resized";
    await app.invalidate();
    await app.whenIdle();
    expect(app.styleEnvironment).toMatchObject({ colorDepth: "truecolor", noColor: false });
    expect(native.session.contexts.at(-1)).toMatchObject({
      colorDepth: "truecolor",
      noColor: false,
    });

    native.setProof(true);
    label = "restored";
    await app.invalidate();
    await app.whenIdle();
    expect(app.styleEnvironment).toMatchObject({ colorDepth: "truecolor", noColor: false });
    expect(native.session.contexts.at(-1)).toMatchObject({
      colorDepth: "truecolor",
      noColor: false,
    });
    await app.close();
    expect(native.session.disposeCalls()).toBe(1);
  });

  it("uses the native terminal colour over SSH before any graphics proof", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const native = provedSshNativeSession(false);
    const app = createSourceApp(
      appOptions(input, output, {
        nativeSession: () => native.session,
        remote: false,
        environment: {
          inputIsTTY: true,
          noColor: false,
          outputIsTTY: true,
          platform: process.platform,
          rawModeAvailable: true,
          route: "ssh",
          term: "xterm-kitty",
        },
      }),
    );

    await app.start();
    expect(app.styleEnvironment.colorDepth).toBe("truecolor");
    native.setProof(true);
    const step = app.step();
    input.emit("data", Uint8Array.of(0x1b, 0x5b, 0x30, 0x6e));
    await step;
    await waitForColorDepth(app, "truecolor");
    await app.whenIdle();
    expect(app.styleEnvironment).toMatchObject({ colorDepth: "truecolor", noColor: false });
    expect(native.session.contexts.at(-1)).toMatchObject({
      colorDepth: "truecolor",
      noColor: false,
    });
    await app.close();
  });

  // The native owner reads the size from the terminal; the host learns it from a later resize
  // event. Either side can be ahead when the first frame is rendered.
  it.each([
    { label: "the native session", native: [171, 47], host: [20, 4] },
    { label: "the host", native: [20, 4], host: [171, 47] },
  ] as const)(
    "keeps the color depth when $label saw a startup resize first",
    async ({ native, host }) => {
      const input = new TestInput();
      const output = new TestOutput();
      const { session } = physicalNativeSession(...native);
      registerLoadedNativeSession(session);
      const factory = vi.fn<() => FramedFakeNativeSession>(() => session);
      const app = createSourceApp(
        appOptions(input, output, { nativeSession: factory, remote: false }),
      );

      [output.columns, output.rows] = host;
      await app.start();
      await app.whenIdle();

      expect(app.styleEnvironment).toMatchObject({
        ascii: false,
        colorDepth: "truecolor",
        noColor: false,
      });
      expect(session.contexts.at(-1)).toMatchObject({ colorDepth: "truecolor", noColor: false });
      await app.close();
      expect(session.disposeCalls()).toBe(1);
    },
  );

  it.each([
    { label: "NO_COLOR", route: undefined, noColor: true, ascii: false },
    { label: "SSH", route: "ssh" as const, noColor: false, ascii: true },
  ])("keeps $label factory observations conservative", async ({ route, noColor, ascii }) => {
    const input = new TestInput();
    const output = new TestOutput();
    const { session } = physicalNativeSession();
    registerLoadedNativeSession(session);
    const factory = vi.fn<() => FramedFakeNativeSession>(() => session);
    const app = createSourceApp(
      appOptions(input, output, {
        nativeSession: factory,
        remote: false,
        environment: omitUndefined({
          inputIsTTY: true,
          noColor,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          route,
          term: "xterm-256color",
        }),
      }),
    );

    await app.start();
    await app.whenIdle();

    expect(app.styleEnvironment).toMatchObject({
      ascii,
      colorDepth: "monochrome",
      noColor: true,
    });
    await app.close();
  });

  it("surfaces a native factory failure at start, not construction", async () => {
    const factory = vi.fn<() => FramedFakeNativeSession>(() => {
      throw new Error("native startup failed");
    });
    const app = createSourceApp(
      appOptions(new TestInput(), new TestOutput(), { nativeSession: factory }),
    );

    expect(factory).not.toHaveBeenCalled();
    await expect(app.start()).rejects.toThrow("native startup failed");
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

  it("releases the second app's source subscription when the session lease rejects its start", async () => {
    const events: string[] = [];
    const configured = staticSource(createElement("text", null, "ready"));
    const session = new FramedFakeNativeSession();
    registerLoadedNativeSession(session);
    const first = createSourceApp(
      appOptions(new TestInput(), new TestOutput(), { nativeSession: session }),
    );
    const second = createSourceApp({
      ...appOptions(new TestInput(), new TestOutput(), { nativeSession: session }),
      source: {
        ...configured,
        subscribe: (listener) => {
          events.push("subscribe");
          const unsubscribe = configured.subscribe(listener);
          return (): void => {
            events.push("unsubscribe");
            unsubscribe();
          };
        },
        dispose: (): void => {
          events.push("dispose");
          configured.dispose?.();
        },
      },
    });

    await first.start();
    await expect(second.start()).rejects.toMatchObject({ code: "SYTUI_APP_INVALID_STATE" });

    expect(events).toEqual(["subscribe", "unsubscribe", "dispose"]);
    expect(second.snapshot.state).toBe("closed");
    await expect(first.invalidate()).resolves.not.toBeNull();
    await first.close();
    session.dispose();
  });
});
