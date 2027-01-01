import type {
  NativeInputAdmission,
  NativeInputRecord,
  NativeInteractionRouteBridge,
} from "./host/index.ts";
import type {
  NativeInputRouteState,
  NativeInputRouteWork,
  PendingNativeInputEntry,
} from "./native-facade-input.ts";

import { keyRunLength } from "./direct-event-records.ts";
import type { InteractionError, InteractionErrorCode } from "./core/interaction-shared.ts";
import { interactionFailureOf } from "./host/interaction-handlers.ts";
import { logEvent } from "./core/logging.ts";

type NativeRecordRouteResults = Awaited<
  ReturnType<NativeInteractionRouteBridge["dispatchInputRecordsBatchAsync"]>
>;

export async function routeNativeInputRecordsInOrder(
  state: NativeInputRouteState,
  routeBridge: NativeInteractionRouteBridge,
  records: readonly NativeInputRecord[],
  admissions: readonly NativeInputAdmission[],
  work: NativeInputRouteWork,
): Promise<void> {
  const hooks = state.directEvents ?? null;
  const routableRecords: NativeInputRecord[] = [];
  const routableAdmissions: NativeInputAdmission[] = [];
  const routableIndexes: number[] = [];
  const routableBelongsToRead: boolean[] = [];
  const routeRoutable = async (): Promise<void> => {
    if (routableRecords.length === 0) return;
    const routeAdmissions =
      routableAdmissions.length === routableRecords.length ? routableAdmissions : [];
    const results = await routeBridge.dispatchInputRecordsBatchAsync(
      routableRecords,
      routeAdmissions,
    );
    recordNativeRecordRouteReceipts(
      routableRecords,
      routableIndexes,
      routableBelongsToRead,
      work.pendingEntries,
      results,
    );
    if (hooks !== null) {
      for (const [index, record] of routableRecords.entries()) {
        const result = results[index];
        hooks.postRouteRecord(record, result !== undefined && result.ok ? result.value : null);
      }
    }
    routableRecords.length = 0;
    routableAdmissions.length = 0;
    routableIndexes.length = 0;
    routableBelongsToRead.length = 0;
  };
  const route = async (): Promise<void> => {
    // The records behind the current one that a handler took together with it.
    let taken = 0;
    for (const [index, record] of records.entries()) {
      const consumed = work.consumed[index];
      const admission = admissions[index];
      if (consumed === undefined || admission === undefined)
        throw new Error("native input record route work is incomplete");
      state.onHandling?.();
      if (consumed || taken > 0) {
        taken = Math.max(0, taken - 1);
        await routeRoutable();
        consumeNativeRecord(routeBridge, record, admission);
        continue;
      }
      // Handlers read the focus and hover the previous record left behind. A wheel moves
      // neither, so a run of wheels stays queued and routes as one batch.
      const flushes =
        hooks !== null && !(record.event.type === "mouse" && record.event.action === "wheel");
      if (flushes) await routeRoutable();
      const run = { count: hooks === null ? 1 : keyRunLength(records, index), taken: false };
      if (hooks !== null && hooks.preRouteRecord(record, run)) {
        if (run.taken) taken = run.count - 1;
        await routeRoutable();
        consumeNativeRecord(routeBridge, record, admission);
        continue;
      }
      routableRecords.push(record);
      routableAdmissions.push(admission);
      routableIndexes.push(index);
      const belongsToRead = work.belongsToRead[index];
      if (belongsToRead === undefined)
        throw new Error("native input record route work is incomplete");
      routableBelongsToRead.push(belongsToRead);
      if (flushes) await routeRoutable();
    }
    await routeRoutable();
  };
  if (state.suppressNativeResize === undefined) await route();
  else await state.suppressNativeResize(route);
}

/**
 * Whether an error code says that the event itself cannot be routed: what the terminal sent names no
 * key, place or target the app has. The app can neither prevent nor repair that. The other codes
 * tell of a handler that failed or of a host in a state it must never be in, and end the app.
 */
const REFUSES_EVENT: Readonly<Record<InteractionErrorCode, boolean>> = {
  "interaction-command-conflict": false,
  "interaction-command-invalid": true,
  "interaction-command-missing": true,
  "interaction-event-failed": false,
  "interaction-focus-invalid": true,
  "interaction-hit-test-invalid": true,
  "interaction-limit-exceeded": false,
  "interaction-modal-invalid": false,
  // A press while another contact is down (two buttons, or a release lost to a resize), a
  // multi-contact sample, or a release with no press before it.
  "interaction-pointer-invalid": true,
  "interaction-target-invalid": true,
};

/** A command that needs arguments and is bound to a key shares a code with a key nobody knows. */
function refusesEvent(error: InteractionError): boolean {
  return REFUSES_EVENT[error.code] && error.operation !== "interaction.command.arguments";
}

/**
 * An unroutable event is not fatal; record why in the SYTUI_LOG file, never on the TTY. A terminal
 * reply or resize that arrives before the first frame has nothing to route to and is what every
 * start looks like: it is not recorded. A release the host tracked no press for (an element's own
 * pointer handlers took the press) dispatched nothing: a debug record. A rejected key, pointer or
 * paste is a warning.
 */
export function tolerateNativeRouteRejection(
  error: InteractionError,
  input: string,
  release = false,
): void {
  if (!refusesEvent(error)) throw interactionFailureOf(error);
  if (input === "reply" || input === "resize") return;
  const level = release && error.received[0] === "none" ? "debug" : "warn";
  logEvent(level, "sytui.native.route-rejected", {
    code: error.code,
    input,
    operation: error.operation,
    expected: error.expected,
    received: error.received,
  });
}

function consumeNativeRecord(
  routeBridge: NativeInteractionRouteBridge,
  record: NativeInputRecord,
  admission: NativeInputAdmission | undefined,
): void {
  const result = routeBridge.dispatchInputRecordConsumed(record, admission);
  if (!result.ok) tolerateNativeRouteRejection(result.error, record.event.type);
}

function recordNativeRecordRouteReceipts(
  records: readonly NativeInputRecord[],
  routableIndexes: readonly number[],
  routableBelongsToRead: readonly boolean[],
  pendingEntries: readonly PendingNativeInputEntry[],
  results: NativeRecordRouteResults,
): void {
  if (results.length !== records.length)
    throw new Error("native input record route returned an incomplete result set");
  for (const [index, result] of results.entries()) {
    const sourceIndex = routableIndexes[index];
    if (sourceIndex === undefined) throw new Error("native input record route has no source index");
    if (!result.ok) {
      const event = records[index]?.event;
      tolerateNativeRouteRejection(
        result.error,
        event?.type ?? "unknown",
        event?.type === "mouse" && event.action === "release",
      );
    } else if (routableBelongsToRead[index]) {
      const entry = pendingEntries.find((candidate) => candidate.sourceIndex === sourceIndex);
      if (entry !== undefined) entry.receipt = result.value;
    }
  }
}
