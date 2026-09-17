import { loadNativeBinding } from "./native-loader.ts";
import type { NativeRetirementRequest, NativeRetirementResult } from "./native-retirement-types.ts";

export type {
  NativeRetirementOutcome,
  NativeRetirementRequest,
  NativeRetirementResult,
} from "./native-retirement-types.ts";

const unsupported = (): NativeRetirementResult => ({
  outcome: "unsupported",
  device: null,
  inode: null,
});

/**
 * Invoke the private native retirement seam. A missing or invalid native
 * artifact is deliberately unsupported; callers must leave the entry alone.
 */
export function retireNativeRuntimeEntry(request: NativeRetirementRequest): NativeRetirementResult {
  try {
    return loadNativeBinding().retireEntry?.(request) ?? unsupported();
  } catch {
    return unsupported();
  }
}
