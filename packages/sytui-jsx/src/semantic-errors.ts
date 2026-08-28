import {
  contractErrorContext,
  contractFailure,
  SYTUI_CORE_CONTRACT_ID,
  SYTUI_CORE_REVISION,
  type ContractResult,
} from "@sytui/spec";

import { UIStyleInputError } from "./types.ts";

export function semanticFailure(expected: string, received: string): ContractResult<never> {
  return contractFailure({
    code: "SYTUI_SCHEMA_VALIDATION_FAILED",
    class: "invalid-input",
    operation: "schema.validate",
    expected: [expected],
    received: [received],
    remedy: "repair the JSX primitive tree and retry the complete semantic tree",
    context: contractErrorContext({
      contractId: SYTUI_CORE_CONTRACT_ID,
      contractRevision: SYTUI_CORE_REVISION,
    }),
  });
}

export function describeCause(cause: unknown): string {
  if (cause instanceof UIStyleInputError) return cause.message;
  if (cause instanceof SemanticInputError) return cause.message;
  return cause instanceof Error ? `<${cause.name}>` : `<${typeof cause}>`;
}

export class SemanticInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SemanticInputError";
  }
}
