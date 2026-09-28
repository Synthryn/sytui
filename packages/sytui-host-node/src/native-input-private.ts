import type { NativeHitTestReceipt, NativeInputRecord } from "./native-public-types.ts";

const hitTests = new WeakMap<object, NativeHitTestReceipt | null>();
const MAX_NATIVE_INPUT_OFFSET = "18446744073709551615";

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
