import assert from "node:assert/strict";
import { Buffer } from "node:buffer";

import * as host from "../../dist/host/index.js";
import { NATIVE_WIRE_PROTOCOL_REVISION as revision } from "../../dist/spec/generated/native-wire.js";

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
    ...u16(revision.major),
    ...u16(revision.minor),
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
  return Buffer.from([
    83,
    89,
    84,
    77,
    ...u16(revision.major),
    ...u16(revision.minor),
    ...u16(1),
    7,
    ...u64(2),
  ]);
}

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
  onEvents: (drained) => {
    events.push(...drained);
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
assert.deepEqual(
  events.map(({ kind, transaction, nodeCount }) => ({ kind, transaction, nodeCount })),
  [
    { kind: "commit", transaction: "1", nodeCount: 2 },
    { kind: "commit", transaction: "2", nodeCount: 2 },
  ],
);
for (const event of events) {
  assert.equal(event.applied?.transaction, event.transaction);
  assert.equal(event.applied?.geometry.witness.transaction, event.transaction);
  assert.equal(event.applied?.geometry.witness.sessionGeneration, "1");
  assert.equal(event.applied?.geometry.witness.columns, 80);
  assert.equal(event.applied?.geometry.witness.rows, 24);
  assert.ok(event.applied?.geometry.placements.length > 0);
}
await scheduler.wake();
assert.equal(session.pendingEvents(), 0);
assert.equal(session.wakeCount(), 2);

scheduler.dispose();
assert.equal(session.isDisposed(), true);

const lateSession = host.createNativeSession();
lateSession.commit(firstBatch());
let resolveLateEvent;
const lateEvent = new Promise((resolve) => {
  resolveLateEvent = resolve;
});
const lateScheduler = host.createNativeSliceScheduler({
  session: lateSession,
  onEvents: ([event]) => {
    assert.equal(event.transaction, "1");
    resolveLateEvent();
  },
});
await lateEvent;
assert.equal(lateSession.pendingEvents(), 0);
lateScheduler.dispose();

// A raw wake handler does not keep the process alive; the scheduler holds it for its own session.
const wakeDeadline = setTimeout(() => assert.fail("native wake never arrived"), 10_000);
const replacementSession = host.createNativeSession();
replacementSession.commit(firstBatch());
let replacementWakeCount = 0;
let resolveReplacementWake;
const replacementWake = new Promise((resolve) => {
  resolveReplacementWake = resolve;
});
replacementSession.setWakeHandler(() => {
  replacementWakeCount += 1;
  resolveReplacementWake();
});
await replacementWake;
assert.equal(replacementWakeCount, 1);
let resolveReplacementRearm;
const replacementRearm = new Promise((resolve) => {
  resolveReplacementRearm = resolve;
});
replacementSession.setWakeHandler(() => {
  replacementWakeCount += 1;
  resolveReplacementRearm();
});
await replacementRearm;
clearTimeout(wakeDeadline);
assert.equal(replacementWakeCount, 2);
assert.equal(replacementSession.wakeCount(), 1);
replacementSession.dispose();

const disposedSession = host.createNativeSession();
let lateEventCount = 0;
const disposedScheduler = host.createNativeSliceScheduler({
  session: disposedSession,
  onEvents: () => {
    lateEventCount += 1;
  },
});
disposedSession.commit(firstBatch());
disposedScheduler.dispose();
await new Promise((resolve) => setImmediate(resolve));
assert.equal(lateEventCount, 0);
assert.throws(() => disposedSession.setWakeHandler(() => {}), /SYTUI_NAPI_INVALID_STATE/u);

const rawDisposedSession = host.createNativeSession();
let rawLateWakeCount = 0;
rawDisposedSession.setWakeHandler(() => {
  rawLateWakeCount += 1;
});
rawDisposedSession.commit(firstBatch());
rawDisposedSession.dispose();
await new Promise((resolve) => setImmediate(resolve));
assert.equal(rawLateWakeCount, 0);
