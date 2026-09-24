import { describe, expect, it, vi } from "vitest";
import { loadedNativeSession } from "../src/native-binding.ts";
import { NativeLoaderError } from "../src/native-loader-error.ts";
import type { NativeSessionConstructor, NativeSessionValue } from "../src/native-session-types.ts";
import type { NativeSessionHandle } from "../src/native-public-types.ts";

interface NativeGraphicsMethods {
  readonly bind_host_route_witness?: (...args: readonly unknown[]) => unknown;
  readonly bindHostRouteWitness?: (...args: readonly unknown[]) => unknown;
  readonly native_vector_graphics_evidence?: (...args: readonly unknown[]) => unknown;
  readonly nativeVectorGraphicsEvidence?: (...args: readonly unknown[]) => unknown;
}

const routeWitness = Object.freeze({ route: "direct", routeGeneration: "4", epoch: "2" });
const vectorEvidence = Object.freeze({
  ...routeWitness,
  nativeSessionGeneration: "8",
  nativeRouteGeneration: "direct",
  resizeGeneration: "3",
});

describe("native vector graphics evidence adapter", () => {
  it("binds an exact host route witness and reads positive native proof", () => {
    const bind = vi.fn<(...args: readonly unknown[]) => unknown>(() => true);
    const session = loadedSession({
      bind_host_route_witness: bind,
      native_vector_graphics_evidence: () => vectorEvidence,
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

  it("preserves absent evidence as unknown and omits unsupported artifact methods", () => {
    const session = loadedSession({
      bind_host_route_witness: () => true,
      native_vector_graphics_evidence: () => null,
    });
    expect(session.nativeVectorGraphicsEvidence?.()).toBeNull();

    const unsupported = loadedSession({});
    expect(unsupported.bindHostRouteWitness).toBeUndefined();
    expect(unsupported.nativeVectorGraphicsEvidence).toBeUndefined();
  });

  it("rejects malformed host witnesses before calling the native binder", () => {
    const bind = vi.fn<(...args: readonly unknown[]) => unknown>(() => true);
    const session = loadedSession({
      bind_host_route_witness: bind,
      native_vector_graphics_evidence: () => null,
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
      bind_host_route_witness: () => true,
      native_vector_graphics_evidence: () => ({ ...vectorEvidence, extra: true }),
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
      bind_host_route_witness: () => true,
      native_vector_graphics_evidence: () => accessorEvidence,
    });
    expect(() => accessorSession.nativeVectorGraphicsEvidence?.()).toThrow(NativeLoaderError);
    expect(epochRead).toBe(false);
  });

  it("rejects invalid native generations and incomplete API pairs", () => {
    const badGeneration = loadedSession({
      bind_host_route_witness: () => true,
      native_vector_graphics_evidence: () => ({
        ...vectorEvidence,
        nativeSessionGeneration: "0",
      }),
    });
    expect(() => badGeneration.nativeVectorGraphicsEvidence?.()).toThrow(NativeLoaderError);

    const badBindingResult = loadedSession({
      bind_host_route_witness: () => "true",
      native_vector_graphics_evidence: () => null,
    });
    expect(() => badBindingResult.bindHostRouteWitness?.(routeWitness)).toThrow(NativeLoaderError);

    expect(() => loadedSession({ bind_host_route_witness: () => true })).toThrow(NativeLoaderError);
  });
});

function loadedSession(methods: NativeGraphicsMethods): NativeSessionHandle {
  const value: NativeSessionValue = {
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
    ...methods,
  };
  class NativeSession {
    readonly #value = value;

    constructor() {
      Object.assign(this, this.nativeValue());
    }

    nativeValue(): NativeSessionValue {
      return this.#value;
    }
  }
  const constructor: NativeSessionConstructor = NativeSession;
  const Session = loadedNativeSession(constructor, "native-vector-graphics-test", undefined);
  return new Session();
}

function bindWithUncheckedWitness(session: NativeSessionHandle, witness: unknown): unknown {
  const bind = session.bindHostRouteWitness;
  if (bind === undefined) throw new Error("host route witness binding is unavailable");
  return Reflect.apply(bind, session, [witness]);
}
