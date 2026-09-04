import { describe, expect, it } from "vitest";

import {
  MAX_TOAST_QUEUE_ITEMS,
  ToastQueueController,
  type ControllerInput,
  type ToastQueueItem,
} from "../src/index.ts";

const first: ToastQueueItem = { id: "first", message: "first message", tone: "info" };
const second: ToastQueueItem = { id: "second", message: "second message", tone: "success" };

function dispatch(controller: ToastQueueController, input: ControllerInput): void {
  expect(controller.dispatch(input)).toMatchObject({ ok: true });
}

function fakeScheduler() {
  const entries: Array<{ readonly delayMs: number; callback: () => void; cancelled: boolean }> = [];
  return {
    entries,
    scheduler: {
      schedule(callback: () => void, delayMs: number) {
        const entry = { callback, delayMs, cancelled: false };
        entries.push(entry);
        return { cancel: () => (entry.cancelled = true) };
      },
    },
  };
}

function throwingScheduler(failAt: number) {
  const clock = fakeScheduler();
  let calls = 0;
  return {
    ...clock,
    scheduler: {
      schedule(callback: () => void, delayMs: number) {
        calls += 1;
        if (calls === failAt) throw new Error("scheduler unavailable");
        return clock.scheduler.schedule(callback, delayMs);
      },
    },
  };
}

