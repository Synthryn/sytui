import type { NodeHostWriteReceipt } from "./host-node.ts";

/** The render an input step owes callers that asked for a refresh while it dispatched. */
export class DeferredInputRenderSlot {
  #deferred: PromiseWithResolvers<NodeHostWriteReceipt | null> | null = null;
  #drawing: PromiseWithResolvers<NodeHostWriteReceipt | null> | null = null;

  get pending(): Promise<NodeHostWriteReceipt | null> | undefined {
    return this.#deferred?.promise;
  }

  /** The promise for the owed render, created on first use. */
  defer(): Promise<NodeHostWriteReceipt | null> {
    this.#deferred ??= Promise.withResolvers<NodeHostWriteReceipt | null>();
    return this.#deferred.promise;
  }

  /** Draw the owed render and settle it; what is deferred from here on is owed another one. */
  async draw(
    render: () => Promise<NodeHostWriteReceipt | null>,
  ): Promise<NodeHostWriteReceipt | null> {
    this.#drawing = this.#deferred;
    this.#deferred = null;
    try {
      const receipt = await render();
      this.#drawing?.resolve(receipt);
      this.#drawing = null;
      return receipt;
    } catch (cause: unknown) {
      this.reject(cause);
      throw cause;
    }
  }

  reject(cause: unknown): void {
    const owed = [this.#drawing, this.#deferred];
    this.#drawing = null;
    this.#deferred = null;
    for (const render of owed) render?.reject(cause);
  }
}
