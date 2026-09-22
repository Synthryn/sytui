import { ComponentRunnerBoundaryError } from "./contracts.ts";

export type ProcessRunnerOperation = "start" | "turn" | "stop";

type ComponentRunnerDiagnosticCode =
  | "AggregateError"
  | "EvalError"
  | "Error"
  | "RangeError"
  | "ReferenceError"
  | "SyntaxError"
  | "TypeError"
  | "URIError";

const COMPONENT_RUNNER_DIAGNOSTIC_CODES = new Set<string>([
  "AggregateError",
  "EvalError",
  "Error",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "TypeError",
  "URIError",
]);

class ComponentRunnerDiagnosticError extends Error {
  readonly code: ComponentRunnerDiagnosticCode;
  readonly operation: ProcessRunnerOperation;

  constructor(code: ComponentRunnerDiagnosticCode, operation: ProcessRunnerOperation) {
    super(`Component artifact runner failed during ${operation} (${code})`);
    this.name = "ComponentRunnerDiagnosticError";
    this.code = code;
    this.operation = operation;
  }
}

export function processRunnerFailure(
  value: Readonly<Record<string, unknown>>,
  operation: ProcessRunnerOperation,
  outputLimit: number,
): { readonly error: Error; readonly terminate: boolean } {
  const diagnostic =
    value.reason === "runner" && Object.hasOwn(value, "diagnostic")
      ? componentRunnerDiagnosticError(value.diagnostic, operation)
      : null;
  const validShape =
    hasExactKeys(value, ["id", "ok", "reason"]) ||
    (diagnostic !== null && hasExactKeys(value, ["diagnostic", "id", "ok", "reason"]));
  if (
    !validShape ||
    (value.reason !== "output-limit" && value.reason !== "protocol" && value.reason !== "runner")
  ) {
    return { error: new Error("Component artifact process protocol violation"), terminate: true };
  }
  if (diagnostic !== null) return { error: diagnostic, terminate: false };
  if (value.reason === "output-limit") {
    return {
      error: new ComponentRunnerBoundaryError("output-limit", operation, outputLimit),
      terminate: false,
    };
  }
  return {
    error: new Error("Component artifact runner failed"),
    terminate: value.reason === "protocol",
  };
}

function componentRunnerDiagnosticError(
  value: unknown,
  expectedOperation: ProcessRunnerOperation,
): ComponentRunnerDiagnosticError | null {
  if (!isObject(value) || !hasExactKeys(value, ["code", "operation"])) return null;
  const code = value.code;
  if (!isComponentRunnerDiagnosticCode(code) || value.operation !== expectedOperation) return null;
  return new ComponentRunnerDiagnosticError(code, expectedOperation);
}

function isComponentRunnerDiagnosticCode(value: unknown): value is ComponentRunnerDiagnosticCode {
  return typeof value === "string" && COMPONENT_RUNNER_DIAGNOSTIC_CODES.has(value);
}

function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(
  object: Readonly<Record<string, unknown>>,
  expected: readonly string[],
): boolean {
  return (
    Object.keys(object).length === expected.length &&
    expected.every((key) => Object.hasOwn(object, key))
  );
}
