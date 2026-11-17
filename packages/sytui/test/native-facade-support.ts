import { createElement, type ReactElement } from "react";

import type {
  InputInteractionArtifactPreparation,
  InputInteractionHost,
} from "../src/host/index.ts";

export function requireArtifactPreparation(
  result: ReturnType<InputInteractionHost["prepareArtifacts"]>,
): InputInteractionArtifactPreparation {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

export function requireError(value: unknown): Error {
  if (!(value instanceof Error)) throw new Error("expected an Error");
  return value;
}

export function requireAggregateError(value: unknown): AggregateError {
  if (!(value instanceof AggregateError)) throw new Error("expected aggregate disposal failure");
  return value;
}

/** A background with a modal overlay over it. */
export function overlayTree(background: string): ReactElement {
  return createElement(
    "view",
    null,
    createElement("text", null, background),
    createElement("overlay", { layer: "modal" }, createElement("text", null, "overlay")),
  );
}
