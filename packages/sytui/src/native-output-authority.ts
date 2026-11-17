import { NativeLoaderError } from "./host/native.ts";
import type { NativeSessionHandle } from "./host/index.ts";

import type { NativeOutputHandler } from "./native-output-boundary.ts";

export function assertNativeOutputAuthority(
  session: NativeSessionHandle,
  onOutput: NativeOutputHandler | undefined,
  outputOwnership: "host" | "native" = "host",
): void {
  const missing: string[] = [];
  if (onOutput === undefined && outputOwnership === "host") {
    missing.push("the physical output writer callback");
  }
  if (session.lastAppliedCommit === undefined) missing.push("lastAppliedCommit()");
  if (session.peekOutputWithProvenance === undefined) {
    missing.push("peekOutputWithProvenance()");
  }
  if (session.drainOutputWithProvenance === undefined) {
    missing.push("drainOutputWithProvenance()");
  }
  if (missing.length === 0) return;
  throw new NativeLoaderError(
    "SYTUI_NATIVE_API_UNSUPPORTED",
    `native output authority requires the framed native session API (${missing.join(", ")}); rebuild or install a current native artifact`,
  );
}
