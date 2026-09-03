import {
  createCustomPaintRegistry,
  type CustomPaintRegistry,
  type CustomPaintNativeRegistryAdapter,
} from "@sytui/core";

import {
  isLoadedNativeSession,
  loadNativeBinding,
  NativeLoaderError,
  type NativeSessionHandle,
  type NativeLoaderOptions,
} from "./native.ts";
import {
  bindNativeCustomPaintRequest,
  nativeCustomPaintSession,
  type NativeCustomPaintMutationReceipt,
  type NativeCustomPaintMutationRequest,
  type NativeCustomPaintNodeRequest,
  type NativeCustomPaintRegistrationInput,
  type NativeCustomPaintRegistryHandle,
} from "./native-custom-paint-private.ts";

const freeze = Object.freeze;

/** Create a typed custom PaintIR registry backed by the loaded native engine. */
export function createNativeCustomPaintRegistry(
  options: NativeLoaderOptions = {},
): CustomPaintRegistry {
  const binding = loadNativeBinding(options);
  const constructor = binding.NativeCustomPaintRegistry;
  if (constructor === undefined) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_API_UNSUPPORTED",
      "the loaded native artifact does not expose typed custom PaintIR registration",
    );
  }
  return createCustomPaintRegistry(nativeCustomPaintRegistry(new constructor()));
}

/** Adapt a loaded native registry without exposing its mutable handle. */
export function nativeCustomPaintRegistry(value: unknown): CustomPaintNativeRegistryAdapter {
  if (!isNativeCustomPaintRegistry(value)) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "the native custom PaintIR registry has an invalid shape",
    );
  }
  const handle = value;
  return freeze({
    instantiate: (request: NativeCustomPaintNodeRequest) => handle.instantiate(request),
    node: (request: NativeCustomPaintNodeRequest) => handle.node(request),
    register: (registration: NativeCustomPaintRegistrationInput) => handle.register(registration),
  });
}

/** Submit one retained custom-paint mutation through a loaded native session. */
export function commitNativeCustomPaint(
  session: Pick<NativeSessionHandle, "isDisposed">,
  request: NativeCustomPaintMutationRequest,
): NativeCustomPaintMutationReceipt {
  if (!isLoadedNativeSession(session)) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_API_UNSUPPORTED",
      "custom paint mutations require a session created by the loaded native binding",
    );
  }
  const adapter = nativeCustomPaintSession(session);
  if (adapter === undefined) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_API_UNSUPPORTED",
      "the loaded native artifact does not expose retained custom PaintIR mutations",
    );
  }
  return adapter.commit(bindNativeCustomPaintRequest(request, adapter.sessionIdentity));
}

/** Alias emphasizing that the operation crosses the host batch boundary. */
export const submitNativeCustomPaint = commitNativeCustomPaint;

function isNativeCustomPaintRegistry(value: unknown): value is NativeCustomPaintRegistryHandle {
  if (value === null || typeof value !== "object") return false;
  return (
    typeof nativeCustomPaintMethod(value, "register") === "function" &&
    typeof nativeCustomPaintMethod(value, "instantiate") === "function" &&
    typeof nativeCustomPaintMethod(value, "node") === "function"
  );
}

function nativeCustomPaintMethod(value: object, key: string): unknown {
  let current: object | null = value;
  while (current !== null) {
    const descriptor = Object.getOwnPropertyDescriptor(current, key);
    if (descriptor !== undefined) return "value" in descriptor ? descriptor.value : undefined;
    current = Reflect.getPrototypeOf(current);
  }
  return undefined;
}
