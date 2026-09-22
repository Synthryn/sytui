export function normalizeBoundaryFailure(cause: unknown): TypeError | RangeError {
  if (cause instanceof TypeError || cause instanceof RangeError) return cause;
  return new TypeError("DataGrid query result contains unreadable data");
}
