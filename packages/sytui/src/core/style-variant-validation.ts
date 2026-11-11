import type { StyleVariantContext, StyleVariantRelationshipContext } from "./style-variants.ts";
import type { StyleVariantAttributes } from "./style.ts";
import { invalid, limit } from "./style-validation.ts";

const MAX_CONTEXT_ENTRIES = 256;
const MAX_CONTEXT_TEXT = 128;
const MAX_CONTEXT_MEASUREMENT = 32_768;

/** Validate public evaluator evidence before any predicate can activate. */
export function validateVariantContext(context: StyleVariantContext): void {
  if (context === null || typeof context !== "object" || Array.isArray(context)) {
    invalid("a style variant context object", "invalid");
  }
  validateContextCollection(context.conditions, "variant conditions", false);
  validateContextCollection(context.supports, "supported conditions", true);
  validateContextCollection(context.arbitrary, "arbitrary selectors", true);
  validateContextCollection(context.has, "has selectors", true);
  validateContextBooleanMap(context.state, "local state");
  validateRelationship(context.group, "group");
  validateRelationship(context.peer, "peer");
  validateContextAttributes(context.aria, "ARIA attributes");
  validateContextAttributes(context.data, "data attributes");
  validateContextBreakpoints(context.breakpoints, "breakpoints");
  validateContextBreakpoints(context.containerBreakpoints, "container breakpoints");
  validateContextDimension(context.viewportWidth, "viewport width");
  validateContextDimension(context.viewportHeight, "viewport height");
  validateContextDimension(context.containerWidth, "container width");
  validateContextDimension(context.containerHeight, "container height");
  if (context.containerName !== undefined) {
    validateContextText(context.containerName, "container name", false);
  }
}

function validateRelationship(
  value: StyleVariantRelationshipContext | undefined,
  label: string,
): void {
  if (value === undefined) return;
  validateContextBooleanMap(value.state, `${label} state`);
  validateContextCollection(value.selectors, `${label} selector witnesses`, true);
  validateContextAttributes(value.aria, `${label} ARIA attributes`);
  validateContextAttributes(value.data, `${label} data attributes`);
}

function validateContextCollection(
  values: ReadonlySet<string> | readonly string[] | undefined,
  label: string,
  allowWhitespace: boolean,
): void {
  if (values === undefined) return;
  if (!Array.isArray(values) && !(values instanceof Set)) {
    invalid(`a bounded ${label} collection`, "invalid");
  }
  const entries = values instanceof Set ? [...values] : values;
  if (!Array.isArray(entries) || entries.length > MAX_CONTEXT_ENTRIES) {
    limit(`${label} count`, Array.isArray(entries) ? entries.length : MAX_CONTEXT_ENTRIES + 1);
  }
  for (const value of entries) validateContextText(value, label, allowWhitespace);
}

function validateContextBooleanMap(
  values: Readonly<Record<string, boolean | undefined>> | undefined,
  label: string,
): void {
  if (values === undefined) return;
  validateContextPlainRecord(values, `${label} map`);
  const entries = Object.entries(values);
  if (entries.length > MAX_CONTEXT_ENTRIES) limit(`${label} count`, entries.length);
  for (const [key, value] of entries) {
    validateContextText(key, `${label} key`, false);
    if (value !== undefined && typeof value !== "boolean") invalid(`boolean ${label} values`, key);
  }
}

function validateContextAttributes(
  values: StyleVariantAttributes | undefined,
  label: string,
): void {
  if (values === undefined) return;
  validateContextPlainRecord(values, `${label} map`);
  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    invalid(`a ${label} map`, "invalid");
  }
  const entries = Object.entries(values);
  if (entries.length > MAX_CONTEXT_ENTRIES) limit(`${label} count`, entries.length);
  for (const [key, value] of entries) {
    validateContextText(key, `${label} key`, false);
    if (typeof value === "string") validateContextText(value, `${label} value`, true);
    else if (typeof value === "number") {
      if (!Number.isFinite(value) || Math.abs(value) > MAX_CONTEXT_MEASUREMENT) {
        invalid(`bounded ${label}`, key);
      }
    } else if (typeof value !== "boolean") invalid(`bounded ${label}`, key);
  }
}

function validateContextBreakpoints(
  values: Readonly<Record<string, number>> | undefined,
  label: string,
): void {
  if (values === undefined) return;
  validateContextPlainRecord(values, `${label} map`);
  const entries = Object.entries(values);
  if (entries.length > MAX_CONTEXT_ENTRIES) limit(`${label} count`, entries.length);
  for (const [key, value] of entries) {
    validateContextText(key, `${label} key`, false);
    validateContextDimension(value, `${label} ${key}`);
  }
}

function validateContextDimension(value: number | undefined, label: string): void {
  if (
    value !== undefined &&
    (!Number.isSafeInteger(value) || value < 0 || value > MAX_CONTEXT_MEASUREMENT)
  ) {
    invalid("a finite bounded style measurement", label);
  }
}

function validateContextPlainRecord(value: object, label: string): void {
  const prototype = Reflect.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) invalid(`a plain ${label}`, "invalid");
}

function validateContextText(value: unknown, label: string, allowWhitespace: boolean): void {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_CONTEXT_TEXT) {
    invalid(`a bounded ${label}`, String(value));
  }
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if ((code <= 0x20 && (!allowWhitespace || code !== 0x20)) || (code >= 0x7f && code <= 0x9f)) {
      invalid(`a ${label} without controls`, value);
    }
  }
}
