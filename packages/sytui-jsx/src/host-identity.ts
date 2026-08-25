import {
  encodeSliceMutationBatch,
  SLICE_PROTOCOL_REVISION,
  type SliceHandle,
  type SliceMutation,
  type SliceMutationBatch,
} from "./mutation-slice.ts";
import type { UIElement, UIElementKind } from "./types.ts";

interface HostRecord {
  readonly handle: SliceHandle;
  readonly kind: UIElementKind;
  readonly identity: string;
  text: string | null;
  callbackToken: bigint | null;
}

export interface HostIdentityResult {
  readonly batch: SliceMutationBatch;
  readonly encoded: Uint8Array;
  readonly handles: ReadonlyMap<string, SliceHandle>;
}

export interface HostIdentityOptions {
  readonly session?: bigint;
}

const ROOT_IDENTITY = "root";

/**
 * Assigns opaque host identities while keeping component keys in TypeScript.
 * Keys participate only in the local identity path and never enter mutations.
 */
export class HostIdentityReconciler {
  readonly #session: bigint;
  #nextNode = 1n;
  #nextGeneration = 1n;
  #nextTransaction = 1n;
  #records = new Map<string, HostRecord>();

  constructor(options: HostIdentityOptions = {}) {
    this.#session = options.session ?? 1n;
    if (this.#session <= 0n) throw new Error("host identity session must be non-zero");
  }

  reconcile(
    root: UIElement,
    callbackTokens: ReadonlyMap<string, bigint> = new Map(),
  ): HostIdentityResult {
    const nextRecords = new Map<string, HostRecord>();
    const operations: SliceMutation[] = [];
    this.#visit(root, ROOT_IDENTITY, null, 0, nextRecords, operations, callbackTokens, true);
    operations.push({ kind: "commit", transaction: this.#nextTransaction });
    this.#nextTransaction += 1n;
    this.#records = nextRecords;
    const batch: SliceMutationBatch = Object.freeze({
      revision: SLICE_PROTOCOL_REVISION,
      operations: Object.freeze(operations),
    });
    return Object.freeze({
      batch,
      encoded: encodeSliceMutationBatch(batch),
      handles: new Map([...nextRecords].map(([identity, record]) => [identity, record.handle])),
    });
  }

  snapshot(): ReadonlyMap<string, SliceHandle> {
    return new Map([...this.#records].map(([identity, record]) => [identity, record.handle]));
  }

  #visit(
    element: UIElement,
    identity: string,
    parent: HostRecord | null,
    index: number,
    nextRecords: Map<string, HostRecord>,
    operations: SliceMutation[],
    callbackTokens: ReadonlyMap<string, bigint>,
    isRoot: boolean,
  ): HostRecord {
    const previous = this.#records.get(identity);
    const previousText = previous?.text ?? null;
    const previousCallbackToken = previous?.callbackToken ?? null;
    const record =
      previous !== undefined && previous.kind === element.kind
        ? previous
        : this.#newRecord(identity, element.kind, previous?.handle.generation ?? null);
    record.text = textValue(element);
    const callbackToken = callbackTokens.get(identity) ?? null;
    record.callbackToken = callbackToken;
    nextRecords.set(identity, record);

    if (previous === undefined || previous.kind !== element.kind) {
      if (isRoot) operations.push({ kind: "create-root", handle: record.handle });
      else if (element.kind === "text") {
        operations.push({
          kind: "create-text",
          handle: record.handle,
          parent: requireParent(parent, index),
          text: record.text ?? "",
        });
      } else {
        operations.push({
          kind: "create-view",
          handle: record.handle,
          parent: requireParent(parent, index),
        });
      }
    } else if (element.kind === "text" && previousText !== record.text) {
      operations.push({ kind: "set-text", handle: record.handle, text: record.text ?? "" });
    }

    if (callbackToken !== null && callbackToken !== previousCallbackToken) {
      operations.push({ kind: "callback-token", handle: record.handle, token: callbackToken });
    }

    for (const [childIndex, child] of element.children.entries()) {
      const childIdentity = childIdentityFor(identity, child, childIndex);
      const childRecord = this.#visit(
        child,
        childIdentity,
        record,
        childIndex,
        nextRecords,
        operations,
        callbackTokens,
        false,
      );
      operations.push({ kind: "append", parent: record.handle, child: childRecord.handle });
    }
    return record;
  }

  #newRecord(identity: string, kind: UIElementKind, previousGeneration: bigint | null): HostRecord {
    const generation = previousGeneration === null ? this.#nextGeneration : previousGeneration + 1n;
    this.#nextGeneration = generation + 1n;
    const handle: SliceHandle = Object.freeze({
      session: this.#session,
      node: this.#nextNode,
      generation,
    });
    this.#nextNode += 1n;
    return { handle, kind, identity, text: null, callbackToken: null };
  }
}

function childIdentityFor(parentIdentity: string, child: UIElement, index: number): string {
  return `${parentIdentity}/${child.key === null ? `index:${index}` : `key:${child.key}`}`;
}

function textValue(element: UIElement): string | null {
  if (element.kind !== "text") return null;
  const value = element.props.text;
  return typeof value === "string" ? value : "";
}

function requireParent(parent: HostRecord | null, index: number): SliceHandle {
  if (parent === null) throw new Error(`host child ${index} has no parent`);
  return parent.handle;
}
