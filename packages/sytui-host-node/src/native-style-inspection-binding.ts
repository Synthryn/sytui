import type { NativeSessionReceiverGuard } from "./native-loaded-session.ts";
import type { NativeInputTarget, NativeSessionHandle } from "./native-public-types.ts";
import type { NativeSessionValue } from "./native-session-types.ts";
import {
  nativeStyleInspectionQuery,
  nativeStyleInspectionRead,
  nativeStyleInspectionTarget,
} from "./native-style-inspection.ts";
import type {
  NativeStyleInspectionQuery,
  NativeStyleInspectionRead,
} from "./native-style-inspection-types.ts";

type NativeArtifactFailure = (message: string, artifactPath: string) => Error;

type NativeMethod = (...args: readonly unknown[]) => unknown;

function isMethod(value: unknown): value is NativeMethod {
  return typeof value === "function";
}

/**
 * Adapt the optional select/read exports. Callers are validated before the
 * binding is reached and results are validated structurally after it.
 */
export function nativeOptionalStyleInspectionMethods(
  value: NativeSessionValue,
  artifactPath: string,
  receiverGuard: NativeSessionReceiverGuard,
  invalidArtifact: NativeArtifactFailure,
): Pick<NativeSessionHandle, "selectStyleInspection" | "readStyleInspection"> {
  const select = value.select_style_inspection ?? value.selectStyleInspection;
  const read = value.read_style_inspection ?? value.readStyleInspection;
  return {
    ...(isMethod(select)
      ? {
          selectStyleInspection: function (this: unknown, target: NativeInputTarget | null): void {
            receiverGuard(this);
            select.call(value, target === null ? null : nativeStyleInspectionTarget(target));
          },
        }
      : {}),
    ...(isMethod(read)
      ? {
          readStyleInspection: function (
            this: unknown,
            query: NativeStyleInspectionQuery,
          ): NativeStyleInspectionRead {
            receiverGuard(this);
            const checked = nativeStyleInspectionQuery(query);
            return nativeStyleInspectionRead(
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
