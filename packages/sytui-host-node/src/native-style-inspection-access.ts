import type { NativeInputTarget, NativeSessionHandle } from "./native-public-types.ts";
import type {
  NativeStyleInspectionQuery,
  NativeStyleInspectionRead,
} from "./native-style-inspection-types.ts";

/**
 * The loaded native artifact predates style inspection. Rebuilding or
 * reinstalling the native artifact is the only remedy; no fallback computes
 * styles in TypeScript.
 */
export class NativeStyleInspectionUnavailableError extends Error {
  readonly code = "SYTUI_NATIVE_STYLE_INSPECTION_UNAVAILABLE";
  readonly remedy =
    "rebuild or reinstall the native artifact so it exports selectStyleInspection and readStyleInspection";
  constructor(method: "selectStyleInspection" | "readStyleInspection") {
    super(`the loaded native artifact does not export ${method}; ${NATIVE_REMEDY}`);
    this.name = "NativeStyleInspectionUnavailableError";
  }
}

const NATIVE_REMEDY =
  "rebuild or reinstall the native artifact so it exports selectStyleInspection and readStyleInspection";

/**
 * Select the one node whose style producers Rust captures from its next class
 * lowering on, or pass `null` to disable. Capture is opt-in and not
 * retroactive: re-send or change the node's classes to obtain a record.
 */
export function selectNativeStyleInspection(
  session: NativeSessionHandle,
  target: NativeInputTarget | null,
): void {
  if (session.selectStyleInspection === undefined) {
    throw new NativeStyleInspectionUnavailableError("selectStyleInspection");
  }
  session.selectStyleInspection(target);
}

/**
 * Read the selected node's published winners, assignment provenance, retained
 * merge, and token variants for one exact publication. Stale, foreign,
 * unselected, evicted, and closed requests return `status: "refused"`.
 */
export function readNativeStyleInspection(
  session: NativeSessionHandle,
  query: NativeStyleInspectionQuery,
): NativeStyleInspectionRead {
  if (session.readStyleInspection === undefined) {
    throw new NativeStyleInspectionUnavailableError("readStyleInspection");
  }
  return session.readStyleInspection(query);
}
