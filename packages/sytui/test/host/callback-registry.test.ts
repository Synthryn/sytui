import { describe, expect, it } from "vitest";

import {
  NativeCallbackRegistry,
  NativeSliceScheduler,
  type NativeCallbackEvent,
  type NativeSessionHandle,
  type SemanticEventBatch,
  type SemanticEventTarget,
} from "../../src/host/index.ts";

const target: SemanticEventTarget = Object.freeze({
  session: 7n,
  node: 11n,
  generation: 1n,
});

function batch(...events: readonly NativeCallbackEvent[]): SemanticEventBatch {
  return Object.freeze({
    revision: Object.freeze({ major: 0, minor: 1 }),
    events: Object.freeze([...events]),
  });
}

function key(token: bigint, eventTarget: SemanticEventTarget | null = target): NativeCallbackEvent {
  return Object.freeze({
    kind: "key",
    sequence: token,
    target: eventTarget,
    token,
    key: "Enter",
    text: null,
    modifiers: Object.freeze([]),
    modifierBits: 0,
    phase: "press",
  });
}

function encodedKey(token: bigint): Uint8Array {
  const text = new TextEncoder().encode("Enter");
  const bytes = new Uint8Array(10 + 1 + 8 + 1 + 24 + 1 + 8 + 4 + text.length + 1 + 2 + 1);
  const view = new DataView(bytes.buffer);
  bytes.set([0x53, 0x59, 0x54, 0x45]);
  view.setUint16(6, 1, true);
  view.setUint16(8, 1, true);
  let offset = 10;
  bytes[offset] = 1;
  offset += 1;
  view.setBigUint64(offset, token, true);
  offset += 8;
  bytes[offset] = 1;
  offset += 1;
  view.setBigUint64(offset, target.session, true);
  offset += 8;
  view.setBigUint64(offset, target.node, true);
  offset += 8;
  view.setBigUint64(offset, target.generation, true);
  offset += 8;
  bytes[offset] = 1;
  offset += 1;
  view.setBigUint64(offset, token, true);
  offset += 8;
  view.setUint32(offset, text.length, true);
  offset += 4;
  bytes.set(text, offset);
  offset += text.length;
  bytes[offset] = 0;
  offset += 1;
  view.setUint16(offset, 0, true);
  offset += 2;
  bytes[offset] = 0;
  return bytes;
}

