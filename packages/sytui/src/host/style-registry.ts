import {
  createStyleRegistry,
  type StyleRegistry,
  type StyleRegistryNativeRegistryAdapter,
  type StyleRegistryOptions,
} from "../core/style-registry.ts";

import { loadNativeBinding, NativeLoaderError, type NativeLoaderOptions } from "./native.ts";
import type {
  NativeStyleRegistryHandle,
  NativeStyleRegistryRegistrationInput,
} from "./native-style-registry-private.ts";

const freeze = Object.freeze;

export type NativeStyleRegistryOptions = NativeLoaderOptions & StyleRegistryOptions;

/** Create a typed StyleIR registry backed by the loaded native engine. */
export function createNativeStyleRegistry(
  options: NativeStyleRegistryOptions = {},
  registryOptions: StyleRegistryOptions = {},
): StyleRegistry {
  const { extensionRevision, namespace, revision, ...loaderOptions } = options;
  const binding = loadNativeBinding(loaderOptions);
  const constructor = binding.NativeStyleRegistry;
  if (constructor === undefined) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_API_UNSUPPORTED",
      "the loaded native artifact does not expose declarative StyleIR registration",
    );
  }
  return createStyleRegistry(nativeStyleRegistry(new constructor()), {
    ...registryOptions,
    ...(namespace === undefined ? {} : { namespace }),
    ...(revision === undefined ? {} : { revision }),
    ...(extensionRevision === undefined ? {} : { extensionRevision }),
  });
}

/** Adapt a loaded native StyleIR registry without exposing its mutable handle. */
export function nativeStyleRegistry(value: unknown): StyleRegistryNativeRegistryAdapter {
  if (!isNativeStyleRegistry(value)) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "the native StyleIR registry has an invalid shape",
    );
  }
  const handle = value;
  return freeze({
    register: (registration: NativeStyleRegistryRegistrationInput) => handle.register(registration),
  });
}

function isNativeStyleRegistry(value: unknown): value is NativeStyleRegistryHandle {
  if (value === null || typeof value !== "object") return false;
  return typeof nativeStyleRegistryMethod(value, "register") === "function";
}

function nativeStyleRegistryMethod(value: object, key: string): unknown {
  let current: object | null = value;
  while (current !== null) {
    const descriptor = Object.getOwnPropertyDescriptor(current, key);
    if (descriptor !== undefined) return "value" in descriptor ? descriptor.value : undefined;
    current = Reflect.getPrototypeOf(current);
  }
  return undefined;
}
