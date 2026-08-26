import { describe, expect, it } from "vitest";

import type { NativeSessionHandle } from "@sytui/host-node";
import { createNativeFacadeBridge } from "../src/native-facade.ts";
import type { AppSource, UIElement } from "../src/public-types.ts";

const element: UIElement = Object.freeze({
  kind: "view",
  key: null,
  props: Object.freeze({}),
  children: Object.freeze([]),
});

class FakeNativeSession implements NativeSessionHandle {
  readonly commits: Uint8Array[] = [];
  #events: Array<{
    readonly kind: "commit";
    readonly transaction: string;
    readonly nodeCount: number;
  }> = [];
  #wake: (() => void) | null = null;
  #disposed = false;
  #revision = 0;

  dispose(): void {
    this.#disposed = true;
    this.#wake = null;
  }

  close(): void {
    this.dispose();
  }

  isDisposed(): boolean {
    return this.#disposed;
  }

  commit(bytes: Uint8Array) {
    this.commits.push(new Uint8Array(bytes));
    this.#revision += 1;
    this.#events.push({ kind: "commit", transaction: String(this.#revision), nodeCount: 1 });
    this.#wake?.();
    return { accepted: true, transaction: String(this.#revision), queued: 1, woke: true };
  }

  drainEvents(maximum: number) {
    return this.#events.splice(0, maximum);
  }

  pendingEvents(): number {
    return this.#events.length;
  }

  feedInput(_bytes: Uint8Array): number {
    return 0;
  }

  drainInputEvents(_maximum: number): Uint8Array {
    return new Uint8Array([0x53, 0x59, 0x54, 0x45, 0, 0, 1, 0, 0, 0]);
  }

  pendingInputEvents(): number {
    return 0;
  }

  resize(columns: number, rows: number) {
    return { columns, rows, sequence: String(this.#revision + 1), woke: false };
  }

  drainOutput(_maximum: number): Uint8Array {
    return new Uint8Array();
  }

  pendingOutput(): number {
    return 0;
  }

  lastFrameRevision(): string | null {
    return this.#revision === 0 ? null : String(this.#revision);
  }

  diagnostics() {
    return {
      disposed: this.#disposed,
      pendingEvents: this.#events.length,
      pendingInputEvents: 0,
      pendingOutputBytes: 0,
      wakeCount: this.#revision,
      lastFrameRevision: this.lastFrameRevision(),
    };
  }

  setWakeHandler(handler: (() => void) | null): void {
    this.#wake = handler;
  }

  wakeCount(): number {
    return this.#revision;
  }
}

function sourceFixture(listener: { current: (() => void) | null }): AppSource<null> {
  return {
    getSnapshot: () => null,
    subscribe: (next) => {
      listener.current = next;
      return () => {
        listener.current = null;
      };
    },
    render: () => element,
    dispose: () => {
      listener.current = null;
    },
  };
}

describe("native public facade bridge", () => {
  it("commits source updates through one native session and closes cleanly", async () => {
    const listener = { current: null as (() => void) | null };
    const source = sourceFixture(listener);
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      source,
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
    });

    await bridge.start();
    expect(session.commits).toHaveLength(1);
    listener.current?.();
    await bridge.flush();
    expect(session.commits).toHaveLength(2);

    bridge.resize(40, 20);
    await bridge.flush();
    expect(session.isDisposed()).toBe(false);
    bridge.dispose();
    expect(session.isDisposed()).toBe(true);
    expect(bridge.disposed).toBe(true);
  });
});
