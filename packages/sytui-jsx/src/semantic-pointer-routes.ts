import { SemanticInputError } from "./semantic-errors.ts";
import { arrayValue, recordValue, stringValue } from "./semantic-values.ts";
import type { UIPropValue } from "./types.ts";

/** Normalize authored pointer routes into the bounded scene route shape. */
export function pointerRoutesValue(value: UIPropValue | undefined): readonly {
  readonly gesture: "activate" | "context" | "drag" | "scroll";
  readonly button: "auxiliary" | "primary" | "secondary" | null;
}[] {
  const routes = arrayValue(value);
  // An omitted route list keeps the browser-familiar primary activation
  // affordance. An explicit empty list is a deliberate pointer-inert binding.
  if (value === undefined || routes === null) {
    return Object.freeze([{ gesture: "activate", button: "primary" }]);
  }
  if (routes.length === 0) return Object.freeze([]);
  return Object.freeze(
    routes.map((route) => {
      const source = recordValue(route);
      const gesture = stringValue(source?.gesture);
      if (
        gesture !== "activate" &&
        gesture !== "context" &&
        gesture !== "drag" &&
        gesture !== "scroll"
      ) {
        throw new SemanticInputError("pointer routes require a supported gesture");
      }
      const button = stringValue(source?.button);
      return Object.freeze({
        gesture,
        button:
          button === "auxiliary" || button === "secondary"
            ? button
            : button === "primary"
              ? button
              : null,
      });
    }),
  );
}
