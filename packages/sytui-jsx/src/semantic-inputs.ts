import type { InputSelection } from "./input-selection.ts";

import { nonNegativeInteger, recordValue } from "./semantic-values.ts";
import { SemanticInputError } from "./semantic-errors.ts";
import type { UIElement, UIPropValue } from "./types.ts";

interface InputNodeDraft {
  readonly element: UIElement;
  readonly id: string;
  readonly node: { readonly props: { readonly kind: string } };
}

type InputProps = Readonly<{ readonly [key: string]: UIPropValue }>;

export function inputSelectionFor(props: InputProps, value: string): InputSelection | null {
  const cursor = inputOffset(props.cursor, "cursor", value.length);
  const selectionStart = inputOffset(props.selectionStart, "selectionStart", value.length);
  const selectionEnd = inputOffset(props.selectionEnd, "selectionEnd", value.length);
  const viewport = inputViewportFor(props.viewport);
  const nested = recordValue(props.selection);
  if (props.selection !== undefined && nested === null) {
    throw new SemanticInputError("input selection must be a bounded object");
  }
  const nestedStart = inputOffset(nested?.start, "selection.start", value.length);
  const nestedEnd = inputOffset(nested?.end, "selection.end", value.length);
  const start = selectionStart ?? nestedStart;
  const end = selectionEnd ?? nestedEnd;
  if (start !== undefined && end !== undefined && start > end) {
    throw new SemanticInputError("input selection start must not exceed selection end");
  }
  if (cursor === undefined && start === undefined && end === undefined && viewport === undefined)
    return null;
  if (cursor !== undefined && start !== undefined && cursor < start) {
    throw new SemanticInputError("input cursor must be inside its selection range");
  }
  if (cursor !== undefined && end !== undefined && cursor > end) {
    throw new SemanticInputError("input cursor must be inside its selection range");
  }
  return Object.freeze({
    ...(cursor === undefined ? {} : { cursor }),
    ...(start === undefined ? {} : { selectionStart: start }),
    ...(end === undefined ? {} : { selectionEnd: end }),
    ...(viewport === undefined ? {} : { viewport }),
  });
}

function inputViewportFor(raw: UIPropValue | undefined): InputSelection["viewport"] {
  if (raw === undefined) return undefined;
  const viewport = recordValue(raw);
  if (viewport === null) throw new SemanticInputError("input viewport must be a bounded object");
  const topLine = nonNegativeInteger(viewport.topLine);
  const leftColumn = nonNegativeInteger(viewport.leftColumn);
  if (topLine === null || leftColumn === null) {
    throw new SemanticInputError("input viewport offsets must be non-negative safe integers");
  }
  return Object.freeze({ leftColumn, topLine });
}

function inputOffset(
  value: UIPropValue | undefined,
  label: string,
  valueLength: number,
): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new SemanticInputError(`${label} must be a non-negative safe integer`);
  }
  if (value > valueLength) {
    throw new SemanticInputError(`${label} must not exceed the input value length`);
  }
  return value;
}

export function inputNodeIdsFor(drafts: readonly InputNodeDraft[]): ReadonlyMap<UIElement, string> {
  const ids = new Map<UIElement, string>();
  for (const draft of drafts) {
    if (draft.node.props.kind !== "input") continue;
    ids.set(draft.element, draft.id);
  }
  return ids;
}
