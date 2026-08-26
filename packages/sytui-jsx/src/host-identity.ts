import {
  encodeSliceMutationBatch,
  SLICE_PROTOCOL_REVISION,
  type SliceHandle,
  type SlicePropertyValue,
  type SliceMutation,
  type SliceMutationBatch,
} from "./mutation-slice.ts";
import { componentIdentityFor, type UIComponentIdentity } from "./elements.ts";
import { StyleRetention, type StyleRetentionOptions } from "./style-retention.ts";
import type { UIElement, UIElementKind, UIPropValue } from "./types.ts";

interface HostRecord {
  readonly handle: SliceHandle;
  readonly kind: UIElementKind;
  readonly component: UIComponentIdentity | null;
  readonly identity: string;
  readonly parentIdentity: string | null;
  readonly childIdentities: readonly string[];
  readonly text: string | null;
  readonly callbackToken: bigint | null;
  readonly properties: ReadonlyMap<string, SlicePropertyValue>;
  readonly styles: ReadonlyMap<string, SlicePropertyValue>;
}

interface AllocationState {
  nextNode: bigint;
  nextGeneration: bigint;
  nextTransaction: bigint;
}

export interface HostIdentityResult {
  readonly batch: SliceMutationBatch;
  readonly encoded: Uint8Array;
  readonly handles: ReadonlyMap<string, SliceHandle>;
}

export interface HostIdentityOptions extends StyleRetentionOptions {
  readonly session?: bigint;
}

export type HostIdentityErrorCode =
  | "duplicate-key"
  | "host-identity-disposed"
  | "host-identity-invalid";

export class HostIdentityError extends Error {
  readonly code: HostIdentityErrorCode;

  constructor(code: HostIdentityErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.name = "HostIdentityError";
    this.code = code;
  }
}

const ROOT_IDENTITY = "root";
const MAX_U64 = (1n << 64n) - 1n;
const MIN_I64 = -(1n << 63n);
const MAX_I64 = (1n << 63n) - 1n;
const RESERVED_PROP_NAMES = new Set([
  "bindings",
  "children",
  "className",
  "id",
  "responsive",
  "semantics",
  "selection",
  "style",
  "viewport",
]);

/**
 * Maps TypeScript element identity to opaque host handles and emits one
 * transactional mutation batch per render. Component functions and keys are
 * retained only in this table; neither is part of the host protocol.
 */
export class HostIdentityReconciler {
  readonly #session: bigint;
  #nextNode = 1n;
  #nextGeneration = 1n;
  #nextTransaction = 1n;
  #records = new Map<string, HostRecord>();
  readonly #styleRetention: StyleRetention;
  #disposed = false;
  #disposalResult: HostIdentityResult | null = null;

  constructor(options: HostIdentityOptions = {}) {
    this.#session = options.session ?? 1n;
    if (this.#session <= 0n || this.#session > MAX_U64) {
      throw new HostIdentityError(
        "host-identity-invalid",
        "host identity session must be an unsigned non-zero 64-bit value",
      );
    }
    this.#styleRetention = new StyleRetention(options);
  }

  get disposed(): boolean {
    return this.#disposed;
  }

  /** Number of bounded resolved styles retained for subsequent commits. */
  get styleCacheSize(): number {
    return this.#styleRetention.size;
  }

  /** Drop resolved style state without changing the retained host tree. */
  clearStyleCache(): void {
    this.#styleRetention.clear();
  }

