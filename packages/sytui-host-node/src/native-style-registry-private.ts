import type { StyleRegistryRegistrationInput } from "@sytui/core";

/** Raw registration record accepted by the private native style bridge. */
export type NativeStyleRegistryRegistrationInput = StyleRegistryRegistrationInput;

export interface NativeStyleRegistryHandle {
  readonly register: (registration: NativeStyleRegistryRegistrationInput) => unknown;
}

export interface NativeStyleRegistryConstructor {
  new (): unknown;
}
