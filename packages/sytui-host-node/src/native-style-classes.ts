import { invalidNativeArtifact } from "./native-loader-error.ts";

/** One token the native style compiler rejects, with its reason. */
export interface NativeUnsupportedStyleClass {
  readonly token: string;
  readonly reason: string;
}

/** A class list split into what native `set-style-classes` accepts and the rest. */
export interface NativeStyleClassClassification {
  /** Accepted tokens joined by single spaces; applying it never fails on a token. */
  readonly accepted: string;
  readonly unsupported: readonly NativeUnsupportedStyleClass[];
}

/** Pure, session-independent classifier over the default theme. */
export type NativeStyleClassClassifier = (source: string) => NativeStyleClassClassification;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null;
}

/**
 * Thin validated shim over the native `classifyStyleClasses` export: it admits
 * the source before it crosses the boundary and validates the result shape, so
 * a malformed artifact fails closed. Native rejection of the accepted subset
 * (a cross-token limit) surfaces as the native error.
 */
export function nativeStyleClassClassifier(
  classify: (...args: readonly unknown[]) => unknown,
  artifactPath: string,
): NativeStyleClassClassifier {
  return (source) => {
    if (typeof source !== "string") throw new TypeError("style class source must be a string");
    const output = classify(source);
    if (!isRecord(output) || typeof output["accepted"] !== "string") {
      throw invalidNativeArtifact(
        "the artifact returned an invalid style classification",
        artifactPath,
      );
    }
    const unsupported = output["unsupported"];
    if (!Array.isArray(unsupported)) {
      throw invalidNativeArtifact(
        "the artifact returned an invalid style classification",
        artifactPath,
      );
    }
    const entries: NativeUnsupportedStyleClass[] = [];
    for (const entry of unsupported as readonly unknown[]) {
      if (
        !isRecord(entry) ||
        typeof entry["token"] !== "string" ||
        typeof entry["reason"] !== "string"
      ) {
        throw invalidNativeArtifact(
          "the artifact returned an invalid style classification",
          artifactPath,
        );
      }
      entries.push(Object.freeze({ token: entry["token"], reason: entry["reason"] }));
    }
    return Object.freeze({ accepted: output["accepted"], unsupported: Object.freeze(entries) });
  };
}
