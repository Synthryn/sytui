import type {
  CustomPaintCellFallback,
  CustomPaintColor,
  CustomPaintFallback,
  CustomPaintNode,
  CustomPaintPathCommand,
  CustomPaintPayload,
  CustomPaintPoint,
  CustomPaintRect,
  CustomPaintSemantics,
} from "@sytui/core";

import {
  encodeCustomPaintNode,
  type SliceCustomPaintCellFallback,
  type SliceCustomPaintColor,
  type SliceCustomPaintFallback,
  type SliceCustomPaintNodeValue,
  type SliceCustomPaintPathCommand,
  type SliceCustomPaintPayload,
  type SliceCustomPaintPoint,
  type SliceCustomPaintRect,
  type SliceCustomPaintSemantics,
} from "./custom-paint-slice.ts";
import type { UIElement, UIPropValue } from "./types.ts";
import type { SliceHandle, SliceMutation } from "./mutation-slice.ts";

export const MAX_CUSTOM_PAINT_REFERENCES = 4_096;
interface RetainedCustomPaintValue {
  readonly value: SliceCustomPaintNodeValue;
  released: boolean;
}

let referenceValues = new Map<string, RetainedCustomPaintValue>();
let referenceEntries = new WeakMap<object, RetainedCustomPaintValue>();
let nodeValues = new WeakMap<UIElement, RetainedCustomPaintValue>();

/** Return the complete, serializable identity carried by a custom PaintIR node. */
export function customPaintReference(node: CustomPaintNode): {
  readonly id: string;
  readonly revision: string;
} {
  const value = snapshotCustomPaintNode(node);
  return retainReferenceValue(value);
}

/** Create a serializable reference from an already snapshotted value. */
export function customPaintReferenceForValue(value: SliceCustomPaintNodeValue): {
  readonly id: string;
  readonly revision: string;
} {
  encodeCustomPaintNode(value);
  return retainReferenceValue(value, true);
}

function retainReferenceValue(
  value: SliceCustomPaintNodeValue,
  allowReplacement = false,
): { readonly id: string; readonly revision: string } {
  const reference = Object.freeze({ id: value.id, revision: revisionText(value.revision) });
  const key = referenceKey(reference);
  const previous = referenceValues.get(key);
  if (previous !== undefined) {
    if (!sameCustomPaintValue(previous.value, value) && !allowReplacement) {
      throw new TypeError("custom paint reference identity collides with another node");
    }
  } else if (referenceValues.size >= MAX_CUSTOM_PAINT_REFERENCES) {
    throw new RangeError(
      "custom paint reference registry is full; release stale references before registering more",
    );
  }
  const entry: RetainedCustomPaintValue = {
    value,
    released: false,
  };
  referenceValues.set(key, entry);
  referenceEntries.set(reference, entry);
  return reference;
}

/** Familiar constructor spelling for callers that prefer an explicit verb. */
export const createCustomPaintReference = customPaintReference;

/** Return the retained wire value associated with one JSX element. */
export function customPaintValueFor(element: UIElement): SliceCustomPaintNodeValue | null {
  if (element.kind !== "custom-paint") return null;
  const retained = nodeValues.get(element);
  if (retained !== undefined) return retained.released ? null : retained.value;
  const reference = customPaintReferenceFor(element);
  if (reference === null) return null;
  const entry = referenceEntries.get(reference) ?? referenceValues.get(referenceKey(reference));
  if (entry === undefined || entry.released) return null;
  nodeValues.set(element, entry);
  return entry.value;
}

/** Preserve accepted paint provenance when a semantic renderer clones a node. */
export function copyCustomPaintMetadata(source: UIElement, target: UIElement): void {
  if (source.kind !== "custom-paint" || target.kind !== "custom-paint") return;
  customPaintValueFor(source);
  const retained = nodeValues.get(source);
  if (retained !== undefined) nodeValues.set(target, retained);
}

/** Return a retained node for a structurally matching serializable reference. */
export function customPaintValueForReference(reference: object): SliceCustomPaintNodeValue | null {
  const key = referenceKey(reference);
  const entry = referenceValues.get(key);
  return entry === undefined || entry.released ? null : entry.value;
}

/** Read the serializable reference from one JSX element without exposing its node. */
export function customPaintReferenceFor(
  element: UIElement,
): { readonly id: string; readonly revision: string } | null {
  const source = element.props.reference;
  if (source === null) return null;
  if (!isRecord(source) || typeof source.id !== "string" || typeof source.revision !== "string") {
    throw new TypeError("custom paint reference is malformed");
  }
  referenceKey(source);
  const reference = Object.freeze({ id: source.id, revision: source.revision });
  const retained = nodeValues.get(element);
  if (retained !== undefined && !retained.released) referenceEntries.set(reference, retained);
  return reference;
}