describe("native callback registry", () => {
  it("replaces node ownership and ignores late events", async () => {
    const scheduled: Array<() => void> = [];
    const calls: bigint[] = [];
    const registry = new NativeCallbackRegistry({
      scheduleMacrotask: (task) => scheduled.push(task),
    });
    const first = registry.register(target, (event) => {
      calls.push(event.token);
    });
    const second = registry.register(target, (event) => {
      calls.push(event.token);
    });

    const report = registry.enqueue(batch(key(first.token), key(second.token)));

    expect(report).toMatchObject({ accepted: 1, ignored: 1, dropped: 0 });
    scheduled.shift()?.();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(calls).toEqual([second.token]);
    expect(first.disposed).toBe(true);
    registry.close();
  });

  it("drops input at the callback boundary without growing a native queue", () => {
    const registry = new NativeCallbackRegistry({
      maxPending: 1,
      scheduleMacrotask: () => undefined,
    });
    const first = registry.register(target, () => undefined);
    const other = registry.register({ ...target, node: 12n }, () => undefined);

    const report = registry.enqueue(
      batch(key(first.token), key(other.token, { ...target, node: 12n })),
    );

    expect(report).toMatchObject({ accepted: 1, dropped: 1, pending: 1 });
    registry.close();
  });

  it("unregisters on signal abort and reuses the callback capacity", () => {
    const registry = new NativeCallbackRegistry({ maxCallbacks: 1 });
    const controller = new AbortController();
    const registration = registry.register(target, () => undefined, {
      signal: controller.signal,
    });

    registry.enqueue(batch(key(registration.token)));
    expect(registry.pending).toBe(1);
    controller.abort();

    expect(registration.disposed).toBe(true);
    expect(registry.size).toBe(0);
    expect(registry.pending).toBe(0);

    const replacement = registry.register(target, () => undefined);
    expect(registry.size).toBe(1);
    replacement.dispose();
    registry.close();
  });

  it("does not insert registrations whose signal is already aborted", () => {
    const registry = new NativeCallbackRegistry({ maxCallbacks: 1 });
    const controller = new AbortController();
    controller.abort();

    const registration = registry.register(target, () => undefined, {
      signal: controller.signal,
    });

    expect(registration.disposed).toBe(true);
    expect(registry.size).toBe(0);
    const active = registry.register(target, () => undefined);
    expect(registry.size).toBe(1);
    active.dispose();
    registry.close();
  });

  it("isolates rejecting callbacks and continues FIFO work", async () => {
    const scheduled: Array<() => void> = [];
    const errors: unknown[] = [];
    const calls: bigint[] = [];
    const registry = new NativeCallbackRegistry({
      maxCallbacksPerTurn: 8,
      scheduleMacrotask: (task) => scheduled.push(task),
      onError: (error) => {
        errors.push(error);
      },
    });
    const first = registry.register(target, () => {
      throw new Error("first callback failed");
    });
    const second = registry.register({ ...target, node: 12n }, (event) => {
      calls.push(event.token);
    });

    registry.enqueue(batch(key(first.token), key(second.token, { ...target, node: 12n })));
    scheduled.shift()?.();
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(errors).toHaveLength(1);
    expect(calls).toEqual([second.token]);
    registry.close();
  });

  it("aborts queued work while an active callback remains application-owned", async () => {
    const scheduled: Array<() => void> = [];
    let release: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      release = resolve;
    });
    const calls: bigint[] = [];
    const registry = new NativeCallbackRegistry({
      scheduleMacrotask: (task) => scheduled.push(task),
    });
    const first = registry.register(target, async (event) => {
      calls.push(event.token);
      await started;
    });
    const second = registry.register({ ...target, node: 12n }, (event) => {
      calls.push(event.token);
    });
    registry.enqueue(batch(key(first.token), key(second.token, { ...target, node: 12n })));
    scheduled.shift()?.();
    await new Promise<void>((resolve) => setImmediate(resolve));
    registry.close();
    release?.();
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(calls).toEqual([first.token]);
    expect(registry.pending).toBe(0);
  });

  it("uses bounded turns so a slow callback cannot monopolize the queue", async () => {
    const scheduled: Array<() => void> = [];
    const calls: bigint[] = [];
    const registry = new NativeCallbackRegistry({
      maxCallbacksPerTurn: 1,
      scheduleMacrotask: (task) => scheduled.push(task),
    });
    const first = registry.register(target, (event) => {
      calls.push(event.token);
    });
    const second = registry.register({ ...target, node: 12n }, (event) => {
      calls.push(event.token);
    });
    registry.enqueue(batch(key(first.token), key(second.token, { ...target, node: 12n })));
    scheduled.shift()?.();
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(calls).toEqual([first.token]);
    expect(scheduled).toHaveLength(1);
    scheduled.shift()?.();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(calls).toEqual([first.token, second.token]);
    registry.close();
  });

  it("services later callbacks while an earlier callback remains pending", async () => {
    const scheduled: Array<() => void> = [];
    const calls: bigint[] = [];
    let releaseFirst: (() => void) | undefined;
    const firstPending = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const registry = new NativeCallbackRegistry({
      maxCallbacksPerTurn: 1,
      scheduleMacrotask: (task) => scheduled.push(task),
    });
    const first = registry.register(target, async (event) => {
      calls.push(event.token);
      await firstPending;
    });
    const second = registry.register({ ...target, node: 12n }, (event) => {
      calls.push(event.token);
    });

    registry.enqueue(batch(key(first.token), key(second.token, { ...target, node: 12n })));
    scheduled.shift()?.();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(calls).toEqual([first.token]);

    scheduled.shift()?.();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(calls).toEqual([first.token, second.token]);

    releaseFirst?.();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(registry.pending).toBe(0);
    registry.close();
  });

  it("routes decoded native input only after the native drain returns", async () => {
    let underNativeDrain = false;
    const wake = { handler: null as (() => void) | null };
    let pending = 1;
    let disposed = false;
    let observedOutsideNativeLock = false;
    const session: NativeSessionHandle = {
      dispose: () => {
        disposed = true;
      },
      close: () => {
        disposed = true;
      },
      isDisposed: () => disposed,
      commit: () => ({ accepted: true, transaction: "1", queued: 0, woke: false }),
      drainEvents: () => [],
      pendingEvents: () => 0,
      feedInput: () => 0,
      drainInputEvents: () => {
        underNativeDrain = true;
        const bytes = encodedKey(1n);
        underNativeDrain = false;
        pending = 0;
        return bytes;
      },
      pendingInputEvents: () => pending,
      resize: () => ({ columns: 80, rows: 24, sequence: "1", woke: false }),
      drainOutput: () => new Uint8Array(),
      pendingOutput: () => 0,
      lastFrameRevision: () => null,
      diagnostics: () => ({
        disposed,
        pendingEvents: 0,
        pendingInputEvents: pending,
        pendingOutputBytes: 0,
        wakeCount: 1,
        lastFrameRevision: null,
        frameWarnings: [],
      }),
      setWakeHandler: (handler) => {
        wake.handler = handler;
      },
      wakeCount: () => 1,
    };
    const scheduled: Array<() => void> = [];
    const registry = new NativeCallbackRegistry({
      scheduleMacrotask: (task) => scheduled.push(task),
    });
    registry.register(target, () => {
      observedOutsideNativeLock = !underNativeDrain;
    });
    const scheduler = new NativeSliceScheduler({ session, callbackRegistry: registry });

    wake.handler?.();
    await scheduler.wake();
    scheduled.shift()?.();
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(observedOutsideNativeLock).toBe(true);
    scheduler.dispose();
  });
});
