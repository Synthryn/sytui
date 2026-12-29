import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TerminalInputDecoder, type NativeSessionHandle } from "../src/host/index.ts";
import { registerLoadedNativeSession } from "../src/host/native.ts";
import {
  createHostInputAdmission,
  type PublicNativePointerAdmission,
} from "../src/public-interaction.ts";
import { type SytuiAdvancedAppOptions } from "../src/index.ts";
import { detectEnvironment } from "../src/terminal-services/environment.ts";
import { FramedFakeNativeSession } from "./native-facade-fake-session.ts";
import { appOptions, TestInput, TestOutput } from "./public-facade-fixtures.ts";
import { createSourceApp } from "../src/host-app.ts";
import type { SourceAppOptions } from "../src/host-source.ts";

type NativeMouseModeLeaseRequest = Parameters<
  NonNullable<NativeSessionHandle["setMouseModeLease"]>
>[0];

type NativeVectorGraphicsWitness = Readonly<{
  readonly route: string;
  readonly routeGeneration: string;
  readonly epoch: string;
}>;

type NativeVectorGraphicsProof = NativeVectorGraphicsWitness &
  Readonly<{
    readonly nativeSessionGeneration: string;
    readonly nativeRouteGeneration: string;
    readonly resizeGeneration: string;
  }>;

type DrawnProof = "holding" | "pending" | "open" | "cells";

const cleanups: Array<() => Promise<void>> = [];

