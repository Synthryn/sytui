import { NativeLoaderError } from "./native-loader-error.ts";
import type {
  NativeCleanupJournalHandle,
  NativeCleanupJournalOutcome,
  NativeCleanupJournalResult,
  NativeCleanupStageKind,
  NativeScavengeCursorJournalLocation,
} from "./native-cleanup-journal-types.ts";

const OUTCOMES = new Set<string>([
  "disposed",
  "retained",
  "preserved",
  "busy",
  "budget",
  "unknown",
  "cap",
  "unsupported",
  "conflict",
]);

const STAGE_KINDS = new Set<string>(["remove", "ownerless", "owner-backup", "trash-receipt"]);

type NativeMethod = (...arguments_: readonly unknown[]) => unknown;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object";
}

function isOutcome(value: unknown): value is NativeCleanupJournalOutcome {
  return typeof value === "string" && OUTCOMES.has(value);
}

function method(value: Readonly<Record<string, unknown>>, name: string): NativeMethod | null {
  const candidate = value[name];
  return isNativeMethod(candidate) ? candidate : null;
}

function isNativeMethod(value: unknown): value is NativeMethod {
  return typeof value === "function";
}

function result(value: unknown, artifactPath: string): NativeCleanupJournalResult {
  if (
    !isRecord(value) ||
    !isOutcome(value.outcome) ||
    !Number.isSafeInteger(value.reserved) ||
    typeof value.reserved !== "number" ||
    value.reserved < 0 ||
    !Number.isSafeInteger(value.live) ||
    typeof value.live !== "number" ||
    value.live < 0
  ) {
    throw invalidArtifact(artifactPath, "the artifact returned an invalid cleanup journal result");
  }
  return Object.freeze({ outcome: value.outcome, reserved: value.reserved, live: value.live });
}

function identity(value: bigint, artifactPath: string): string {
  if (typeof value !== "bigint" || value < 0n) {
    throw invalidArtifact(artifactPath, "the cleanup journal identity is invalid");
  }
  return value.toString();
}

function stageKind(value: NativeCleanupStageKind, artifactPath: string): string {
  if (typeof value !== "string" || !STAGE_KINDS.has(value)) {
    throw invalidArtifact(artifactPath, "the cleanup journal stage kind is invalid");
  }
  return value;
}

function invalidArtifact(artifactPath: string, message: string): NativeLoaderError {
  return new NativeLoaderError("SYTUI_NATIVE_ARTIFACT_INVALID", message, artifactPath);
}

export function loadedNativeCleanupJournal(
  NativeTransaction: new () => unknown,
  artifactPath: string,
): () => NativeCleanupJournalHandle {
  return (): NativeCleanupJournalHandle =>
    nativeCleanupJournal(new NativeTransaction(), artifactPath);
}

export function loadedNativeScavengeCursorCleanupJournal(
  factory: (device: string, inode: string) => unknown,
  artifactPath: string,
): (location: NativeScavengeCursorJournalLocation) => NativeCleanupJournalHandle {
  return (location): NativeCleanupJournalHandle =>
    nativeCleanupJournal(
      factory(identity(location.device, artifactPath), identity(location.inode, artifactPath)),
      artifactPath,
    );
}

function nativeCleanupJournal(value: unknown, artifactPath: string): NativeCleanupJournalHandle {
  if (!isRecord(value)) {
    throw invalidArtifact(artifactPath, "the artifact returned an invalid cleanup journal");
  }
  const outcome = value.outcome;
  const root = value.root;
  const reconcile = method(value, "reconcile");
  const reserve = method(value, "reserve");
  const commit = method(value, "commit");
  const finalize = method(value, "finalize");
  const preserve = method(value, "preserve");
  const attestPreserved = method(value, "attestPreserved");
  const close = method(value, "close");
  if (
    !isOutcome(outcome) ||
    (root !== null && typeof root !== "string") ||
    reconcile === null ||
    reserve === null ||
    commit === null ||
    finalize === null ||
    preserve === null ||
    attestPreserved === null ||
    close === null
  ) {
    throw invalidArtifact(artifactPath, "the artifact returned an invalid cleanup journal");
  }
  let closed = false;
  const requireOpen = (): void => {
    if (closed) throw new TypeError("native cleanup journal transaction is closed");
  };
  return Object.freeze({
    outcome,
    root,
    reconcile: (): NativeCleanupJournalResult => {
      requireOpen();
      return result(Reflect.apply(reconcile, value, []), artifactPath);
    },
    reserve: (kind: NativeCleanupStageKind): NativeCleanupJournalResult => {
      requireOpen();
      return result(Reflect.apply(reserve, value, [stageKind(kind, artifactPath)]), artifactPath);
    },
    commit: (
      kind: NativeCleanupStageKind,
      device: bigint,
      inode: bigint,
    ): NativeCleanupJournalResult => {
      requireOpen();
      return result(
        Reflect.apply(commit, value, [
          stageKind(kind, artifactPath),
          identity(device, artifactPath),
          identity(inode, artifactPath),
        ]),
        artifactPath,
      );
    },
    finalize: (device: bigint, inode: bigint): NativeCleanupJournalResult => {
      requireOpen();
      return result(
        Reflect.apply(finalize, value, [
          identity(device, artifactPath),
          identity(inode, artifactPath),
        ]),
        artifactPath,
      );
    },
    preserve: (device: bigint, inode: bigint): NativeCleanupJournalResult => {
      requireOpen();
      return result(
        Reflect.apply(preserve, value, [
          identity(device, artifactPath),
          identity(inode, artifactPath),
        ]),
        artifactPath,
      );
    },
    attestPreserved: (device: bigint, inode: bigint): NativeCleanupJournalResult => {
      requireOpen();
      return result(
        Reflect.apply(attestPreserved, value, [
          identity(device, artifactPath),
          identity(inode, artifactPath),
        ]),
        artifactPath,
      );
    },
    close: (): void => {
      if (closed) return;
      closed = true;
      Reflect.apply(close, value, []);
    },
  });
}
