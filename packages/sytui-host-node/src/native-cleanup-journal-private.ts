import { loadNativeBinding } from "./native-loader.ts";
import type {
  NativeCleanupJournalHandle,
  NativeCleanupJournalResult,
  NativeScavengeCursorJournalLocation,
} from "./native-cleanup-journal-types.ts";

export type {
  NativeCleanupJournalHandle,
  NativeCleanupJournalOutcome,
  NativeCleanupJournalResult,
  NativeCleanupStageKind,
} from "./native-cleanup-journal-types.ts";

const unavailable = (outcome: "unknown" | "unsupported"): NativeCleanupJournalHandle => {
  const result = Object.freeze({ outcome, reserved: 0, live: 0 });
  return Object.freeze({
    outcome,
    root: null,
    reconcile: (): NativeCleanupJournalResult => result,
    reserve: (): NativeCleanupJournalResult => result,
    commit: (): NativeCleanupJournalResult => result,
    finalize: (): NativeCleanupJournalResult => result,
    preserve: (): NativeCleanupJournalResult => result,
    attestPreserved: (): NativeCleanupJournalResult => result,
    close: (): void => {},
  });
};

/** Open the fixed private-runtime cleanup journal and preserve load failures as unknown. */
export function openNativeCleanupJournal(): NativeCleanupJournalHandle {
  if (process.platform === "win32") return unavailable("unsupported");
  try {
    return loadNativeBinding().createCleanupJournal?.() ?? unavailable("unknown");
  } catch {
    return unavailable("unknown");
  }
}

/** Open only the fixed cursor root bound to the retained cursor location. */
export function openNativeScavengeCursorCleanupJournal(
  location: NativeScavengeCursorJournalLocation,
): NativeCleanupJournalHandle {
  if (process.platform === "win32") return unavailable("unsupported");
  try {
    return (
      loadNativeBinding().createScavengeCursorCleanupJournal?.(location) ?? unavailable("unknown")
    );
  } catch {
    return unavailable("unknown");
  }
}
