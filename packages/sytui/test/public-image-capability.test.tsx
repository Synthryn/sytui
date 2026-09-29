import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type CustomPaintNode } from "@sytui/core";
import { InputParser, type NativeSessionHandle } from "@sytui/host-node";
import { CustomPaint, clearCustomPaintReferences } from "@sytui/jsx";
import { Sparkline } from "../../sytui-ui/src/index.ts";
import { registerLoadedNativeSession } from "../../sytui-host-node/src/native.ts";
import {
  createHostInputAdmission,
  type PublicNativePointerAdmission,
} from "../src/public-interaction.ts";
import { createApp, type SytuiAdvancedAppOptions, type SytuiAppOptions } from "../src/index.ts";
import { FramedFakeNativeSession } from "./native-facade-fixtures.ts";
import { appOptions, TestInput, TestOutput } from "./public-facade-fixtures.tsx";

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

const cleanups: Array<() => Promise<void>> = [];

describe("public image capability", () => {
  beforeEach(() => {
    vi.stubEnv("COLORTERM", "");
    vi.stubEnv("NO_COLOR", "");
    vi.stubEnv("TERM", "xterm-256color");
  });

  afterEach(async () => {
    await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
    clearCustomPaintReferences();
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
    const staleEvents = new InputParser({ routeGeneration: "1" }).feed("\u001b[<0;1;1M\u001b[A", {
      atMs: 1,
    });
    const currentEvents = new InputParser({ routeGeneration: "2" }).feed("\u001b[<0;1;1M\u001b[A", {
      atMs: 1,
    });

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
    const app = createApp({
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

    const paint = CustomPaint({ node: publicPaintNode() });
    const sparkline = Sparkline({
      columns: 20,
      customPaint: paint,
      forceCell: !app.capabilities.supports("images"),
      series: [1, 2, 3],
    });
    expect(sparkline.children[0]).toBe(paint);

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

  it("admits native pointer callbacks only after the worker lease acknowledgement", async () => {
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
    const app = createApp({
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

    const starting = app.start();
    await acquisitionStarted.promise;
    expect(leaseRequests).toEqual([{ operation: "acquire" }]);
    const pointer = new InputParser({ routeGeneration: "1" }).feed("\u001b[<0;1;1M", {
      atMs: 1,
    });
    await expect(app.interaction.dispatchBatchAsync(pointer)).resolves.toMatchObject([
      { ok: true, value: { event: { type: "mouse" }, route: "ignored" } },
    ]);
    expect(pointerEvents).toEqual([]);

    acquisitionAcknowledgement.resolve();
    await starting;
    await expect(app.interaction.dispatchBatchAsync(pointer)).resolves.toMatchObject([
      { ok: true, value: { event: { action: "press", type: "mouse" }, route: "pointer" } },
    ]);
    expect(pointerEvents).toEqual(["press"]);
    await app.close();
    expect(leaseRequests).toEqual([{ operation: "acquire" }, { operation: "release" }]);
  });

  it("keeps host-owned pointer dispatch enabled", async () => {
    const pointerEvents: string[] = [];
    const app = createApp({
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
    const pointer = new InputParser({ routeGeneration: "1" }).feed("\u001b[<0;1;1M", {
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
    const app = createApp({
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
    const pointer = new InputParser({ routeGeneration: "1" }).feed("\u001b[<0;1;1M", {
      atMs: 1,
    });
    await expect(app.interaction.dispatchBatchAsync(pointer)).resolves.toMatchObject([
      { ok: true, value: { event: { type: "mouse" }, route: "ignored" } },
    ]);
    expect(pointerEvents).toEqual([]);
  });

  it("releases an acknowledged mouse lease while image proof is active", async () => {
    const native = nativeVectorGraphicsSession(true);
    const app = createApp({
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

  it("fails closed for missing proof, SSH, and NO_COLOR", async () => {
    const unknown = new FramedFakeNativeSession();
    registerLoadedNativeSession(unknown);
    const unknownApp = createApp({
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
      state: "unknown",
      source: "probe",
    });

    for (const environment of [
      {
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: true,
        platform: process.platform,
        rawModeAvailable: true,
        route: "ssh" as const,
        term: "xterm-256color",
      },
      {
        inputIsTTY: true,
        noColor: true,
        outputIsTTY: true,
        platform: process.platform,
        rawModeAvailable: true,
        term: "xterm-256color",
      },
    ]) {
      const native = nativeVectorGraphicsSession();
      const app = createApp({
        ...nativeAppOptions(new TestInput(), new TestOutput(), {
          environment,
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
      await app.start();
      expect(app.capabilities.supports("images")).toBe(false);
      expect(app.capabilities.get("images")).toMatchObject({
        state: "unknown",
        source: "probe",
      });
    }
  });
});

function nativeVectorGraphicsSession(withMouseLease = false): Readonly<{
  readonly session: FramedFakeNativeSession;
  readonly witness: () => NativeVectorGraphicsWitness | null;
  readonly proofFor: typeof nativeGraphicsProof;
  readonly setProof: (proof: unknown) => void;
  readonly invalidateOnResize: () => void;
  readonly mouseLeaseOperations: () => readonly ("acquire" | "release")[];
}> {
  const session = new FramedFakeNativeSession();
  let witness: NativeVectorGraphicsWitness | null = null;
  let proof: unknown = null;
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
    proofFor: nativeGraphicsProof,
    setProof: (next: unknown): void => {
      proof = next;
    },
    invalidateOnResize: (): void => {
      invalidateOnResize = true;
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
): SytuiAppOptions<Readonly<{ readonly label: string }>> {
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

function publicPaintNode(): CustomPaintNode {
  const color = { red: 1, green: 2, blue: 3 };
  return {
    bounds: { height: 1, width: 2, x: 0, y: 0 },
    clip: { height: 1, width: 2, x: 0, y: 0 },
    contractId: "sytui.custom-paint",
    damage: { height: 1, width: 2, x: 0, y: 0 },
    fallback: { cell: { color, kind: "solid" }, kind: "cell" },
    id: "charts.public-image-capability",
    kind: "custom-paint",
    payload: { color, kind: "solid" },
    payloadKind: "solid",
    requiredCapability: null,
    registered: true,
    revision: "0.1",
    semantics: { label: "capability chart", role: "graphic" },
    usage: { payloadBytes: 4, pathCommands: 0, semanticBytes: 15, textBytes: 0 },
    visibleBounds: { height: 1, width: 2, x: 0, y: 0 },
  };
}