describe("public image capability", () => {
  beforeEach(() => {
    vi.stubEnv("COLORTERM", "");
    vi.stubEnv("NO_COLOR", "");
    vi.stubEnv("TERM", "xterm-256color");
  });

  afterEach(async () => {
    await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
    vi.unstubAllEnvs();
  });

  it("keeps unacknowledged pointers fenced across route changes and rejects stale generations", () => {
    const firstRoute = { route: "posix", routeGeneration: "1", epoch: "0" } as const;
    const nextRoute = { route: "posix", routeGeneration: "2", epoch: "1" } as const;
    let admission: PublicNativePointerAdmission = {
      owner: "native",
      lease: "unacknowledged",
      route: firstRoute,
    };
    const filter = createHostInputAdmission(() => admission);
    const staleEvents = new TerminalInputDecoder({ routeGeneration: "1" }).feed(
      "\u001b[<0;1;1M\u001b[A",
      {
        atMs: 1,
      },
    );
    const currentEvents = new TerminalInputDecoder({ routeGeneration: "2" }).feed(
      "\u001b[<0;1;1M\u001b[A",
      {
        atMs: 1,
      },
    );

    expect(filter(staleEvents, nextRoute)).toMatchObject([{ type: "key" }]);
    expect(filter(currentEvents, nextRoute)).toMatchObject([{ type: "key" }]);
    admission = { ...admission, lease: "acknowledged" };
    expect(filter(currentEvents, nextRoute)).toMatchObject([{ type: "key" }]);
    admission = { ...admission, route: nextRoute };
    expect(filter(currentEvents, nextRoute)).toMatchObject([
      { type: "mouse", action: "press" },
      { type: "key" },
    ]);
    admission = { owner: "host", lease: "not-required", route: nextRoute };
    expect(filter(currentEvents, nextRoute)).toMatchObject([
      { type: "mouse", action: "press" },
      { type: "key" },
    ]);
  });

  it("keeps native image output and keyboard input without mouse lease support", async () => {
    const native = nativeVectorGraphicsSession();
    const input = new TestInput();
    const output = new TestOutput();
    const pointerEvents: string[] = [];
    let keyEvents = 0;
    const app = createSourceApp({
      ...nativeAppOptions(input, output, { nativeSession: native.session }),
      interactionOptions: {
        onKey: () => {
          keyEvents += 1;
          return true;
        },
        onMouse: (event) => {
          pointerEvents.push(event.action);
          return true;
        },
      },
    });
    cleanups.push(async () => {
      try {
        await app.close();
      } finally {
        native.session.dispose();
      }
    });

    expect(app.capabilities.supports("images")).toBe(false);
    expect(app.capabilities.get("images")).toMatchObject({ state: "unknown", source: "probe" });
    const beforeProof = app.capabilities.snapshot;
    expect(beforeProof.records).toContainEqual(
      expect.objectContaining({ feature: "images", state: "unknown", source: "probe" }),
    );
    expect(beforeProof.evidence).toContainEqual(
      expect.objectContaining({ feature: "images", state: "unknown", source: "probe" }),
    );
    await app.start();
    expect(native.session.commits.length).toBeGreaterThan(0);

    const inputStep = app.step();
    const sgr = new TextEncoder().encode("\u001b[<0;1;1M");
    const x10 = Uint8Array.from([0x1b, 0x5b, 0x4d, 0x20, 0x23, 0x22]);
    const focus = new TextEncoder().encode("\u001b[I\u001b[O");
    const key = new TextEncoder().encode("\u001b[A");
    input.emit("data", Uint8Array.from([...sgr, ...x10, ...focus, ...key]));
    const step = await inputStep;
    expect(step.input.events).toMatchObject([
      { type: "focus", focused: true },
      { type: "focus", focused: false },
      { type: "key" },
    ]);
    expect(pointerEvents).toEqual([]);
    expect(keyEvents).toBe(1);
    expect(native.session.fedInput).toEqual([]);

    const witness = requireWitness(native.witness());
    expect(witness).toEqual({
      route: app.capabilities.snapshot.route,
      routeGeneration: app.capabilities.snapshot.routeGeneration,
      epoch: app.capabilities.snapshot.epoch,
    });
    expect(app.capabilities.supports("images")).toBe(true);
    expect(app.capabilities.get("images")).toMatchObject({
      state: "observed",
      source: "probe",
      route: witness.route,
      routeGeneration: witness.routeGeneration,
      epoch: witness.epoch,
    });
    const withProof = app.capabilities.snapshot;
    expect(withProof.records).toContainEqual(
      expect.objectContaining({ feature: "images", state: "observed", epoch: witness.epoch }),
    );
    expect(withProof.evidence).toContainEqual(
      expect.objectContaining({ feature: "images", state: "observed", recognition: "confirmed" }),
    );

    const proof = nativeGraphicsProof(witness);
    native.invalidateOnResize();
    native.session.resize(80, 24);
    expect(app.capabilities.supports("images")).toBe(false);
    expect(app.capabilities.get("images")).toMatchObject({
      state: "unknown",
      epoch: witness.epoch,
    });
    const resizedSnapshot = app.capabilities.snapshot;
    expect(resizedSnapshot.records).toContainEqual(
      expect.objectContaining({ feature: "images", state: "unknown", epoch: witness.epoch }),
    );
    expect(resizedSnapshot.evidence).toContainEqual(
      expect.objectContaining({ feature: "images", state: "unknown" }),
    );
    for (const staleProof of [
      { ...proof, route: `${proof.route}-stale` },
      { ...proof, routeGeneration: `${proof.routeGeneration}-stale` },
      { ...proof, epoch: `${proof.epoch}-stale` },
      {
        route: proof.route,
        routeGeneration: proof.routeGeneration,
        epoch: proof.epoch,
      },
    ]) {
      native.setProof(staleProof);
      expect(app.capabilities.supports("images")).toBe(false);
    }
    native.setProof(nativeGraphicsProof(witness, "1"));
    expect(app.capabilities.supports("images")).toBe(true);
    expect(app.capabilities.snapshot.records).toContainEqual(
      expect.objectContaining({ feature: "images", state: "observed", epoch: witness.epoch }),
    );

    const resizeStep = app.step();
    output.columns = 21;
    output.rows = 5;
    output.emit("resize");
    await expect(resizeStep).resolves.toMatchObject({
      input: { events: [{ type: "resize", columns: 21, rows: 5 }] },
    });

    await app.close();
    expect(app.capabilities.supports("images")).toBe(false);
    expect(app.capabilities.get("images")).toMatchObject({ state: "unknown", source: "probe" });
    expect(app.capabilities.snapshot.records).toContainEqual(
      expect.objectContaining({ feature: "images", state: "unknown" }),
    );
  });

  it("admits native pointer callbacks from the mouse lease request on", async () => {
    const native = nativeVectorGraphicsSession();
    const acquisitionAcknowledgement = Promise.withResolvers<void>();
    const acquisitionStarted = Promise.withResolvers<void>();
    const leaseRequests: NativeMouseModeLeaseRequest[] = [];
    Object.defineProperty(native.session, "setMouseModeLease", {
      value: (request: NativeMouseModeLeaseRequest): Promise<void> => {
        leaseRequests.push(request);
        acquisitionStarted.resolve();
        return acquisitionAcknowledgement.promise;
      },
    });
    const pointerEvents: string[] = [];
    const app = createSourceApp({
      ...nativeAppOptions(new TestInput(), new TestOutput(), { nativeSession: native.session }),
      interactionOptions: {
        onMouse: (event) => {
          pointerEvents.push(event.action);
          return true;
        },
      },
    });
    cleanups.push(async () => {
      try {
        await app.close();
      } finally {
        native.session.dispose();
      }
    });

    const pointer = new TerminalInputDecoder({ routeGeneration: "1" }).feed("\u001b[<0;1;1M", {
      atMs: 1,
    });
    await expect(app.interaction.dispatchBatchAsync(pointer)).resolves.toMatchObject([
      { ok: true, value: { event: { type: "mouse" }, route: "ignored" } },
    ]);
    expect(pointerEvents).toEqual([]);

    const starting = app.start();
    await acquisitionStarted.promise;
    expect(leaseRequests).toEqual([{ operation: "acquire" }]);
    await expect(app.interaction.dispatchBatchAsync(pointer)).resolves.toMatchObject([
      { ok: true, value: { event: { action: "press", type: "mouse" }, route: "pointer" } },
    ]);
    expect(pointerEvents).toEqual(["press"]);

    acquisitionAcknowledgement.resolve();
    await starting;
    await app.close();
    expect(leaseRequests).toEqual([{ operation: "acquire" }, { operation: "release" }]);
  });

  it("keeps host-owned pointer dispatch enabled", async () => {
    const pointerEvents: string[] = [];
    const app = createSourceApp({
      ...appOptions(new TestInput(), new TestOutput()),
      interactionOptions: {
        onMouse: (event) => {
          pointerEvents.push(event.action);
          return true;
        },
      },
    });
    cleanups.push(() => app.close().then(() => undefined));

    await app.start();
    const pointer = new TerminalInputDecoder({ routeGeneration: "1" }).feed("\u001b[<0;1;1M", {
      atMs: 1,
    });
    await expect(app.interaction.dispatchBatchAsync(pointer)).resolves.toMatchObject([
      { ok: true, value: { event: { action: "press", type: "mouse" }, route: "pointer" } },
    ]);
    expect(pointerEvents).toEqual(["press"]);
  });

  it("keeps native pointer input closed when mouse support is not negotiated", async () => {
    const native = nativeVectorGraphicsSession();
    const leaseRequests: NativeMouseModeLeaseRequest[] = [];
    Object.defineProperty(native.session, "setMouseModeLease", {
      value: (request: NativeMouseModeLeaseRequest): Promise<void> => {
        leaseRequests.push(request);
        return Promise.resolve();
      },
    });
    const pointerEvents: string[] = [];
    const app = createSourceApp({
      ...nativeAppOptions(new TestInput(), new TestOutput(), {
        nativeSession: native.session,
        environment: {
          capabilities: { mouse: false },
          inputIsTTY: true,
          noColor: false,
          outputIsTTY: true,
          platform: process.platform,
          rawModeAvailable: true,
          term: "xterm-256color",
        },
      }),
      interactionOptions: {
        onMouse: (event) => {
          pointerEvents.push(event.action);
          return true;
        },
      },
    });
    cleanups.push(async () => {
      try {
        await app.close();
      } finally {
        native.session.dispose();
      }
    });

    await app.start();
    expect(app.styleEnvironment.mouse).toBe(false);
    expect(leaseRequests).toEqual([]);
    const pointer = new TerminalInputDecoder({ routeGeneration: "1" }).feed("\u001b[<0;1;1M", {
      atMs: 1,
    });
    await expect(app.interaction.dispatchBatchAsync(pointer)).resolves.toMatchObject([
      { ok: true, value: { event: { type: "mouse" }, route: "ignored" } },
    ]);
    expect(pointerEvents).toEqual([]);
  });

  it("releases an acknowledged mouse lease while image proof is active", async () => {
    const native = nativeVectorGraphicsSession(true);
    const app = createSourceApp({
      ...nativeAppOptions(new TestInput(), new TestOutput(), { nativeSession: native.session }),
    });
    cleanups.push(async () => {
      try {
        await app.close();
      } finally {
        native.session.dispose();
      }
    });

    await app.start();
    expect(app.capabilities.supports("images")).toBe(true);
    await app.close();
    expect(native.mouseLeaseOperations()).toEqual(["acquire", "release"]);
  });

  it("follows a fallback to cells once it has settled, and the recovery", async () => {
    const native = nativeVectorGraphicsSession();
    const app = createSourceApp({
      ...nativeAppOptions(new TestInput(), new TestOutput(), { nativeSession: native.session }),
    });
    cleanups.push(async () => {
      try {
        await app.close();
      } finally {
        native.session.dispose();
      }
    });
    const renderer = (): string =>
      detectEnvironment({ environment: { TERM: "xterm-kitty" }, capabilities: app.capabilities })
        .graphics.renderer.value;
    await app.start();
    expect(renderer()).toBe("kitty");
    const states: string[] = [];
    app.capabilities.subscribe(() => states.push(app.capabilities.get("images").state));
    const witness = requireWitness(native.witness());

    // A proof the engine is still asking about again keeps the answer while it draws pixels.
    native.setProof(null);
    await app.invalidate();
    expect(renderer()).toBe("kitty");

    native.setDrawn("cell", "cells");
    await app.invalidate();
    await app.invalidate();
    expect(renderer()).toBe("cell");

    // A new proof is running: cells stay until it answers.
    native.setDrawn("cell", "open");
    await app.invalidate();
    expect(renderer()).toBe("cell");

    native.setProof(nativeGraphicsProof(witness));
    native.setDrawn("kitty", "open");
    await app.invalidate();
    expect(renderer()).toBe("kitty");
    expect(states).toEqual(["unknown", "unsupported", "observed"]);
  });

  it("hears of a proof that arrives with a read and causes no commit", async () => {
    const native = nativeVectorGraphicsSession();
    const input = new TestInput();
    const app = createSourceApp({
      ...nativeAppOptions(input, new TestOutput(), { nativeSession: native.session }),
    });
    cleanups.push(async () => {
      try {
        await app.close();
      } finally {
        native.session.dispose();
      }
    });
    await app.start();
    const witness = requireWitness(native.witness());
    native.setProof(null);
    await app.invalidate();
    const states: string[] = [];
    app.capabilities.subscribe(() => states.push(app.capabilities.get("images").state));

    native.setProof(nativeGraphicsProof(witness));
    input.emit("data", new TextEncoder().encode("x"));
    await vi.waitFor(() => expect(states).toEqual(["observed"]));
  });

  it("tells the app of a proof announced while it is still opening", async () => {
    const native = nativeVectorGraphicsSession();
    const app = createSourceApp({
      ...nativeAppOptions(new TestInput(), new TestOutput(), { nativeSession: native.session }),
    });
    cleanups.push(async () => {
      try {
        await app.close();
      } finally {
        native.session.dispose();
      }
    });
    const atAnnouncement: boolean[] = [];
    app.capabilities.subscribe(() => atAnnouncement.push(app.capabilities.supports("images")));
    await app.start();
    await vi.waitFor(() => expect(atAnnouncement.at(-1)).toBe(true));
  });

  it("fails closed for missing proof and NO_COLOR", async () => {
    const unknown = new FramedFakeNativeSession();
    registerLoadedNativeSession(unknown);
    const unknownApp = createSourceApp({
      ...nativeAppOptions(new TestInput(), new TestOutput(), { nativeSession: unknown }),
    });
    cleanups.push(async () => {
      try {
        await unknownApp.close();
      } finally {
        unknown.dispose();
      }
    });
    await unknownApp.start();
    expect(unknownApp.capabilities.supports("images")).toBe(false);
    expect(unknownApp.capabilities.get("images")).toMatchObject({
      // This stand-in terminal reports no colour, so the app draws in cells.
      state: "unsupported",
      source: "probe",
    });

    const native = nativeVectorGraphicsSession();
    const colourless = createSourceApp({
      ...nativeAppOptions(new TestInput(), new TestOutput(), {
        environment: { noColor: true },
        nativeSession: native.session,
      }),
    });
    cleanups.push(async () => {
      try {
        await colourless.close();
      } finally {
        native.session.dispose();
      }
    });
    await colourless.start();
    // Without colour the app is drawn in cells: that is an answer, not an open question.
    expect(colourless.capabilities.get("images")).toMatchObject({
      state: "unsupported",
      source: "probe",
    });
  });

  it.each(["direct", "ssh"] as const)(
    "says what the engine draws on a %s route before, without and after the proof",
    async (route) => {
      const native = nativeVectorGraphicsSession();
      native.setDrawn("cell", "holding");
      const app = createSourceApp({
        ...nativeAppOptions(new TestInput(), new TestOutput(), {
          environment: { route },
          nativeSession: native.session,
        }),
      });
      cleanups.push(async () => {
        try {
          await app.close();
        } finally {
          native.session.dispose();
        }
      });
      const renderer = (terminal: string) =>
        detectEnvironment({ environment: { TERM: terminal }, capabilities: app.capabilities })
          .graphics.renderer;
      await app.start();
      const witness = requireWitness(native.witness());
      native.setProof(null);
      await app.invalidate();
      // Nothing is painted yet: only a terminal that speaks the protocol is laid out for pixels.
      expect(renderer("xterm-kitty")).toMatchObject({ value: "kitty", confidence: "inferred" });
      expect(renderer("xterm-256color")).toMatchObject({ value: "cell" });

      // No answer: the frames are cells, whatever the terminal is called.
      native.setDrawn("cell", "open");
      await app.invalidate();
      expect(renderer("xterm-kitty")).toMatchObject({ value: "cell", confidence: "inferred" });

      // The window after the first frame lays out for pixels ahead of the proof.
      native.setDrawn("cell", "pending");
      await app.invalidate();
      expect(renderer("xterm-256color")).toMatchObject({ value: "kitty" });

      // A late proof.
      native.setProof(nativeGraphicsProof(witness));
      native.setDrawn("kitty", "open");
      await app.invalidate();
      expect(app.capabilities.get("images").state).toBe("observed");
      expect(renderer("xterm-kitty")).toMatchObject({ value: "kitty", confidence: "observed" });
    },
  );

  it("says cells for an app whose frames the host writes, whatever the terminal is", async () => {
    const app = createSourceApp(appOptions(new TestInput(), new TestOutput()));
    cleanups.push(() => app.close().then(() => undefined));
    await app.start();
    expect(
      detectEnvironment({ environment: { TERM: "xterm-kitty" }, capabilities: app.capabilities })
        .graphics.renderer.value,
    ).toBe("cell");
  });
});