/** Validate a custom-paint element and return its retained tag-19 value. */
export function customPaintValueForProjection(
  element: UIElement,
): SliceCustomPaintNodeValue | null {
  if (element.kind !== "custom-paint") return null;
  const reference = customPaintReferenceFor(element);
  const value = customPaintValueFor(element);
  if (reference === null) {
    return null;
  }
  if (value === null) throw new TypeError("custom paint scene reference is stale or not retained");
  if (value.id !== reference.id || revisionText(value.revision) !== reference.revision) {
    throw new TypeError("custom paint scene reference disagrees with its node");
  }
  return value;
}

/** Resolve the value emitted by HostIdentity, honoring an explicit cell-only route. */
export function customPaintValueForHost(element: UIElement): SliceCustomPaintNodeValue | null {
  const value = customPaintValueForProjection(element);
  return value === null || element.props.forceCell !== true ? value : null;
}

/** Supply generic scene semantics when a custom node has no JSX override. */
export function customPaintSemanticSource(element: UIElement): UIPropValue | undefined {
  const authored = element.props.semantics;
  if (element.kind !== "custom-paint" || authored !== undefined) return authored;
  const semantics = customPaintValueForProjection(element)?.semantics;
  if (semantics === undefined || semantics === null) return undefined;
  const role =
    semantics.role === "status" ? "status" : semantics.role === "text" ? "region" : "chart";
  return Object.freeze({
    role,
    name: semantics.label,
    description: semantics.description,
    value: semantics.value,
  });
}

/** Compare complete tag-19 values without relying on object identity. */
export function sameCustomPaintValue(
  first: SliceCustomPaintNodeValue | null,
  second: SliceCustomPaintNodeValue | null,
): boolean {
  if (first === second) return true;
  if (first === null || second === null) return false;
  return JSON.stringify(first) === JSON.stringify(second);
}

/** Append only the rich mutation selected by one retained custom-paint update. */
export function appendCustomPaintMutation(
  operations: SliceMutation[],
  handle: SliceHandle,
  previous: UIElement | null,
  next: UIElement,
): void {
  const previousValue = previous === null ? null : customPaintValueForHost(previous);
  const nextValue = customPaintValueForHost(next);
  if (!sameCustomPaintValue(previousValue, nextValue) && nextValue !== null) {
    operations.push({ kind: "set-custom-paint", handle, value: nextValue });
  }
  if (previousValue !== null && nextValue === null) {
    operations.push({ kind: "set-custom-paint", handle, value: null });
  }
}

/** Release one reference when its owning render lifecycle ends. */
export function releaseCustomPaintReference(reference: object): boolean {
  const key = referenceKey(reference);
  const exact = referenceEntries.get(reference);
  const entry = exact;
  if (entry === undefined || entry.released) return false;
  entry.released = true;
  if (referenceValues.get(key) === entry) referenceValues.delete(key);
  if (exact !== undefined) referenceEntries.delete(reference);
  return true;
}

/** Drop all references owned by one render lifecycle. */
export function clearCustomPaintReferences(): void {
  referenceValues = new Map();
  referenceEntries = new WeakMap();
  nodeValues = new WeakMap();
}

/** Validate and clone a core registry node into the tag-19 wire value. */
export function snapshotCustomPaintNode(node: CustomPaintNode): SliceCustomPaintNodeValue {
  if (
    node === null ||
    typeof node !== "object" ||
    node.kind !== "custom-paint" ||
    node.contractId !== "sytui.custom-paint" ||
    !node.registered
  ) {
    throw new TypeError("custom paint node is not a registered PaintIR node");
  }
  const revision = parseRevision(node.revision);
  const value: SliceCustomPaintNodeValue = freezeNodeValue({
    id: node.id,
    revision,
    payload: snapshotPayload(node.payload),
    bounds: snapshotRect(node.bounds),
    clip: node.clip === null ? null : snapshotRect(node.clip),
    damage: snapshotRect(node.damage),
    semantics: snapshotSemantics(node.semantics),
    fallback: snapshotFallback(node.fallback),
  });
  encodeCustomPaintNode(value);
  return value;
}

