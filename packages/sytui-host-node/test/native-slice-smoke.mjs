import assert from "node:assert/strict";
import { Buffer } from "node:buffer";

import * as host from "../dist/index.js";

function u16(value) {
  return [value & 0xff, (value >>> 8) & 0xff];
}

function u32(value) {
  return [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff];
}

function u64(value) {
  const bytes = [];
  let remaining = BigInt(value);
  for (let index = 0; index < 8; index += 1) {
    bytes.push(Number(remaining & 0xffn));
    remaining >>= 8n;
  }
  return bytes;
}

function handle(node) {
  return [...u64(1), ...u64(node), ...u64(1)];
}

function firstBatch() {
  const text = new TextEncoder().encode("native slice");
  return Buffer.from([
    83,
    89,
    84,
    77,
    ...u16(0),
    ...u16(1),
    ...u16(3),
    1,
    ...handle(1),
    3,
    ...handle(2),
    ...handle(1),
    ...u32(text.byteLength),
    ...text,
    7,
    ...u64(1),
  ]);
}

function secondBatch() {
  return Buffer.from([83, 89, 84, 77, ...u16(0), ...u16(1), ...u16(1), 7, ...u64(2)]);
}

assert.equal(host.selectHostEngine(), "native");
const session = host.createNativeSession();
const events = [];
let resolveEvents;
const eventsReady = new Promise((resolve) => {
  resolveEvents = resolve;
});
let reconciled = false;
const scheduler = host.createNativeSliceScheduler({
  session,
  maxDrain: 4,
  onEvent: (event) => {
    events.push(event);
    if (events.length === 2) resolveEvents();
  },
  reconcile: () => {
    if (reconciled) return null;
    reconciled = true;
    return secondBatch();
  },
});
const first = session.commit(firstBatch());
assert.deepEqual(first, { accepted: true, transaction: "1", queued: 1, woke: true });
await eventsReady;
assert.deepEqual(events, [
  { kind: "commit", transaction: "1", nodeCount: 2 },
  { kind: "commit", transaction: "2", nodeCount: 2 },
]);
assert.equal(session.pendingEvents(), 0);
assert.equal(session.wakeCount(), 2);

scheduler.dispose();
assert.equal(session.isDisposed(), true);

const disposedSession = host.createNativeSession();
let lateEventCount = 0;
const disposedScheduler = host.createNativeSliceScheduler({
  session: disposedSession,
  onEvent: () => {
    lateEventCount += 1;
  },
});
disposedSession.commit(firstBatch());
disposedScheduler.dispose();
await new Promise((resolve) => setImmediate(resolve));
assert.equal(lateEventCount, 0);
assert.throws(() => disposedSession.setWakeHandler(() => {}), /SYTUI_NAPI_INVALID_STATE/u);
