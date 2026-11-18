import type { StyleRegistryRegistrationInput } from "../core/style-registry.ts";

/** Raw registration record accepted by the private native style bridge. */
export type NativeStyleRegistryRegistrationInput = StyleRegistryRegistrationInput;

export interface NativeStyleRegistryHandle {
  readonly register: (registration: NativeStyleRegistryRegistrationInput) => unknown;
}
