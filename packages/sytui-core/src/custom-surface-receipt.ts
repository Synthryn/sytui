/** A native render receipt carries no output and is consumed exactly once. */
export interface CustomSurfaceNativeReceipt {
  readonly kind: "native-custom-surface-receipt";
}

type ReceiptReader = () => unknown;

const RECEIPT_READERS = new WeakMap<object, ReceiptReader>();

export function createCustomSurfaceNativeReceipt(
  reader: ReceiptReader,
): CustomSurfaceNativeReceipt {
  const receipt = Object.freeze({ kind: "native-custom-surface-receipt" as const });
  RECEIPT_READERS.set(receipt, reader);
  return receipt;
}

export function consumeCustomSurfaceNativeReceipt(receipt: unknown): unknown {
  if (
    receipt === null ||
    typeof receipt !== "object" ||
    Array.isArray(receipt) ||
    !isReceiptObject(receipt) ||
    receipt.kind !== "native-custom-surface-receipt"
  ) {
    throw new Error("the custom surface receipt has an invalid shape");
  }
  const reader = RECEIPT_READERS.get(receipt);
  if (reader === undefined) {
    throw new Error("the custom surface receipt was not issued by the native host bridge");
  }
  RECEIPT_READERS.delete(receipt);
  return reader();
}

function isReceiptObject(value: object): value is { readonly kind?: unknown } {
  const descriptor = Object.getOwnPropertyDescriptor(value, "kind");
  return descriptor !== undefined && "value" in descriptor;
}