function nativeVectorGraphicsSession(withMouseLease = false): Readonly<{
  readonly session: FramedFakeNativeSession;
  readonly witness: () => NativeVectorGraphicsWitness | null;
  readonly setProof: (proof: unknown) => void;
  readonly invalidateOnResize: () => void;
  readonly setDrawn: (backend: "cell" | "kitty", proof: DrawnProof) => void;
  readonly mouseLeaseOperations: () => readonly ("acquire" | "release")[];
}> {
  const session = new FramedFakeNativeSession();
  let witness: NativeVectorGraphicsWitness | null = null;
  let proof: unknown = null;
  let drawn: { readonly backend: "cell" | "kitty"; readonly proof: DrawnProof } = {
    backend: "kitty",
    proof: "open",
  };
  let invalidateOnResize = false;
  let resizeGeneration = 0;
  const mouseLeases: ("acquire" | "release")[] = [];
  let mouseRestoreStatus: "ConfirmedRestored" | "Unknown" = "ConfirmedRestored";
  const resize = session.resize.bind(session);
  Object.defineProperties(session, {
    terminalObservation: {
      value: () => ({
        route: process.platform === "win32" ? "windows" : "posix",
        columns: 20,
        rows: 4,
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
        renderBackend: drawn.backend,
        graphicsProof: drawn.proof,
      }),
    },
    bindHostRouteWitness: {
      value: (next: NativeVectorGraphicsWitness | null): boolean => {
        witness = next;
        proof = next === null ? null : nativeGraphicsProof(next);
        return true;
      },
    },
    nativeVectorGraphicsEvidence: { value: () => proof },
    ...(withMouseLease
      ? {
          setMouseModeLease: {
            value: (request: { readonly operation: "acquire" | "release" }) => {
              mouseLeases.push(request.operation);
              mouseRestoreStatus =
                request.operation === "release" ? "ConfirmedRestored" : "Unknown";
              return Promise.resolve();
            },
          },
          mouseModeRestoreStatus: { value: () => mouseRestoreStatus },
        }
      : {}),
    resize: {
      value: (columns: number, rows: number) => {
        if (invalidateOnResize) proof = null;
        const result = resize(columns, rows);
        resizeGeneration += 1;
        return result;
      },
    },
  });
  registerLoadedNativeSession(session);
  return Object.freeze({
    session,
    witness: () => witness,
    setProof: (next: unknown): void => {
      proof = next;
    },
    invalidateOnResize: (): void => {
      invalidateOnResize = true;
    },
    setDrawn: (backend: "cell" | "kitty", state: DrawnProof): void => {
      drawn = { backend, proof: state };
    },
    mouseLeaseOperations: () => Object.freeze([...mouseLeases]),
  });
}

function nativeGraphicsProof(
  witness: NativeVectorGraphicsWitness,
  resizeGeneration = "0",
): NativeVectorGraphicsProof {
  return {
    ...witness,
    nativeSessionGeneration: "1",
    nativeRouteGeneration: "native-graphics-1",
    resizeGeneration,
  };
}

function nativeAppOptions(
  input: TestInput,
  output: TestOutput,
  options: Partial<SytuiAdvancedAppOptions> = {},
): SourceAppOptions<null> {
  return appOptions(input, output, {
    ...options,
    remote: options.remote ?? false,
    environment: {
      inputIsTTY: true,
      noColor: false,
      outputIsTTY: true,
      platform: process.platform,
      route: "direct",
      rawModeAvailable: true,
      term: "xterm-256color",
      ...options.environment,
    },
  });
}

function requireWitness(witness: NativeVectorGraphicsWitness | null): NativeVectorGraphicsWitness {
  if (witness === null) throw new Error("native route witness was not bound");
  return witness;
}
