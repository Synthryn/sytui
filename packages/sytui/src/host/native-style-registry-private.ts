import type { StyleRegistryRegistrationInput } from "../core/style-registry.ts";

export type NativeStyleRegistryRegistrationInput = StyleRegistryRegistrationInput;

export interface NativeStyleRegistryHandle {
  readonly register: (registration: NativeStyleRegistryRegistrationInput) => unknown;
}