function snapshotPayload(payload: CustomPaintPayload): SliceCustomPaintPayload {
  if (payload.kind === "solid") {
    return Object.freeze({ kind: "solid", color: snapshotColor(payload.color) });
  }
  if (payload.kind === "text") {
    return Object.freeze({ kind: "text", text: payload.text });
  }
  if (payload.kind !== "path") throw new TypeError("custom paint payload kind is unsupported");
  return Object.freeze({
    kind: "path",
    commands: Object.freeze(payload.commands.map(snapshotPathCommand)),
    fill: snapshotColor(payload.fill),
  });
}

function snapshotPathCommand(command: CustomPaintPathCommand): SliceCustomPaintPathCommand {
  if (command.kind === "move-to" || command.kind === "line-to") {
    return Object.freeze({ kind: command.kind, point: snapshotPoint(command.point) });
  }
  if (command.kind === "quad-to") {
    return Object.freeze({
      kind: command.kind,
      control: snapshotPoint(command.control),
      to: snapshotPoint(command.to),
    });
  }
  if (command.kind === "cubic-to") {
    return Object.freeze({
      kind: command.kind,
      controlA: snapshotPoint(command.controlA),
      controlB: snapshotPoint(command.controlB),
      to: snapshotPoint(command.to),
    });
  }
  if (command.kind === "close") return Object.freeze({ kind: command.kind });
  throw new TypeError("custom paint path command kind is unsupported");
}

function snapshotFallback(fallback: CustomPaintFallback): SliceCustomPaintFallback {
  if (fallback.kind === "unsupported") {
    return Object.freeze({ kind: "unsupported", capability: fallback.capability });
  }
  if (fallback.kind !== "cell") throw new TypeError("custom paint fallback kind is unsupported");
  return Object.freeze({ kind: "cell", cell: snapshotCellFallback(fallback.cell) });
}

function snapshotCellFallback(fallback: CustomPaintCellFallback): SliceCustomPaintCellFallback {
  if (fallback.kind === "solid") {
    return Object.freeze({ kind: "solid", color: snapshotColor(fallback.color) });
  }
  if (fallback.kind !== "text")
    throw new TypeError("custom paint cell fallback kind is unsupported");
  return Object.freeze({
    kind: "text",
    text: fallback.text,
    foreground: snapshotColor(fallback.foreground),
    background: snapshotColor(fallback.background),
  });
}

function snapshotSemantics(semantics: CustomPaintSemantics): SliceCustomPaintSemantics {
  return Object.freeze({
    role: semantics.role,
    label: semantics.label,
    value: semantics.value ?? null,
    description: semantics.description ?? null,
  });
}

function snapshotColor(color: CustomPaintColor): SliceCustomPaintColor {
  return Object.freeze({
    red: color.red,
    green: color.green,
    blue: color.blue,
    alpha: color.alpha ?? 255,
  });
}

function snapshotPoint(point: CustomPaintPoint): SliceCustomPaintPoint {
  return Object.freeze({ x: point.x, y: point.y });
}

function snapshotRect(rect: CustomPaintRect): SliceCustomPaintRect {
  return Object.freeze({ x: rect.x, y: rect.y, width: rect.width, height: rect.height });
}

function parseRevision(value: string): { readonly major: number; readonly minor: number } {
  if (typeof value !== "string") throw new TypeError("custom paint revision is malformed");
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)$/u.exec(value);
  if (match === null) throw new TypeError("custom paint revision is malformed");
  const major = Number(match[1]);
  const minor = Number(match[2]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor)) {
    throw new TypeError("custom paint revision is outside its bounds");
  }
  return Object.freeze({ major, minor });
}

function revisionText(revision: { readonly major: number; readonly minor: number }): string {
  return `${String(revision.major)}.${String(revision.minor)}`;
}

function referenceKey(reference: object): string {
  if (
    !isRecord(reference) ||
    typeof reference.id !== "string" ||
    typeof reference.revision !== "string"
  ) {
    throw new TypeError("custom paint reference is malformed");
  }
  if (!/^[A-Za-z0-9._:/-]+$/u.test(reference.id)) {
    throw new TypeError("custom paint reference identity is malformed");
  }
  const revision = parseRevision(reference.revision);
  if (revision.major !== 0 || revision.minor > 1) {
    throw new TypeError("custom paint reference revision is unsupported");
  }
  return `${reference.id}\u0000${reference.revision}`;
}

function freezeNodeValue(value: SliceCustomPaintNodeValue): SliceCustomPaintNodeValue {
  return Object.freeze({
    id: value.id,
    revision: Object.freeze({ ...value.revision }),
    payload: value.payload,
    bounds: value.bounds,
    clip: value.clip,
    damage: value.damage,
    semantics: value.semantics,
    fallback: value.fallback,
  });
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
