import { SYTUI_CORE_REVISION, contractErrorContext, contractFailure } from "../spec/index.ts";

import { validateUtilityToken } from "./style-validation.ts";

/** Utilities already implemented by `style-utility-layout.ts`. */
const LAYOUT_OWNED = new Set([
  "row",
  "col",
  "flex-row",
  "flex-col",
  "grow",
  "shrink",
  "justify-start",
  "justify-center",
  "justify-end",
  "justify-between",
  "justify-around",
  "justify-evenly",
  "items-start",
  "items-center",
  "items-end",
  "items-stretch",
]);

/**
 * This family is intentionally an admission boundary, not a browser layout
 * engine. The current declared StyleIR has no flex/grid/alignment/placement
 * fields; recognized classes therefore produce the canonical property
 * diagnostic rather than mutating an invented side-state object.
 */
export function validateFlexGridUtility(utility: string, _theme?: unknown): boolean {
  validateUtilityToken(utility);
  if (isLayoutOwned(utility)) return false;
  if (!isFlexGridUtility(utility)) return false;
  unsupportedProperty(utility);
}

/** Reject recognized classes without changing the host's retained style. */
export function applyFlexGridUtility(target: unknown, utility: string): boolean {
  validateUtilityToken(utility);
  if (isLayoutOwned(utility)) return false;
  if (!isFlexGridUtility(utility)) return false;
  void target;
  unsupportedProperty(utility);
}

function isLayoutOwned(utility: string): boolean {
  if (LAYOUT_OWNED.has(utility)) return true;
  return /^(?:gap-\d+|grow-\d+|shrink-\d+|basis-(?:\d+|auto))$/u.test(utility);
}

function isFlexGridUtility(utility: string): boolean {
  if (
    utility === "flex" ||
    utility === "inline-flex" ||
    utility === "grid" ||
    utility === "inline-grid" ||
    utility === "flex-row-reverse" ||
    utility === "flex-col-reverse" ||
    utility === "flex-wrap" ||
    utility === "flex-nowrap" ||
    utility === "flex-no-wrap" ||
    utility === "flex-wrap-reverse" ||
    utility === "flex-1" ||
    utility === "flex-auto" ||
    utility === "flex-initial" ||
    utility === "flex-none" ||
    utility === "flex-grow" ||
    utility === "flex-grow-0" ||
    utility === "flex-shrink" ||
    utility === "flex-shrink-0" ||
    utility === "flex-flow" ||
    utility === "align-tracks" ||
    utility === "grid-flow" ||
    utility === "grid-gap"
  ) {
    return true;
  }

  return (
    /^(?:flex|basis|grow|shrink|order|justify|items|content|self|place|gap|grid|auto-cols|auto-rows|col|row)-/u.test(
      utility,
    ) || utility.startsWith("grid-")
  );
}

function unsupportedProperty(utility: string): never {
  const result = contractFailure({
    code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
    class: "unavailable-capability",
    operation: "boundary.parse",
    retryability: "after-correction",
    terminalOutcome: "rejected",
    expected: ["a flex/grid property retained by the current StyleIR"],
    received: [utility],
    remedy:
      "replace the utility with a retained StyleIR utility or handle the diagnostic explicitly",
    context: contractErrorContext({
      contractId: "sytui.core",
      contractRevision: SYTUI_CORE_REVISION,
    }),
  });
  if (result.ok) throw new Error("unsupported flex/grid property unexpectedly succeeded");
  throw Object.assign(new Error(result.error.remedy), result.error);
}