describe("ToastQueueController", () => {
  it("retains newest notifications at a bounded capacity", () => {
    const controller = new ToastQueueController({ maxItems: 2 });

    expect(
      controller.enqueue([first, second, { id: "third", message: "third message" }]),
    ).toMatchObject({
      ok: true,
      value: { items: [{ id: "second" }, { id: "third" }], evicted: 1 },
    });
  });

  it("rejects duplicate IDs transactionally", () => {
    const controller = new ToastQueueController({ items: [first] });

    expect(controller.enqueue({ id: "first", message: "replacement" })).toMatchObject({
      ok: false,
      error: { operation: "toast-queue.enqueue", code: "controller-invalid-input" },
    });
    expect(controller.snapshot.items).toEqual([first]);
    expect(controller.snapshot.revision).toBe(0n);
  });

  it("dismisses by identity, index, keyboard, and pointer routes", () => {
    const controller = new ToastQueueController({ items: [first, second] });

    expect(controller.dismiss("first")).toMatchObject({
      ok: true,
      value: { items: [{ id: "second" }], dismissed: 1 },
    });
    expect(controller.enqueue(first)).toMatchObject({ ok: true });
    dispatch(controller, { kind: "pointer", gesture: "activate", index: 0 });
    expect(controller.snapshot.items.map((item) => item.id)).toEqual(["first"]);
    dispatch(controller, { kind: "keyboard", key: "Escape" });
    expect(controller.snapshot.items).toEqual([]);
  });

  it("dispatches an item command without requiring a wall clock", () => {
    const controller = new ToastQueueController({ items: [first, second] });

    expect(
      controller.dispatch({ kind: "command", commandId: "toast-queue.dismiss", text: "second" }),
    ).toMatchObject({
      ok: true,
      value: {
        commandId: "toast-queue.dismiss",
        activated: true,
        snapshot: { items: [{ id: "first" }] },
      },
    });
  });

  it("accepts clear as an idempotent lifecycle operation", () => {
    const controller = new ToastQueueController({ items: [first, second] });

    expect(controller.clear()).toMatchObject({ ok: true, value: { dismissed: 2, items: [] } });
    const revision = controller.snapshot.revision;
    expect(controller.clear()).toMatchObject({ ok: true, value: { revision } });
    expect(controller.snapshot.items).toHaveLength(0);
  });

  it("rejects capacities outside the public bound", () => {
    expect(() => new ToastQueueController({ maxItems: 0 })).toThrow("maxItems");
    expect(() => new ToastQueueController({ maxItems: MAX_TOAST_QUEUE_ITEMS + 1 })).toThrow(
      "maxItems",
    );
  });

  it("expires entries through an injected deterministic scheduler", () => {
    const clock = fakeScheduler();
    const controller = new ToastQueueController({
      scheduler: clock.scheduler,
      timeoutMs: 250,
      items: [first, { id: "timed", message: "timed message", durationMs: 40 }],
    });

    expect(clock.entries.map((entry) => entry.delayMs)).toEqual([250, 40]);
    clock.entries[1]?.callback();
    expect(controller.snapshot).toMatchObject({ items: [{ id: "first" }], dismissed: 1 });
    expect(clock.entries[0]?.cancelled).toBe(false);
    clock.entries[0]?.callback();
    expect(controller.snapshot).toMatchObject({ items: [], dismissed: 2 });
  });

  it("cancels timers on explicit dismissal, replacement, and disposal", () => {
    const clock = fakeScheduler();
    const controller = new ToastQueueController({
      scheduler: clock.scheduler,
      items: [{ id: "timed", message: "timed message", timeoutMs: 10 }],
    });
    const firstTimer = clock.entries[0];
    expect(firstTimer?.cancelled).toBe(false);
    expect(controller.dismiss("timed")).toMatchObject({ ok: true });
    expect(firstTimer?.cancelled).toBe(true);

    expect(controller.replace([{ id: "other", message: "other", timeoutMs: 20 }])).toMatchObject({
      ok: true,
    });
    const secondTimer = clock.entries[1];
    expect(controller.dispose()).toMatchObject({ ok: true });
    expect(secondTimer?.cancelled).toBe(true);
  });

  it("prefers stable pointer and command item identities over indexes", () => {
    const controller = new ToastQueueController({ items: [first, second] });
    expect(
      controller.dispatch({ kind: "pointer", gesture: "activate", index: 0, itemId: "second" }),
    ).toMatchObject({ ok: true, value: { snapshot: { items: [{ id: "first" }] } } });
    expect(
      controller.dispatch({ kind: "command", commandId: "toast-queue.dismiss", itemId: "first" }),
    ).toMatchObject({ ok: true, value: { snapshot: { items: [] } } });
  });

  it("rejects unbounded timer values transactionally", () => {
    const clock = fakeScheduler();
    const controller = new ToastQueueController({ scheduler: clock.scheduler });
    expect(controller.enqueue({ id: "bad", message: "bad", timeoutMs: -1 })).toMatchObject({
      ok: false,
      error: { operation: "toast-queue.enqueue", code: "controller-invalid-input" },
    });
    expect(controller.snapshot.items).toEqual([]);
    expect(() => new ToastQueueController({ timeoutMs: Number.POSITIVE_INFINITY })).toThrow(
      "toast timeout",
    );
  });

  it("keeps enqueue atomic when timer scheduling fails", () => {
    const clock = throwingScheduler(2);
    const controller = new ToastQueueController({ scheduler: clock.scheduler });
    expect(controller.enqueue({ id: "first", message: "first", timeoutMs: 10 })).toMatchObject({
      ok: true,
    });
    const before = controller.snapshot;
    const oldTimer = clock.entries[0];
    expect(controller.enqueue({ id: "second", message: "second", timeoutMs: 20 })).toMatchObject({
      ok: false,
      error: { operation: "toast-queue.enqueue", code: "controller-invalid-input" },
    });
    expect(controller.snapshot).toBe(before);
    expect(controller.snapshot.items.map((item) => item.id)).toEqual(["first"]);
    expect(oldTimer?.cancelled).toBe(false);
  });

  it("keeps replacement atomic and rolls back timers created before failure", () => {
    const clock = throwingScheduler(3);
    const controller = new ToastQueueController({ scheduler: clock.scheduler });
    expect(controller.enqueue({ id: "old", message: "old", timeoutMs: 10 })).toMatchObject({
      ok: true,
    });
    const before = controller.snapshot;
    const oldTimer = clock.entries[0];
    expect(
      controller.replace([
        { id: "new-a", message: "new a", timeoutMs: 20 },
        { id: "new-b", message: "new b", timeoutMs: 30 },
      ]),
    ).toMatchObject({
      ok: false,
      error: { operation: "toast-queue.replace", code: "controller-invalid-input" },
    });
    expect(controller.snapshot).toBe(before);
    expect(controller.snapshot.items.map((item) => item.id)).toEqual(["old"]);
    expect(oldTimer?.cancelled).toBe(false);
    expect(clock.entries[1]?.cancelled).toBe(true);
  });
});
