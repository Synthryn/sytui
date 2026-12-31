import type { NativeHitTestReceipt, NativeInputRecord } from "./native-public-types.ts";

const hitTests = new WeakMap<object, NativeHitTestReceipt | null>();
const routeCancellations = new WeakMap<object, NativeInputRouteCancellation>();
const MAX_NATIVE_INPUT_OFFSET = "18446744073709551615";
export const MAX_NATIVE_INPUT_ADMISSIONS = 4_096;

export class NativeInputIdleError extends Error {
  readonly code = "SYTUI_NATIVE_INPUT_IDLE_REENTRANT";

  constructor() {
    super(
      "native input cannot join its own completion; use invalidate for repaint and await whenIdle outside the input callback",
    );
    this.name = "NativeInputIdleError";
  }
}

export class NativeInputDisposalError extends Error {
  readonly code = "SYTUI_NATIVE_INPUT_DISPOSAL_REENTRANT";

  constructor() {
    super(
      "native input cannot join its own shutdown; use dispose() to request shutdown and await disposeAsync outside the input callback",
    );
    this.name = "NativeInputDisposalError";
  }
}

export class NativeInputRouteCancellation {
  #cancelled = false;

  get cancelled(): boolean {
    return this.#cancelled;
  }

  cancel(): void {
    this.#cancelled = true;
  }
}

export function nativeInputOffset(
  value: unknown,
  kind: string,
  artifactPath: string,
  invalid: (message: string, artifactPath: string) => Error,
): string | null {
  const required = kind === "key" || kind === "mouse" || kind === "focus";
  if (value === undefined || value === null) {
    if (required)
      throw invalid(
        "the artifact returned a native parser record without input offset",
        artifactPath,
      );
    return null;
  }
  if (
    !required ||
    typeof value !== "string" ||
    !/^(0|[1-9][0-9]*)$/u.test(value) ||
    value.length > MAX_NATIVE_INPUT_OFFSET.length ||
    (value.length === MAX_NATIVE_INPUT_OFFSET.length && value > MAX_NATIVE_INPUT_OFFSET)
  ) {
    throw invalid("the artifact returned an invalid native parser input offset", artifactPath);
  }
  return value;
}

export function attachNativeRecordHitTest(
  record: NativeInputRecord,
  receipt: NativeHitTestReceipt | null,
): void {
  hitTests.set(record, receipt);
}

export function nativeRecordHitTest(
  record: NativeInputRecord,
): NativeHitTestReceipt | null | undefined {
  return hitTests.get(record);
}

export function attachNativeRecordRouteCancellation(
  record: NativeInputRecord,
  cancellation: NativeInputRouteCancellation,
): void {
  routeCancellations.set(record, cancellation);
}

export function nativeRecordRouteCancellation(
  record: NativeInputRecord,
): NativeInputRouteCancellation | undefined {
  return routeCancellations.get(record);
}

export function attachNativeBatchRouteCancellation(
  batch: object,
  cancellation: NativeInputRouteCancellation,
): void {
  routeCancellations.set(batch, cancellation);
}

export function nativeBatchRouteCancellation(
  batch: object,
): NativeInputRouteCancellation | undefined {
  return routeCancellations.get(batch);
}

export function attachNativeEventRouteCancellation(
  event: object,
  cancellation: NativeInputRouteCancellation,
): void {
  routeCancellations.set(event, cancellation);
}

export function nativeEventRouteCancellation(
  event: object,
): NativeInputRouteCancellation | undefined {
  return routeCancellations.get(event);
}

const supersededPointers = new WeakSet<object>();

/** A copy of a pointer record that says when it arrived, with all that is known of the record. */
export function withArrival(record: NativeInputRecord, arrivedAtMs: number): NativeInputRecord {
  const timed = { ...record, arrivedAtMs, event: { ...record.event, arrivedAtMs } };
  const hitTest = hitTests.get(record);
  if (hitTest !== undefined) hitTests.set(timed, hitTest);
  const cancellation = routeCancellations.get(record);
  if (cancellation !== undefined) routeCancellations.set(timed, cancellation);
  return timed;
}

/** The route dropped this pointer record's (or semantic event's) Rust target witness: the host hit-tested it afresh. */
export function markNativeRecordSuperseded(record: object): void {
  supersededPointers.add(record);
}

export function nativeRecordSuperseded(record: object): boolean {
  return supersededPointers.has(record);
}
