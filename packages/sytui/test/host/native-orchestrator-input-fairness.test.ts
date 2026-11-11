import { describe, expect, it } from "vitest";
import {
  createNativeOrchestrator,
  type NativeInputRecord,
  type NativeSessionHandle,
} from "../../src/host/index.ts";
import { getNativeInputPublicationTransport } from "../../src/host/native-input-publication-private.ts";
import { FakeSource, fakeSession } from "./native-orchestrator-fixtures.ts";

/** Commits a streaming app may complete between a keystroke arriving and its delivery. */
const MAX_COMMITS_BEFORE_DELIVERY = 3;
const KEYS = ["a", "b", "c", "d", "e"];

function textRecord(text: string, sequence: number): NativeInputRecord {
  return {
    sequence: String(sequence),
    routeGeneration: "native",
    event: { type: "text", text, routeGeneration: "native" },
    target: null,
  };
}

async function macrotask(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

/**
 * A source that invalidates on every acknowledged commit, like an app streaming output:
 * the native slice never goes idle while keys keep arriving.
 */
function streamingFixture() {
  const source = new FakeSource();
  const fixture = fakeSession({ appliedCommits: true, delayCommits: true });
  const queued: string[] = [];
  const session: NativeSessionHandle = {
    ...fixture.session,
    drainInputEventsWithProvenance: (maximum) => {
      fixture.session.drainInputEvents(maximum);
      const text = queued.shift();
      if (text === undefined) return { bytes: new Uint8Array(), admissions: [], events: [] };
      const sequence = KEYS.indexOf(text) + 1;
      return {
        bytes: new Uint8Array(),
        admissions: [
          {
            sequence: String(sequence),
            admissionId: `read-${sequence}`,
            transaction: String(fixture.commits.length),
            sceneRevision: "0",
            rootEpoch: "0",
          },
        ],
        events: [textRecord(text, sequence)],
      };
    },
  };
  let revision = 0n;
  const typedAt = new Map<string, number>();
  /** Commits completed between a key being typed and its delivery. */
  const delivered: Array<{ readonly text: string; readonly lag: number }> = [];
  const orchestrator = createNativeOrchestrator({
    source,
    session,
    reconciler: { reconcile: () => Uint8Array.of(1), dispose: () => undefined },
    onInputRecords: (records) => {
      for (const record of records) {
        if (record.event.type === "text")
          delivered.push({
            text: record.event.text,
            lag: fixture.commits.length - (typedAt.get(record.event.text) ?? Number.NaN),
          });
      }
    },
    onCommitAcknowledged: () => source.emit(++revision),
  });
  return {
    orchestrator,
    delivered,
    commits: () => fixture.commits.length,
    publish: (transaction: number) => {
      getNativeInputPublicationTransport(orchestrator)?.notifyPublished({
        acknowledged: true,
        transaction: String(transaction),
        sessionGeneration: "1",
        sceneRevision: "0",
        rootEpoch: "0",
        viewport: { columns: 80, rows: 24 },
      });
    },
    start: () => source.emit(++revision),
    type: (text: string) => {
      typedAt.set(text, fixture.commits.length);
      queued.push(text);
      fixture.enqueueInput(Uint8Array.of(1));
    },
    /** Completes the in-flight native commit, as the worker would, and lets the host react. */
    commitFrame: async () => {
      fixture.releaseDelayedCommits();
      await macrotask();
    },
  };
}

describe("native orchestrator input under continuous commits", () => {
  it("delivers every keystroke, in order, within a bounded number of commits", async () => {
    const app = streamingFixture();
    app.start();
    for (const key of KEYS) {
      for (let frame = 0; frame < 3; frame += 1) await app.commitFrame();
      app.type(key);
    }
    for (let frame = 0; frame < 6; frame += 1) await app.commitFrame();
    expect(app.delivered.map((entry) => entry.text)).toEqual(KEYS);
    for (const entry of app.delivered) {
      expect(entry.lag).toBeLessThanOrEqual(MAX_COMMITS_BEFORE_DELIVERY);
    }
    // The app really was still committing after the last key landed.
    expect(app.commits()).toBeGreaterThan(KEYS.length * 2);
    await app.orchestrator.disposeAsync();
  });

  it("still holds input behind the commit it was admitted for until that commit publishes", async () => {
    const app = streamingFixture();
    getNativeInputPublicationTransport(app.orchestrator)?.attachPublicationAuthority();
    app.start();
    for (let frame = 0; frame < 4; frame += 1) {
      await app.commitFrame();
    }
    app.publish(app.commits());
    // Admitted for a later commit than the host has published; commits keep landing meanwhile.
    for (let frame = 0; frame < 2; frame += 1) {
      await app.commitFrame();
    }
    app.type("a");
    for (let frame = 0; frame < 6; frame += 1) {
      await app.commitFrame();
    }
    expect(app.delivered).toEqual([]);
    app.publish(app.commits());
    await macrotask();
    expect(app.delivered.map((entry) => entry.text)).toEqual(["a"]);
    await app.orchestrator.disposeAsync();
  });
});