  reconcile(
    root: UIElement,
    callbackTokens: ReadonlyMap<string, bigint> = new Map(),
  ): HostIdentityResult {
    if (this.#disposed) {
      throw new HostIdentityError(
        "host-identity-disposed",
        "cannot reconcile a disposed host identity table",
      );
    }
    if (typeof callbackTokens.get !== "function") {
      throw new HostIdentityError("host-identity-invalid", "callback tokens must be map-like");
    }

    const allocation: AllocationState = {
      nextNode: this.#nextNode,
      nextGeneration: this.#nextGeneration,
      nextTransaction: this.#nextTransaction,
    };
    const nextRecords = new Map<string, HostRecord>();
    this.#validateElement(root);
    this.#visit(root, ROOT_IDENTITY, null, true, nextRecords, callbackTokens, allocation);

    const operations: SliceMutation[] = [];
    this.#emitRemovals(nextRecords, operations);
    this.#emitCreatesAndUpdates(nextRecords, operations);
    this.#emitOrder(nextRecords, operations);
    operations.push({ kind: "commit", transaction: allocation.nextTransaction });
    const result = this.#finish(nextRecords, operations, allocation);
    this.#records = nextRecords;
    this.#nextNode = allocation.nextNode;
    this.#nextGeneration = allocation.nextGeneration;
    this.#nextTransaction = allocation.nextTransaction;
    return result;
  }

  /**
   * Deletes the current native tree exactly once. A repeated call returns the
   * same batch so callers can safely retry submission without reallocating IDs.
   */
  dispose(): HostIdentityResult {
    if (this.#disposalResult !== null) return this.#disposalResult;
    const allocation: AllocationState = {
      nextNode: this.#nextNode,
      nextGeneration: this.#nextGeneration,
      nextTransaction: this.#nextTransaction,
    };
    const operations: SliceMutation[] = [];
    const root = this.#records.get(ROOT_IDENTITY);
    if (root !== undefined) operations.push({ kind: "delete", handle: root.handle });
    operations.push({ kind: "commit", transaction: allocation.nextTransaction });
    const result = this.#finish(new Map(), operations, allocation);
    this.#disposed = true;
    this.#disposalResult = result;
    this.#records = new Map();
    this.#nextTransaction = allocation.nextTransaction;
    return result;
  }

  snapshot(): ReadonlyMap<string, SliceHandle> {
    return new Map([...this.#records].map(([identity, record]) => [identity, record.handle]));
  }

  handleFor(identity: string): SliceHandle | null {
    return this.#records.get(identity)?.handle ?? null;
  }

  #visit(
    element: UIElement,
    identity: string,
    parentIdentity: string | null,
    parentSurvives: boolean,
    nextRecords: Map<string, HostRecord>,
    callbackTokens: ReadonlyMap<string, bigint>,
    allocation: AllocationState,
  ): HostRecord {
    this.#validateElement(element);
    const previous = this.#records.get(identity);
    const component = componentIdentityFor(element);
    const properties = hostPropertiesFor(element);
    let styles: ReadonlyMap<string, SlicePropertyValue>;
    try {
      styles = this.#styleRetention.resolveForHost(element);
    } catch (cause: unknown) {
      throw new HostIdentityError(
        "host-identity-invalid",
        cause instanceof Error ? cause.message : "style authoring could not be resolved",
      );
    }
    const survives =
      parentSurvives && previous !== undefined && sameHostKind(previous, element.kind, component);
    const record = survives
      ? {
          ...previous,
          component,
          parentIdentity,
          childIdentities: Object.freeze([]),
          text: textValue(element),
          callbackToken: callbackTokens.get(identity) ?? null,
          properties,
          styles,
        }
      : this.#newRecord(
          identity,
          element.kind,
          component,
          parentIdentity,
          previous?.handle.generation ?? null,
          callbackTokens.get(identity) ?? null,
          textValue(element),
          properties,
          styles,
          allocation,
        );
    nextRecords.set(identity, record);

    const keys = new Set<string>();
    const childIdentities: string[] = [];
    for (const [index, child] of element.children.entries()) {
      this.#validateElement(child);
      if (child.key !== null) {
        if (keys.has(child.key)) {
          throw new HostIdentityError(
            "duplicate-key",
            `sibling key ${JSON.stringify(child.key)} occurs more than once under ${identity}`,
          );
        }
        keys.add(child.key);
      }
      const childIdentity = childIdentityFor(identity, child, index);
      if (nextRecords.has(childIdentity)) {
        throw new HostIdentityError(
          "host-identity-invalid",
          `sibling identity ${JSON.stringify(childIdentity)} is ambiguous`,
        );
      }
      childIdentities.push(childIdentity);
      this.#visit(
        child,
        childIdentity,
        identity,
        survives,
        nextRecords,
        callbackTokens,
        allocation,
      );
    }
    const finalized = Object.freeze({
      ...record,
      childIdentities: Object.freeze(childIdentities),
    });
    nextRecords.set(identity, finalized);
    return finalized;
  }

