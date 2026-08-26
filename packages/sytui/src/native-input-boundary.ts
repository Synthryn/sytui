import type { NativeCommitEvidence, NativeInteractionEvidence } from "@sytui/host-node";

export const MAX_NATIVE_INPUT_ADMISSIONS = 4_096;

export function nativeEvidence(commit: NativeCommitEvidence): NativeInteractionEvidence {
  return Object.freeze({
    sessionGeneration: commit.sessionGeneration,
    sceneRevision: commit.sceneRevision,
    targets: Object.freeze([]),
    commit,
  });
}
