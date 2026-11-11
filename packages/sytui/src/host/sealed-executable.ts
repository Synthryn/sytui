import { loadNativeBinding } from "./native-loader.ts";
import type { NativeSealedExecutable } from "./native-session-types.ts";

/** Create a sealed Linux executable image through the attested native addon. */
export function createLinuxSealedExecutable(bytes: Uint8Array): NativeSealedExecutable | null {
  if (process.platform !== "linux") return null;
  const binding = loadNativeBinding();
  const create = binding.createSealedExecutable;
  return create === undefined ? null : create.call(binding, bytes);
}