  #newRecord(
    identity: string,
    kind: UIElementKind,
    component: UIComponentIdentity | null,
    parentIdentity: string | null,
    previousGeneration: bigint | null,
    callbackToken: bigint | null,
    text: string | null,
    properties: ReadonlyMap<string, SlicePropertyValue>,
    styles: ReadonlyMap<string, SlicePropertyValue>,
    allocation: AllocationState,
  ): HostRecord {
    const minimumGeneration = previousGeneration === null ? 1n : previousGeneration + 1n;
    const generation = maxBigInt(allocation.nextGeneration, minimumGeneration);
    const node = allocation.nextNode;
    if (node > MAX_U64 || generation > MAX_U64) {
      throw new HostIdentityError(
        "host-identity-invalid",
        "host handle allocation exceeded 64 bits",
      );
    }
    allocation.nextNode = node + 1n;
    allocation.nextGeneration = generation + 1n;
    const handle: SliceHandle = Object.freeze({
      session: this.#session,
      node,
      generation,
    });
    return {
      handle,
      kind,
      component,
      identity,
      parentIdentity,
      childIdentities: Object.freeze([]),
      text,
      callbackToken,
      properties,
      styles,
    };
  }

  #emitRemovals(nextRecords: ReadonlyMap<string, HostRecord>, operations: SliceMutation[]): void {
    const removed = new Set(
      [...this.#records.keys()].filter((identity) => !nextRecords.has(identity)),
    );
    for (const [identity, previous] of this.#records) {
      if (!removed.has(identity) || this.#hasRemovedAncestor(previous, removed, nextRecords))
        continue;
      operations.push({ kind: "delete", handle: previous.handle });
    }
    for (const [identity, previous] of this.#records) {
      const next = nextRecords.get(identity);
      if (
        next !== undefined &&
        next.handle !== previous.handle &&
        !this.#hasReplacedAncestor(previous, nextRecords)
      ) {
        operations.push({ kind: "delete", handle: previous.handle });
      }
    }
  }

  #hasRemovedAncestor(
    previous: HostRecord,
    removed: ReadonlySet<string>,
    nextRecords: ReadonlyMap<string, HostRecord>,
  ): boolean {
    let parentIdentity = previous.parentIdentity;
    while (parentIdentity !== null) {
      const parent = this.#records.get(parentIdentity);
      if (parent === undefined) return true;
      if (removed.has(parentIdentity)) return true;
      const nextParent = nextRecords.get(parentIdentity);
      if (nextParent === undefined || nextParent.handle !== parent.handle) return true;
      parentIdentity = parent.parentIdentity;
    }
    return false;
  }

  #hasReplacedAncestor(
    previous: HostRecord,
    nextRecords: ReadonlyMap<string, HostRecord>,
  ): boolean {
    let parentIdentity = previous.parentIdentity;
    while (parentIdentity !== null) {
      const parent = this.#records.get(parentIdentity);
      const nextParent = nextRecords.get(parentIdentity);
      if (parent === undefined || nextParent === undefined) return true;
      if (parent.handle !== nextParent.handle) return true;
      parentIdentity = parent.parentIdentity;
    }
    return false;
  }

  #emitCreatesAndUpdates(
    nextRecords: ReadonlyMap<string, HostRecord>,
    operations: SliceMutation[],
  ): void {
    for (const [identity, next] of nextRecords) {
      const previous = this.#records.get(identity);
      if (previous === undefined || previous.handle !== next.handle) {
        if (identity === ROOT_IDENTITY) {
          operations.push({ kind: "create-root", handle: next.handle });
        } else if (next.kind === "text") {
          operations.push({
            kind: "create-text",
            handle: next.handle,
            parent: this.#parentHandle(next, nextRecords),
            text: next.text ?? "",
          });
        } else {
          operations.push({
            kind: "create-view",
            handle: next.handle,
            parent: this.#parentHandle(next, nextRecords),
          });
        }
        if (next.callbackToken !== null) {
          operations.push({
            kind: "callback-token",
            handle: next.handle,
            token: next.callbackToken,
          });
        }
        emitPropertyMap(next.handle, next.properties, new Map(), "property", operations);
        emitPropertyMap(next.handle, next.styles, new Map(), "style", operations);
        continue;
      }
      if (next.kind === "text" && previous.text !== next.text) {
        operations.push({ kind: "set-text", handle: next.handle, text: next.text ?? "" });
      }
      if (next.callbackToken !== null && next.callbackToken !== previous.callbackToken) {
        operations.push({ kind: "callback-token", handle: next.handle, token: next.callbackToken });
      }
      emitPropertyMap(next.handle, next.properties, previous.properties, "property", operations);
      emitPropertyMap(next.handle, next.styles, previous.styles, "style", operations);
    }
  }

  #emitOrder(nextRecords: ReadonlyMap<string, HostRecord>, operations: SliceMutation[]): void {
    for (const [identity, nextParent] of nextRecords) {
      if (nextParent.childIdentities.length === 0) continue;
      const previousParent = this.#records.get(identity);
      const current = this.#currentChildren(previousParent, nextParent, nextRecords);
      for (let index = 0; index < nextParent.childIdentities.length; index += 1) {
        const childIdentity = nextParent.childIdentities[index];
        const child = nextRecords.get(childIdentity);
        if (child === undefined) continue;
        if (current[index] === child.handle) continue;
        const before = current[index];
        if (before === undefined) {
          operations.push({ kind: "append", parent: nextParent.handle, child: child.handle });
          current.push(child.handle);
          continue;
        }
        operations.push({
          kind: "insert-before",
          parent: nextParent.handle,
          child: child.handle,
          before,
        });
        const oldIndex = current.indexOf(child.handle, index + 1);
        if (oldIndex >= 0) current.splice(oldIndex, 1);
        current.splice(index, 0, child.handle);
      }
    }
  }

  #currentChildren(
    previousParent: HostRecord | undefined,
    nextParent: HostRecord,
    nextRecords: ReadonlyMap<string, HostRecord>,
  ): SliceHandle[] {
    if (previousParent === undefined || previousParent.handle !== nextParent.handle) return [];
    const current: SliceHandle[] = [];
    for (const childIdentity of previousParent.childIdentities) {
      const previousChild = this.#records.get(childIdentity);
      const nextChild = nextRecords.get(childIdentity);
      if (
        previousChild !== undefined &&
        nextChild !== undefined &&
        previousChild.handle === nextChild.handle
      ) {
        current.push(previousChild.handle);
      }
    }
    for (const childIdentity of nextParent.childIdentities) {
      const child = nextRecords.get(childIdentity);
      if (child !== undefined && !current.includes(child.handle)) current.push(child.handle);
    }
    return current;
  }

  #parentHandle(record: HostRecord, nextRecords: ReadonlyMap<string, HostRecord>): SliceHandle {
    if (record.parentIdentity === null) {
      throw new HostIdentityError("host-identity-invalid", "a non-root host record has no parent");
    }
    const parent = nextRecords.get(record.parentIdentity);
    if (parent === undefined) {
      throw new HostIdentityError("host-identity-invalid", "a host record parent is missing");
    }
    return parent.handle;
  }

  #validateElement(element: UIElement): void {
    if (element === null || typeof element !== "object") {
      throw new HostIdentityError(
        "host-identity-invalid",
        "reconciliation requires a UIElement root",
      );
    }
  }

  #finish(
    records: ReadonlyMap<string, HostRecord>,
    operations: readonly SliceMutation[],
    allocation: AllocationState,
  ): HostIdentityResult {
    const frozenOperations = Object.freeze([...operations]);
    const batch: SliceMutationBatch = Object.freeze({
      revision: SLICE_PROTOCOL_REVISION,
      operations: frozenOperations,
    });
    const encoded = encodeSliceMutationBatch(batch);
    allocation.nextTransaction += 1n;
    return Object.freeze({
      batch,
      encoded,
      handles: new Map([...records].map(([identity, record]) => [identity, record.handle])),
    });
  }
}

