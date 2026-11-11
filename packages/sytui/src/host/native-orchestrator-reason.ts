import type {
  NativeOrchestratorReconcileReason,
  NativeOrchestratorSourceCommit,
} from "./native-orchestrator-contract.ts";
import { cloneNativeSnapshot } from "./native-recovery-snapshot.ts";

export function cloneNativeReconcileReason(
  reason: NativeOrchestratorReconcileReason,
): NativeOrchestratorReconcileReason {
  const snapshot = cloneNativeSnapshot(reason);
  if (!isRecord(snapshot)) throw new TypeError("native reconciliation reason is malformed");
  switch (snapshot.kind) {
    case "initial":
      return Object.freeze({ kind: "initial" });
    case "source":
      if (!isNativeSourceCommit(snapshot.commit)) {
        throw new TypeError("native source reconciliation reason is malformed");
      }
      return Object.freeze({
        kind: "source",
        commit: Object.freeze({
          revision: snapshot.commit.revision,
          changes: Object.freeze(
            snapshot.commit.changes.map((change) =>
              Object.freeze({
                kind: change.kind,
                ...(change.source === undefined ? {} : { source: change.source }),
              }),
            ),
          ),
        }),
      });
    case "native":
      if (!Array.isArray(snapshot.events)) {
        throw new TypeError("native event reconciliation reason is malformed");
      }
      return Object.freeze({ kind: "native", events: snapshot.events });
    default:
      throw new TypeError("native reconciliation reason has an unknown kind");
  }
}

function isNativeSourceCommit(value: unknown): value is NativeOrchestratorSourceCommit {
  if (!isRecord(value) || typeof value.revision !== "bigint" || !Array.isArray(value.changes)) {
    return false;
  }
  return value.changes.every((change: unknown) => {
    if (!isRecord(change)) return false;
    if (
      change.kind !== "controller" &&
      change.kind !== "local-action" &&
      change.kind !== "source" &&
      change.kind !== "stream"
    ) {
      return false;
    }
    return change.source === undefined || typeof change.source === "string";
  });
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
