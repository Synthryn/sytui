import type { NativeSessionReceiverGuard } from "./native-loaded-session.ts";
import type { NativeFrameWarning, NativeSessionHandle } from "./native-public-types.ts";

type NativeArtifactError = (message: string, artifactPath: string) => Error;

export function nativeOptionalFrameWarnings(
  value: Readonly<Record<string, unknown>>,
  artifactPath: string,
  receiverGuard: NativeSessionReceiverGuard,
  invalidArtifact: NativeArtifactError,
): Pick<NativeSessionHandle, "lastFrameWarnings"> {
  const lastFrameWarnings = value.last_frame_warnings ?? value.lastFrameWarnings;
  if (typeof lastFrameWarnings !== "function") return {};
  return {
    lastFrameWarnings(this: unknown): readonly NativeFrameWarning[] {
      receiverGuard(this);
      return nativeFrameWarnings(lastFrameWarnings.call(value), artifactPath, invalidArtifact);
    },
  };
}

function nativeFrameWarnings(
  value: unknown,
  artifactPath: string,
  invalidArtifact: NativeArtifactError,
): readonly NativeFrameWarning[] {
  if (!Array.isArray(value)) {
    throw invalidArtifact("the artifact returned non-array frame warnings", artifactPath);
  }
  const warnings: NativeFrameWarning[] = [];
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) {
      throw invalidArtifact("the artifact returned an invalid frame warning", artifactPath);
    }
    const code: unknown = Reflect.get(entry, "code");
    const sourceOrder: unknown =
      Reflect.get(entry, "sourceOrder") ?? Reflect.get(entry, "source_order");
    const message: unknown = Reflect.get(entry, "message");
    if (
      typeof code !== "string" ||
      typeof sourceOrder !== "string" ||
      typeof message !== "string"
    ) {
      throw invalidArtifact("the artifact returned an invalid frame warning", artifactPath);
    }
    warnings.push(Object.freeze({ code, sourceOrder, message }));
  }
  return Object.freeze(warnings);
}
