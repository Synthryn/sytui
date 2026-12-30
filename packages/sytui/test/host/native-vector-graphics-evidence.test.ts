import { describe, expect, it, vi } from "vitest";
import { loadedNativeSession } from "../../src/host/native-binding.ts";
import { nativeVectorGraphicsEvidenceMethods } from "../../src/host/native-vector-graphics-adapter.ts";
import { NativeLoaderError } from "../../src/host/native-loader-error.ts";
import type {
  NativeSessionConstructor,
  NativeSessionValue,
} from "../../src/host/native-session-types.ts";
import type { NativeSessionHandle } from "../../src/host/native-public-types.ts";

interface NativeGraphicsMethods {
  readonly terminalObservation?: (...args: readonly unknown[]) => unknown;
  readonly bindHostRouteWitness?: (...args: readonly unknown[]) => unknown;
  readonly nativeVectorGraphicsEvidence?: (...args: readonly unknown[]) => unknown;
}
interface NativeGraphicsMethodDescriptor {
  readonly value?: unknown;
  readonly get?: () => unknown;
  readonly set?: (value: unknown) => void;
  readonly configurable?: boolean;
  readonly enumerable?: boolean;
  readonly writable?: boolean;
}
type NativeGraphicsMethodName = keyof NativeGraphicsMethods;
type NativeGraphicsMethodDescriptors = Partial<
  Record<NativeGraphicsMethodName, NativeGraphicsMethodDescriptor>
>;
const NATIVE_GRAPHICS_METHOD_NAMES = [
  "terminalObservation",
  "bindHostRouteWitness",
  "nativeVectorGraphicsEvidence",
] as const;

const routeWitness = Object.freeze({ route: "direct", routeGeneration: "4", epoch: "2" });
const vectorEvidence = Object.freeze({
  ...routeWitness,
  nativeSessionGeneration: "8",
  nativeRouteGeneration: "direct",
  resizeGeneration: "3",
});
const terminalObservation = Object.freeze({
  route: "posix",
  columns: 80,
  rows: 24,
  colorDepth: "truecolor",
  inputIsTerminal: true,
  outputIsTerminal: true,
  headless: false,
  hostRoute: "ssh",
  hostRouteGeneration: "host-generation-a",
  hostRouteEpoch: "host-epoch-a",
  nativeSessionGeneration: "8",
  nativeRouteGeneration: "native-graphics-1",
  resizeGeneration: "3",
  graphicsReuploadGeneration: "0",
  renderBackend: "kitty",
  graphicsProof: "open",
  paintedBackend: "kitty",
  paintedReuploadGeneration: "0",
  picturesPending: true,
  graphicsLossReason: null,
  terminalVersion: "kitty(0.51.1)",
  keyboardProtocol: true,
  deviceAttributes: "62;52;",
  secondaryAttributes: "1;4000;29",
  graphicsAttributes: null,
  colorScheme: "light",
});

