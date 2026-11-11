import type { NativeInputCaretCandidate } from "./native-public-types.ts";
import {
  canonicalUint64,
  isRecord,
  optionalTarget,
  requiredNumber,
  type NativeInputInvalid,
} from "./native-input.ts";

export function nativeInputCaretCandidate(
  value: unknown,
  artifactPath: string,
  invalid: NativeInputInvalid,
): NativeInputCaretCandidate | null {
  if (value === undefined || value === null) return null;
  if (!isRecord(value))
    throw invalid("the artifact returned an invalid native caret candidate", artifactPath);
  const requiredAlias = (snake: string, camel: string): string => {
    const candidate = value[snake] ?? value[camel];
    if (typeof candidate !== "string")
      throw invalid(`the artifact returned an invalid native caret ${camel}`, artifactPath);
    return candidate;
  };
  const target = optionalTarget(value.target, artifactPath, invalid);
  if (target === null)
    throw invalid("the artifact returned a native caret candidate without a target", artifactPath);
  const session = canonicalUint64(
    target.session,
    "target session",
    artifactPath,
    invalid,
    "native caret",
  );
  const node = canonicalUint64(target.node, "target node", artifactPath, invalid, "native caret");
  const generation = canonicalUint64(
    target.generation,
    "target generation",
    artifactPath,
    invalid,
    "native caret",
  );
  if (session === "0" || node === "0" || generation === "0")
    throw invalid("the artifact returned an invalid native caret target", artifactPath);
  const transaction = canonicalUint64(
    requiredAlias("transaction", "transaction"),
    "transaction",
    artifactPath,
    invalid,
    "native caret",
  );
  if (transaction === "0")
    throw invalid("the artifact returned an invalid native caret transaction", artifactPath);
  const sessionGeneration = canonicalUint64(
    requiredAlias("session_generation", "sessionGeneration"),
    "session generation",
    artifactPath,
    invalid,
    "native caret",
  );
  const sceneRevision = canonicalUint64(
    requiredAlias("scene_revision", "sceneRevision"),
    "scene revision",
    artifactPath,
    invalid,
    "native caret",
  );
  const rootEpoch = canonicalUint64(
    requiredAlias("root_epoch", "rootEpoch"),
    "root epoch",
    artifactPath,
    invalid,
    "native caret",
  );
  const sourceOffsetUtf16 = requiredNumber(
    { sourceOffsetUtf16: value.source_offset_utf16 ?? value.sourceOffsetUtf16 },
    "sourceOffsetUtf16",
    artifactPath,
    invalid,
  );
  if (sourceOffsetUtf16 < 0 || sourceOffsetUtf16 > 0xffff_ffff)
    throw invalid("the artifact returned an out-of-range native caret source offset", artifactPath);
  const affinity = value.affinity;
  if (affinity !== "leading" && affinity !== "trailing")
    throw invalid("the artifact returned an invalid native caret affinity", artifactPath);
  return Object.freeze({
    transaction,
    sessionGeneration,
    sceneRevision,
    rootEpoch,
    target: Object.freeze({ session, node, generation }),
    sourceOffsetUtf16,
    affinity,
  });
}