function sameHostKind(
  previous: HostRecord,
  kind: UIElementKind,
  component: UIComponentIdentity | null,
): boolean {
  return previous.kind === kind && previous.component === component;
}

function emitPropertyMap(
  handle: SliceHandle,
  next: ReadonlyMap<string, SlicePropertyValue>,
  previous: ReadonlyMap<string, SlicePropertyValue>,
  kind: "property" | "style",
  operations: SliceMutation[],
): void {
  for (const name of [...previous.keys()].toSorted()) {
    if (next.has(name)) continue;
    operations.push(
      kind === "property"
        ? { kind: "remove-property", handle, name }
        : { kind: "remove-style", handle, name },
    );
  }
  for (const name of [...next.keys()].toSorted()) {
    const value = next.get(name);
    if (value === undefined) continue;
    const oldValue = previous.get(name);
    if (oldValue !== undefined && samePropertyValue(oldValue, value)) continue;
    operations.push(
      kind === "property"
        ? { kind: "set-property", handle, name, value }
        : { kind: "set-style", handle, name, value },
    );
  }
}

function samePropertyValue(first: SlicePropertyValue, second: SlicePropertyValue): boolean {
  if (first.kind !== second.kind) return false;
  switch (first.kind) {
    case "bool":
      return first.value === second.value;
    case "integer":
      return first.value === second.value;
    case "text":
      return first.value === second.value;
    case "bytes":
      if (second.kind !== "bytes" || first.value.byteLength !== second.value.byteLength)
        return false;
      return first.value.every((byte, index) => byte === second.value[index]);
  }
}