describe("native vector graphics evidence adapter", () => {
  it("binds an exact host route witness and reads positive native proof", () => {
    const bind = vi.fn<(...args: readonly unknown[]) => unknown>(() => true);
    const session = loadedSession({
      bindHostRouteWitness: bind,
      nativeVectorGraphicsEvidence: () => vectorEvidence,
    });

    expect(session.bindHostRouteWitness?.(routeWitness)).toBe(true);
    expect(bind).toHaveBeenCalledWith(routeWitness);
    const evidence = session.nativeVectorGraphicsEvidence?.();
    expect(evidence).toEqual(vectorEvidence);
    expect(evidence).not.toBe(vectorEvidence);
    expect(Object.isFrozen(evidence)).toBe(true);
  });

  it("accepts camel-case Node-API methods and preserves an unchanged binding", () => {
    const session = loadedSession({
      bindHostRouteWitness: () => false,
      nativeVectorGraphicsEvidence: () => vectorEvidence,
    });

    expect(session.bindHostRouteWitness?.(routeWitness)).toBe(false);
    expect(session.nativeVectorGraphicsEvidence?.()).toEqual(vectorEvidence);
  });

  it("resolves callable methods from the native prototype", () => {
    const session = loadedSession(
      {},
      {
        bindHostRouteWitness: { value: () => true },
        nativeVectorGraphicsEvidence: { value: () => vectorEvidence },
      },
    );

    expect(session.bindHostRouteWitness?.(routeWitness)).toBe(true);
    expect(session.nativeVectorGraphicsEvidence?.()).toEqual(vectorEvidence);
  });

  it("does not discover methods inherited from Object.prototype", () => {
    const bindingKey = "bindHostRouteWitness";
    const evidenceKey = "nativeVectorGraphicsEvidence";
    const objectPrototype = rootObjectPrototype();
    const binding = Object.getOwnPropertyDescriptor(objectPrototype, bindingKey);
    const evidence = Object.getOwnPropertyDescriptor(objectPrototype, evidenceKey);
    let getterCalls = 0;
    try {
      expect(
        Reflect.defineProperty(objectPrototype, bindingKey, {
          get: () => {
            getterCalls += 1;
            return () => true;
          },
          configurable: true,
        }),
      ).toBe(true);
      expect(
        Reflect.defineProperty(objectPrototype, evidenceKey, {
          value: () => vectorEvidence,
          configurable: true,
        }),
      ).toBe(true);
      const methods = nativeVectorGraphicsEvidenceMethods(
        nativeSessionValue(),
        "native-vector-graphics-test",
        () => undefined,
        (message) => new NativeLoaderError("SYTUI_NATIVE_ARTIFACT_INVALID", message, ""),
      );
      expect(methods).toEqual({});
      expect(getterCalls).toBe(0);
    } finally {
      restoreObjectPrototype(objectPrototype, bindingKey, binding);
      restoreObjectPrototype(objectPrototype, evidenceKey, evidence);
    }
  });

  it("preserves absent evidence as unknown and omits unsupported artifact methods", () => {
    const session = loadedSession({
      bindHostRouteWitness: () => true,
      nativeVectorGraphicsEvidence: () => null,
    });
    expect(session.nativeVectorGraphicsEvidence?.()).toBeNull();

    const unsupported = loadedSession({});
    expect(unsupported.bindHostRouteWitness).toBeUndefined();
    expect(unsupported.nativeVectorGraphicsEvidence).toBeUndefined();
  });

  it("rejects malformed host witnesses before calling the native binder", () => {
    const bind = vi.fn<(...args: readonly unknown[]) => unknown>(() => true);
    const session = loadedSession({
      bindHostRouteWitness: bind,
      nativeVectorGraphicsEvidence: () => null,
    });
    let routeRead = false;
    const accessorWitness = Object.defineProperties(
      {},
      {
        route: { enumerable: true, get: () => ((routeRead = true), "direct") },
        routeGeneration: { enumerable: true, value: "4" },
        epoch: { enumerable: true, value: "2" },
      },
    );

    expect(() => bindWithUncheckedWitness(session, accessorWitness)).toThrow(NativeLoaderError);
    expect(routeRead).toBe(false);
    expect(bind).not.toHaveBeenCalled();
    expect(() => bindWithUncheckedWitness(session, { ...routeWitness, extra: true })).toThrow(
      NativeLoaderError,
    );
    expect(bind).not.toHaveBeenCalled();
  });

  it("rejects non-exact or accessor-backed native proof without evaluating accessors", () => {
    const session = loadedSession({
      bindHostRouteWitness: () => true,
      nativeVectorGraphicsEvidence: () => ({ ...vectorEvidence, extra: true }),
    });
    expect(() => session.nativeVectorGraphicsEvidence?.()).toThrow(NativeLoaderError);

    let epochRead = false;
    const accessorEvidence = Object.defineProperties(
      {},
      {
        route: { enumerable: true, value: "direct" },
        routeGeneration: { enumerable: true, value: "4" },
        epoch: { enumerable: true, get: () => ((epochRead = true), "2") },
        nativeSessionGeneration: { enumerable: true, value: "8" },
        nativeRouteGeneration: { enumerable: true, value: "direct" },
        resizeGeneration: { enumerable: true, value: "3" },
      },
    );
    const accessorSession = loadedSession({
      bindHostRouteWitness: () => true,
      nativeVectorGraphicsEvidence: () => accessorEvidence,
    });
    expect(() => accessorSession.nativeVectorGraphicsEvidence?.()).toThrow(NativeLoaderError);
    expect(epochRead).toBe(false);
  });

  it("rejects invalid native generations and incomplete API pairs", () => {
    const badGeneration = loadedSession({
      bindHostRouteWitness: () => true,
      nativeVectorGraphicsEvidence: () => ({
        ...vectorEvidence,
        nativeSessionGeneration: "0",
      }),
    });
    expect(() => badGeneration.nativeVectorGraphicsEvidence?.()).toThrow(NativeLoaderError);

    const badBindingResult = loadedSession({
      bindHostRouteWitness: () => "true",
      nativeVectorGraphicsEvidence: () => null,
    });
    expect(() => badBindingResult.bindHostRouteWitness?.(routeWitness)).toThrow(NativeLoaderError);

    expect(() => loadedSession({ bindHostRouteWitness: () => true })).toThrow(NativeLoaderError);
    expect(() => loadedSession({}, { bindHostRouteWitness: { value: "not callable" } })).toThrow(
      NativeLoaderError,
    );
  });

  it("rejects NAPI method accessors without evaluating them", () => {
    let getterCalls = 0;
    expect(() =>
      loadedSession(
        {},
        {
          bindHostRouteWitness: {
            get: () => {
              getterCalls += 1;
              return () => true;
            },
          },
        },
      ),
    ).toThrow(NativeLoaderError);
    expect(getterCalls).toBe(0);
  });
});

