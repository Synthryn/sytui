import { semanticRoleSemantics, SEMANTIC_ROLE_VALUES, type SemanticInput } from "@sytui/spec";

import { SemanticInputError } from "./semantic-errors.ts";
import { identifierValue } from "./semantic-identifiers.ts";
import {
  arrayValue,
  booleanValue,
  liveValue,
  recordValue,
  stringValue,
  triState,
} from "./semantic-values.ts";
import type { UIElement, UIPropValue } from "./types.ts";

export function semanticInput(element: UIElement): SemanticInput | null {
  const source = recordValue(element.props.semantics);
  if (source === null) return null;
  const role = semanticRole(stringValue(source.role));
  if (role === null) throw new SemanticInputError("semantics require a supported role");
  const state = recordValue(source.state);
  const policy = semanticRoleSemantics(role);
  return Object.freeze({
    role,
    name: stringValue(source.name) ?? labelForElement(element),
    description: stringValue(source.description),
    value: stringValue(source.value),
    state: semanticState(state, policy),
    relationships: Object.freeze(
      (arrayValue(source.relationships) ?? []).map((value) =>
        identifierValue(value, "relationship"),
      ),
    ),
    live: liveValue(source.live, policy.defaultLive),
    sensitive: booleanValue(source.sensitive) ?? false,
  });
}

function semanticState(
  source: Readonly<Record<string, UIPropValue>> | null,
  policy: ReturnType<typeof semanticRoleSemantics>,
): SemanticInput["state"] {
  return Object.freeze({
    checked: semanticStateValue(source, "checked", policy.state.checked === "required"),
    disabled: booleanValue(source?.disabled) ?? false,
    expanded: semanticStateValue(source, "expanded", policy.state.expanded === "required"),
    selected: booleanValue(source?.selected) ?? false,
  });
}

function semanticStateValue(
  source: Readonly<Record<string, UIPropValue>> | null,
  key: "checked" | "expanded",
  required: boolean,
): boolean | null {
  const value = triState(source?.[key]);
  if (source !== null && Object.hasOwn(source, key)) return value;
  return required ? false : null;
}

/** Raw semantic state consumed by canonical style lowering and eligibility invalidation. */
export function semanticStyleState(value: UIPropValue | undefined): UIPropValue | undefined {
  return recordValue(value)?.state;
}

export function semanticStateBoolean(
  element: UIElement,
  key: "checked" | "disabled" | "selected",
): boolean | undefined {
  const state = recordValue(semanticStyleState(element.props.semantics));
  return booleanValue(state?.[key]) ?? undefined;
}

export function labelForElement(element: UIElement): string {
  return stringValue(element.props.label) ?? stringValue(element.props.text) ?? element.kind;
}

const semanticRole = (value: string | null): SemanticInput["role"] | null =>
  value === null ? null : (SEMANTIC_ROLE_VALUES.find((candidate) => candidate === value) ?? null);
