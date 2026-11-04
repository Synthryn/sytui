import type {
  NativeFrameInspectionQuery,
  NativeFrameInspectionRead,
} from "./native-frame-inspection-types.ts";
import type { NativeSessionHandle } from "./native-public-types.ts";

const REMEDY =
  "rebuild or reinstall the native artifact so it exports enableFrameInspection and readFrameInspection";

/**
 * The loaded native artifact predates frame inspection. Rebuilding or
 * reinstalling the native artifact is the only remedy; nothing is observed in
 * TypeScript instead.
 */
export class NativeFrameInspectionUnavailableError extends Error {
  readonly code = "SYTUI_NATIVE_FRAME_INSPECTION_UNAVAILABLE";
  readonly remedy = REMEDY;
  constructor(method: "enableFrameInspection" | "readFrameInspection") {
    super(`the loaded native artifact does not export ${method}; ${REMEDY}`);
    this.name = "NativeFrameInspectionUnavailableError";
  }
}

/**
 * Arm or disarm frame-producer inspection for commits admitted afterwards.
 * Opt-in and not retroactive; a disarmed session reads no clock and scans no frame.
 */
export function enableNativeFrameInspection(session: NativeSessionHandle, enabled: boolean): void {
  if (session.enableFrameInspection === undefined) {
    throw new NativeFrameInspectionUnavailableError("enableFrameInspection");
  }
  session.enableFrameInspection(enabled);
}

/**
 * Read the engine producer counts published for one exact commit. Stale,
 * disabled, unpublished, evicted, and closed requests return `status: "refused"`.
 */
export function readNativeFrameInspection(
  session: NativeSessionHandle,
  query: NativeFrameInspectionQuery,
): NativeFrameInspectionRead {
  if (session.readFrameInspection === undefined) {
    throw new NativeFrameInspectionUnavailableError("readFrameInspection");
  }
  return session.readFrameInspection(query);
}