function hostPropertiesFor(element: UIElement): ReadonlyMap<string, SlicePropertyValue> {
  const properties = new Map<string, SlicePropertyValue>();
  for (const [name, value] of Object.entries(element.props)) {
    if (RESERVED_PROP_NAMES.has(name) || (element.kind === "text" && name === "text")) continue;
    if (name.length === 0) {
      throw new HostIdentityError("host-identity-invalid", "host property names must not be empty");
    }
    const property = scalarPropertyValue(value, `property ${name}`);
    if (property !== null) properties.set(name, property);
  }
  return properties;
}

function scalarPropertyValue(value: UIPropValue, label: string): SlicePropertyValue | null {
  if (value === null) return null;
  if (typeof value === "boolean") return { kind: "bool", value };
  if (typeof value === "string") return { kind: "text", value };
  if (typeof value === "bigint") return integerPropertyValue(value, label);
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) {
      throw new HostIdentityError("host-identity-invalid", `${label} must be a safe integer`);
    }
    return integerPropertyValue(BigInt(value), label);
  }
  throw new HostIdentityError(
    "host-identity-invalid",
    `${label} must be null, boolean, integer, or text`,
  );
}

function integerPropertyValue(value: bigint, label: string): SlicePropertyValue {
  if (value < MIN_I64 || value > MAX_I64) {
    throw new HostIdentityError(
      "host-identity-invalid",
      `${label} is outside the signed 64-bit range`,
    );
  }
  return { kind: "integer", value };
}

function childIdentityFor(parentIdentity: string, child: UIElement, index: number): string {
  return `${parentIdentity}/${child.key === null ? `index:${index}` : `key:${encodeKey(child.key)}`}`;
}

function encodeKey(key: string): string {
  return encodeURIComponent(key);
}

function textValue(element: UIElement): string | null {
  if (element.kind !== "text") return null;
  const value = element.props.text;
  return typeof value === "string" ? value : "";
}

function maxBigInt(first: bigint, second: bigint): bigint {
  return first > second ? first : second;
}
