export type SliceMutationErrorCode =
  | "batch-limit"
  | "commit-invalid"
  | "invalid-identifier"
  | "invalid-magic"
  | "invalid-operation"
  | "invalid-value"
  | "invalid-revision"
  | "invalid-text"
  | "truncated"
  | "trailing-bytes";

export class SliceMutationError extends Error {
  readonly code: SliceMutationErrorCode;

  constructor(code: SliceMutationErrorCode, message: string, options?: ErrorOptions) {
    super(`${code}: ${message}`, options);
    this.name = "SliceMutationError";
    this.code = code;
  }
}
