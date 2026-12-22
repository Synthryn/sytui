import type { NodeHostWriteReceipt } from "./host-node.ts";

/** The render an input step owes callers that asked for a refresh while it dispatched. */
export class DeferredInputRenderSlot {
  #deferred: PromiseWithResolvers<NodeHostWriteReceipt | null> | null = null;

  get pending(): Promise<NodeHostWriteReceipt | null> | undefined {
    return this.#deferred?.promise;
  }

  /** The promise for the owed render, created on first use. */
  defer(): Promise<NodeHostWriteReceipt | null> {
    this.#deferred ??= Promise.withResolvers<NodeHostWriteReceipt | null>();
    return this.#deferred.promise;
  }

  resolve(receipt: NodeHostWriteReceipt | null): void {
    const deferred = this.#deferred;
    this.#deferred = null;
    deferred?.resolve(receipt);
  }

  reject(cause: unknown): void {
    const deferred = this.#deferred;
    this.#deferred = null;
    deferred?.reject(cause);
  }
}
