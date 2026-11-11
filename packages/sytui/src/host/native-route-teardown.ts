const DEFAULT_NATIVE_ROUTE_JOIN_TIMEOUT_MS = 50;
const MAX_NATIVE_ROUTE_JOIN_TIMEOUT_MS = 60_000;

export function validateTeardownTimeout(value: number | undefined): number {
  const timeout = value ?? DEFAULT_NATIVE_ROUTE_JOIN_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > MAX_NATIVE_ROUTE_JOIN_TIMEOUT_MS) {
    throw new RangeError(
      `teardownTimeoutMs must be between 1 and ${MAX_NATIVE_ROUTE_JOIN_TIMEOUT_MS}`,
    );
  }
  return timeout;
}

export function teardownTimeoutError(timeoutMs: number): Error {
  return new Error(
    `native interaction dispatch teardown exceeded ${timeoutMs}ms; callback completion is uncertain`,
  );
}

export function joinOperations(
  operations: readonly Promise<unknown>[],
  message: string,
): Promise<void> {
  return Promise.allSettled(operations).then((settlements) => {
    const failures: unknown[] = [];
    for (const settlement of settlements) {
      if (settlement.status === "rejected") failures.push(settlement.reason);
    }
    if (failures.length === 0) return;
    if (failures.length === 1) throw failures[0];
    throw new AggregateError(failures, message);
  });
}
