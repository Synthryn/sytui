import type { NativeHitTestReceipt, NativeInputRecord } from "./native-public-types.ts";

const hitTests = new WeakMap<object, NativeHitTestReceipt | null>();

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
