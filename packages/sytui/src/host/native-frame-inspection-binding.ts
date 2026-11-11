import {
  nativeFrameInspectionEnabled,
  nativeFrameInspectionQuery,
  nativeFrameInspectionRead,
} from "./native-frame-inspection.ts";
import type {
  NativeFrameInspectionQuery,
  NativeFrameInspectionRead,
} from "./native-frame-inspection-types.ts";
import type { NativeSessionReceiverGuard } from "./native-loaded-session.ts";
import type { NativeSessionHandle } from "./native-public-types.ts";
import type { NativeSessionValue } from "./native-session-types.ts";

type NativeArtifactFailure = (message: string, artifactPath: string) => Error;

type NativeMethod = (...args: readonly unknown[]) => unknown;

function isMethod(value: unknown): value is NativeMethod {
  return typeof value === "function";
}

/**
 * Adapt the optional arm/read exports. Callers are validated before the
 * binding is reached and results are validated structurally after it.
 */
export function nativeOptionalFrameInspectionMethods(
  value: NativeSessionValue,
  artifactPath: string,
  receiverGuard: NativeSessionReceiverGuard,
  invalidArtifact: NativeArtifactFailure,
): Pick<NativeSessionHandle, "enableFrameInspection" | "readFrameInspection"> {
  const enable = value.enable_frame_inspection ?? value.enableFrameInspection;
  const read = value.read_frame_inspection ?? value.readFrameInspection;
  return {
    ...(isMethod(enable)
      ? {
          enableFrameInspection: function (this: unknown, enabled: boolean): void {
            receiverGuard(this);
            enable.call(value, nativeFrameInspectionEnabled(enabled));
          },
        }
      : {}),
    ...(isMethod(read)
      ? {
          readFrameInspection: function (
            this: unknown,
            query: NativeFrameInspectionQuery,
          ): NativeFrameInspectionRead {
            receiverGuard(this);
            const checked = nativeFrameInspectionQuery(query);
            return nativeFrameInspectionRead(
              read.call(value, checked),
              checked,
              artifactPath,
              invalidArtifact,
            );
          },
        }
      : {}),
  };
}
