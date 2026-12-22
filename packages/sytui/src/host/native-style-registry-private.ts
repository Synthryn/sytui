import type { StyleRegistryRegistrationInput } from "../core/style-registry.ts";

export type NativeStyleRegistryRegistrationInput = StyleRegistryRegistrationInput;

export interface NativeStyleRegistryHandle {
  readonly register: (registration: NativeStyleRegistryRegistrationInput) => unknown;
}

export function isNativeStyleRegistry(value: unknown): value is NativeStyleRegistryHandle {
  if (value === null || typeof value !== "object") return false;
  return typeof nativeMethod(value, "register") === "function";
}

function nativeMethod(value: object, key: string): unknown {
  let current: object | null = value;
  while (current !== null) {
    const descriptor = Object.getOwnPropertyDescriptor(current, key);
    if (descriptor !== undefined) return "value" in descriptor ? descriptor.value : undefined;
    current = Reflect.getPrototypeOf(current);
  }
  return undefined;
}
