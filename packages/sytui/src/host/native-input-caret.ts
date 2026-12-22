import type { NativeInputCaretCandidate } from "./native-public-types.ts";
import {
  canonicalUint64,
  optionalTarget,
  requiredNumber,
  type NativeInputInvalid,
} from "./native-input.ts";
import { isRecord } from "../runtime/guards.ts";

export function nativeInputCaretCandidate(
  value: unknown,
  artifactPath: string,
  invalid: NativeInputInvalid,
): NativeInputCaretCandidate | null {
  if (value === undefined || value === null) return null;
  if (!isRecord(value))
    throw invalid("the artifact returned an invalid native caret candidate", artifactPath);
  const requiredField = (key: string): string => {
    const candidate = value[key];
    if (typeof candidate !== "string")
      throw invalid(`the artifact returned an invalid native caret ${key}`, artifactPath);
    return candidate;
  };
  const target = optionalTarget(value.target, artifactPath, invalid);
  if (target === null)
    throw invalid("the artifact returned a native caret candidate without a target", artifactPath);
  const canonical = (raw: string, label: string): string =>
    canonicalUint64(raw, label, artifactPath, invalid, "native caret");
  const session = canonical(target.session, "target session");
  const node = canonical(target.node, "target node");
  const generation = canonical(target.generation, "target generation");
  if (session === "0" || node === "0" || generation === "0")
    throw invalid("the artifact returned an invalid native caret target", artifactPath);
  const transaction = canonical(requiredField("transaction"), "transaction");
  if (transaction === "0")
    throw invalid("the artifact returned an invalid native caret transaction", artifactPath);
  const sessionGeneration = canonical(requiredField("sessionGeneration"), "session generation");
  const sceneRevision = canonical(requiredField("sceneRevision"), "scene revision");
  const rootEpoch = canonical(requiredField("rootEpoch"), "root epoch");
  const sourceOffsetUtf16 = requiredNumber(value, "sourceOffsetUtf16", artifactPath, invalid);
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