describe("native terminal observation adapter", () => {
  it("preserves terminal facts with one validated session, route and resize stamp", () => {
    const session = loadedSession({ terminalObservation: () => terminalObservation });

    const observation = session.terminalObservation?.();

    expect(observation).toEqual(terminalObservation);
    expect(observation).not.toBe(terminalObservation);
    expect(Object.isFrozen(observation)).toBe(true);
  });

  it.each(["holding", "pending"] as const)("reads a proof that is %s", (graphicsProof) => {
    const observation = { ...terminalObservation, renderBackend: "cell", graphicsProof };
    const session = loadedSession({ terminalObservation: () => observation });

    expect(session.terminalObservation?.()).toMatchObject({ graphicsProof });
  });

  it("preserves unknown headless observations", () => {
    const observation = Object.freeze({
      route: "headless",
      columns: 80,
      rows: 24,
      inputIsTerminal: false,
      outputIsTerminal: false,
      headless: true,
      nativeSessionGeneration: "0",
      nativeRouteGeneration: "0",
      resizeGeneration: "0",
      graphicsReuploadGeneration: "0",
      renderBackend: "cell",
      graphicsProof: "open",
    });
    const session = loadedSession({ terminalObservation: () => observation });

    expect(session.terminalObservation?.()).toEqual({
      ...observation,
      colorDepth: null,
      hostRoute: null,
      hostRouteGeneration: null,
      hostRouteEpoch: null,
      graphicsLossReason: null,
      terminalVersion: null,
      keyboardProtocol: false,
      deviceAttributes: null,
      secondaryAttributes: null,
      graphicsAttributes: null,
      colorScheme: null,
      paintedBackend: null,
      paintedReuploadGeneration: null,
      picturesPending: false,
    });
  });

  it("rejects malformed route stamps and noncanonical generation integers", () => {
    for (const malformed of [
      { ...terminalObservation, nativeSessionGeneration: "08" },
      { ...terminalObservation, resizeGeneration: "18446744073709551616" },
      { ...terminalObservation, hostRouteEpoch: null },
    ]) {
      const session = loadedSession({ terminalObservation: () => malformed });
      expect(() => session.terminalObservation?.()).toThrow(NativeLoaderError);
    }
  });

  it("rejects observation accessors without evaluating them", () => {
    let generationRead = false;
    const accessorObservation = Object.defineProperty(
      { ...terminalObservation },
      "resizeGeneration",
      {
        enumerable: true,
        get: () => ((generationRead = true), "3"),
      },
    );
    const session = loadedSession({ terminalObservation: () => accessorObservation });

    expect(() => session.terminalObservation?.()).toThrow(NativeLoaderError);
    expect(generationRead).toBe(false);
  });
});

function nativeSessionValue(): NativeSessionValue {
  return {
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
  };
}

function loadedSession(
  methods: NativeGraphicsMethods,
  prototypeDescriptors: NativeGraphicsMethodDescriptors = {},
): NativeSessionHandle {
  const value: NativeSessionValue = { ...nativeSessionValue(), ...methods };
  class NativeSession {
    readonly #value = value;

    constructor() {
      Object.assign(this, this.nativeValue());
    }

    nativeValue(): NativeSessionValue {
      return this.#value;
    }
  }
  for (const name of NATIVE_GRAPHICS_METHOD_NAMES) {
    if (!Object.hasOwn(prototypeDescriptors, name)) continue;
    const descriptor = prototypeDescriptors[name];
    if (descriptor !== undefined) Object.defineProperty(NativeSession.prototype, name, descriptor);
  }
  const constructor: NativeSessionConstructor = NativeSession;
  const Session = loadedNativeSession(constructor, "native-vector-graphics-test", undefined);
  return new Session();
}

function restoreObjectPrototype(
  prototype: object,
  name: string,
  descriptor: PropertyDescriptor | undefined,
): void {
  if (descriptor === undefined) Reflect.deleteProperty(prototype, name);
  else Object.defineProperty(prototype, name, descriptor);
}

function rootObjectPrototype(): object {
  const prototype = Reflect.getPrototypeOf({});
  if (prototype === null) throw new Error("Object prototype is unavailable");
  return prototype;
}

function bindWithUncheckedWitness(session: NativeSessionHandle, witness: unknown): unknown {
  const bind = session.bindHostRouteWitness;
  if (bind === undefined) throw new Error("host route witness binding is unavailable");
  return Reflect.apply(bind, session, [witness]);
}
