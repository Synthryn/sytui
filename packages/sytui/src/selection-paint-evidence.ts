import type { NativeCommitEvidence } from "./host/index.ts";
import type { NativeSelectionPaintTicket } from "./selection-paint.ts";

const PAINT_EVIDENCE = new WeakMap<NativeCommitEvidence, NativeSelectionPaintTicket>();

export function withSelectionPaintEvidence(
  commit: NativeCommitEvidence,
  ticket: NativeSelectionPaintTicket,
  publish: () => void,
): void {
  if (PAINT_EVIDENCE.has(commit)) throw new Error("native paint evidence is already in delivery");
  PAINT_EVIDENCE.set(commit, ticket);
  try {
    publish();
  } finally {
    PAINT_EVIDENCE.delete(commit);
  }
}

export function takeSelectionPaintEvidence(
  commit: NativeCommitEvidence | null,
): NativeSelectionPaintTicket | undefined {
  if (commit === null) return undefined;
  const ticket = PAINT_EVIDENCE.get(commit);
  PAINT_EVIDENCE.delete(commit);
  return ticket;
}
