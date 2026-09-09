import { describe, expect, it } from "vitest";

import {
  createNativeTestHarness,
  NativeTestHarnessError,
  NATIVE_TEST_CAPTURE_SCHEMA,
  DEFAULT_NATIVE_TEST_MAX_CAPTURE_BYTES,
  type NativeTestHarness,
} from "../src/index.ts";
import { captureDiagnosticAnsi } from "../src/diagnostics-capture.ts";
import type { NativeAppliedCommit, NativeCommitContext } from "@sytui/host-node";

function u64(value: number): number[] {
  const bytes: number[] = [];
  let remaining = BigInt(value);
  for (let index = 0; index < 8; index += 1) {
    bytes.push(Number(remaining & 0xffn));
    remaining >>= 8n;
  }
  return bytes;
}

function u32(value: number): number[] {
  return [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff];
}

function requireAppliedCommit(value: NativeAppliedCommit | undefined): NativeAppliedCommit {
  if (value === undefined) throw new Error("dense native commit did not return evidence");
  return value;
}

function requireAnsiSpans(
  value: NativeAppliedCommit,
): NonNullable<NativeAppliedCommit["ansiSpans"]> {
  const spans = value.ansiSpans;
  if (spans === undefined) throw new Error("dense native commit omitted ANSI evidence");
  return spans;
}

type DenseSensitiveEvidence = Readonly<{
  readonly outputOffset: number;
  readonly spans: NonNullable<NativeAppliedCommit["ansiSpans"]>;
}>;

function requireDenseSensitiveEvidence(
  values: readonly DenseSensitiveEvidence[],
  index: number,
): DenseSensitiveEvidence {
  const value = values[index];
  if (value === undefined) throw new Error("dense native sensitive evidence is missing");
  return value;
}

function denseContext(sceneRevision: string, rows: number): NativeCommitContext {
  return {
    sessionGeneration: "7",
    sceneRevision,
    rootEpoch: "5",
    columns: 20,
    rows,
    frame: `dense-${sceneRevision}`,
    colorDepth: "ansi16",
    noColor: true,
  };
}

const MAX_DENSE_READY_TURNS = 16_384;

async function flushDense(
  harness: NativeTestHarness,
): Promise<ReturnType<NativeTestHarness["drain"]>> {
  let latest = harness.drain();
  for (let turn = 0; turn < MAX_DENSE_READY_TURNS; turn += 1) {
    if (
      latest.diagnostics.pendingEvents === 0 &&
      latest.diagnostics.pendingInputEvents === 0 &&
      latest.diagnostics.pendingOutputBytes === 0
    ) {
      return latest;
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
    latest = harness.drain();
  }
  throw new Error("dense native commit did not become ready within the bounded test budget");
}

function rootBatch(transaction: number): Uint8Array {
  return Uint8Array.from([
    0x53,
    0x59,
    0x54,
    0x4d,
    0,
    0,
    1,
    0,
    2,
    0,
    1,
    ...u64(1),
    ...u64(1),
    ...u64(1),
    7,
    ...u64(transaction),
  ]);
}

function childBatch(transaction: number): Uint8Array {
  const text = new TextEncoder().encode("native");
  return Uint8Array.from([
    0x53,
    0x59,
    0x54,
    0x4d,
    0,
    0,
    1,
    0,
    3,
    0,
    3,
    ...u64(1),
    ...u64(2),
    ...u64(1),
    ...u64(1),
    ...u64(1),
    ...u64(1),
    text.byteLength,
    0,
    0,
    0,
    ...text,
    5,
    ...u64(1),
    ...u64(1),
    ...u64(1),
    ...u64(1),
    ...u64(2),
    ...u64(1),
    7,
    ...u64(transaction),
  ]);
}

function denseText(rows: number, secret: boolean): Uint8Array {
  return new TextEncoder().encode(
    Array.from({ length: rows }, (_, index) => (secret && index === 0 ? "secret" : "x")).join("\n"),
  );
}

function denseChildBatch(
  transaction: number,
  rows: number,
  secret: boolean,
  update = false,
): Uint8Array {
  const text = denseText(rows, secret);
  const operations = update
    ? [4, ...u64(1), ...u64(2), ...u64(1), ...u32(text.byteLength), ...text]
    : [
        3,
        ...u64(1),
        ...u64(2),
        ...u64(1),
        ...u64(1),
        ...u64(1),
        ...u64(1),
        ...u32(text.byteLength),
        ...text,
        5,
        ...u64(1),
        ...u64(1),
        ...u64(1),
        ...u64(1),
        ...u64(2),
        ...u64(1),
      ];
  return Uint8Array.from([
    0x53,
    0x59,
    0x54,
    0x4d,
    0,
    0,
    1,
    0,
    update ? 2 : 3,
    0,
    ...operations,
    7,
    ...u64(transaction),
  ]);
}

async function withHarness(run: (harness: NativeTestHarness) => Promise<void>): Promise<void> {
  const harness = createNativeTestHarness();
  try {
    await run(harness);
  } finally {
    harness.dispose();
  }
}

describe("SyTUI native testing harness", () => {
  it("drives Rust with deterministic commits, events, output, and clocks", async () => {
    await withHarness(async (harness) => {
      expect(harness.clock.nowMicros).toBe("0");
      expect(harness.clock.advanceTo("25")).toMatchObject({ ok: true, value: "25" });
      const acknowledgement = harness.commit(rootBatch(1));
      expect(acknowledgement).toMatchObject({ accepted: true, transaction: "1" });

      const drain = await harness.flush();
      expect(drain.commits).toHaveLength(1);
      expect(drain.commits[0]).toMatchObject({ kind: "commit", transaction: "1" });
      expect(drain.output.byteLength).toBe(0);
      expect(drain.diagnostics.pendingEvents).toBe(0);
      expect(drain.diagnostics.pendingOutputBytes).toBe(0);

      harness.commit(childBatch(2));
      const childDrain = await harness.flush();
      expect(childDrain.commits[0]).toMatchObject({ kind: "commit", transaction: "2" });
      expect(childDrain.output.byteLength).toBeGreaterThan(0);

      const capture = await harness.capture();
      expect(capture.schema).toBe(NATIVE_TEST_CAPTURE_SCHEMA);
      expect(capture.atMicros).toBe("25");
      expect(capture.commits).toHaveLength(2);
      expect(capture.outputBase64.length).toBeGreaterThan(0);
      expect(capture.canonicalJson).toContain('"outputBase64"');
      expect(capture.sha256).toMatch(/^[a-f0-9]{64}$/u);
      const repeated = await harness.capture();
      expect(repeated.canonicalJson).toBe(capture.canonicalJson);
    });
  });

  it("keeps dense native ANSI evidence and redaction bounded", async () => {
    const rows = 16_385;
    // Keep each frame witness below the native resident limit while retaining dense aggregate evidence.
    const segmentRows = 1_024;
    const harness = createNativeTestHarness();
    try {
      harness.commit({ bytes: rootBatch(1), context: denseContext("1", 24) });
      await flushDense(harness);
      const ansiSpans: Array<NonNullable<NativeAppliedCommit["ansiSpans"]>[number]> = [];
      const output: number[] = [];
      const denseRanges: { start: number; end: number }[] = [];
      const sensitiveRanges: { start: number; end: number }[] = [];
      const sensitiveEvidence: DenseSensitiveEvidence[] = [];
      const firstCount = Math.min(segmentRows, rows);
      const firstAcknowledgement = harness.commit({
        bytes: denseChildBatch(2, firstCount, true),
        context: denseContext("2", firstCount),
      });
      expect(firstAcknowledgement).toMatchObject({ accepted: true, transaction: "2" });
      const firstDrain = await flushDense(harness);
      const firstApplied = requireAppliedCommit(firstDrain.commits[0]?.applied);
      expect(firstApplied).toMatchObject({
        transaction: "2",
        sessionGeneration: "7",
        sceneRevision: "2",
        rootEpoch: "5",
        columns: 20,
        rows: firstCount,
        frame: "dense-2",
        geometry: {
          witness: {
            transaction: "2",
            sessionGeneration: "7",
            sceneRevision: "2",
            rootEpoch: "5",
            columns: 20,
            rows: firstCount,
          },
        },
      });
      const firstSegmentSpans = requireAnsiSpans(firstApplied);
      ansiSpans.push(...firstSegmentSpans);
      denseRanges.push(...firstSegmentSpans.map((span) => ({ start: span.start, end: span.end })));
      output.push(...firstDrain.output);
      const firstSegmentOutput = firstDrain.output;
      const firstRowSpans = firstSegmentSpans.filter((span) => span.row === 0);
      sensitiveEvidence.push({ outputOffset: 0, spans: firstRowSpans });
      sensitiveRanges.push(...firstRowSpans.map((span) => ({ start: span.start, end: span.end })));

      let segmentCount = 1;
      for (let start = segmentRows; start < rows; start += segmentRows) {
        const transaction = segmentCount + 2;
        const count = Math.min(segmentRows, rows - start);
        const acknowledgement = harness.commit({
          bytes: denseChildBatch(transaction, count, true, true),
          context: denseContext(String(transaction), count),
        });
        expect(acknowledgement).toMatchObject({
          accepted: true,
          transaction: String(transaction),
        });
        const drain = await flushDense(harness);
        const applied = requireAppliedCommit(drain.commits[0]?.applied);
        expect(applied).toMatchObject({
          transaction: String(transaction),
          sessionGeneration: "7",
          sceneRevision: String(transaction),
          rootEpoch: "5",
          columns: 20,
          rows: count,
          frame: `dense-${transaction}`,
          geometry: {
            witness: {
              transaction: String(transaction),
              sessionGeneration: "7",
              sceneRevision: String(transaction),
              rootEpoch: "5",
              columns: 20,
              rows: count,
            },
          },
        });
        const segmentSpans = requireAnsiSpans(applied);
        const outputOffset = output.length;
        ansiSpans.push(...segmentSpans);
        denseRanges.push(
          ...segmentSpans.map((span) => ({
            start: outputOffset + span.start,
            end: outputOffset + span.end,
          })),
        );
        const segmentSensitiveSpans = segmentSpans.filter((span) => span.row === 0);
        sensitiveEvidence.push({ outputOffset, spans: segmentSensitiveSpans });
        sensitiveRanges.push(
          ...segmentSensitiveSpans.map((span) => ({
            start: outputOffset + span.start,
            end: outputOffset + span.end,
          })),
        );
        output.push(...drain.output);
        segmentCount += 1;
      }

      expect(segmentCount).toBe(Math.ceil(rows / segmentRows));
      expect(ansiSpans.length).toBeGreaterThan(16_384);
      expect(output.length).toBeGreaterThan(0);
      expect(firstRowSpans.length).toBe(6);
      const outputText = new TextDecoder().decode(firstSegmentOutput);
      expect(firstRowSpans.map((span) => outputText.slice(span.start, span.end)).join("")).toBe(
        "secret",
      );
      const redacted = captureDiagnosticAnsi({
        output: firstSegmentOutput,
        redactedRanges: firstRowSpans.map((span) => ({ start: span.start, end: span.end })),
      });
      expect(redacted).not.toContain("secret");
      expect(redacted).toContain("<redacted>");
      const combinedOutput = Uint8Array.from(output);
      expect(combinedOutput.byteLength).toBeLessThanOrEqual(DEFAULT_NATIVE_TEST_MAX_CAPTURE_BYTES);
      const laterSensitive = requireDenseSensitiveEvidence(sensitiveEvidence, 1);
      const laterRanges = laterSensitive.spans.map((span) => ({
        start: laterSensitive.outputOffset + span.start,
        end: laterSensitive.outputOffset + span.end,
      }));
      const combinedText = new TextDecoder().decode(combinedOutput);
      expect(laterRanges.map(({ start, end }) => combinedText.slice(start, end)).join("")).toBe(
        "secret",
      );
      const boundedRedacted = captureDiagnosticAnsi({
        output: combinedOutput,
        redactedRanges: sensitiveRanges,
      });
      expect(boundedRedacted).not.toContain("secret");
      expect(boundedRedacted).toContain("<redacted>");
      expect(denseRanges.length).toBeGreaterThan(16_384);
      expect(captureDiagnosticAnsi({ output: combinedOutput, redactedRanges: denseRanges })).toBe(
        "capture unavailable",
      );
    } finally {
      harness.dispose();
    }
  });

  it("flushes every queued native completion before returning", async () => {
    const harness = createNativeTestHarness({ maxDrain: 1 });
    try {
      expect(harness.commit(rootBatch(4))).toMatchObject({ accepted: true, transaction: "4" });
      expect(harness.commit(childBatch(5))).toMatchObject({ accepted: true, transaction: "5" });

      const drain = await harness.flush();
      expect(drain.diagnostics.pendingEvents).toBe(0);
      expect(drain.diagnostics.pendingInputEvents).toBe(0);
      expect(drain.diagnostics.pendingOutputBytes).toBe(0);

      const capture = await harness.capture();
      expect(capture.commits.map((event) => event.transaction)).toEqual(["4", "5"]);
      expect(capture.output.byteLength).toBeGreaterThan(0);
    } finally {
      harness.dispose();
    }
  });

  it("injects terminal text, keys, paste, and resize through native event decoding", async () => {
    await withHarness(async (harness) => {
      expect(harness.terminal.text("hello")).toMatchObject({ kind: "text", count: 1 });
      expect(harness.terminal.key("ArrowUp")).toMatchObject({ kind: "key", count: 1 });
      expect(harness.terminal.paste("draft")).toMatchObject({ kind: "paste", count: 1 });
      expect(harness.terminal.resize(40, 8)).toMatchObject({
        kind: "resize",
        viewport: { columns: 40, rows: 8 },
      });

      const capture = await harness.capture();
      expect(capture.inputEvents.map((event) => event.kind)).toEqual(["key", "resize"]);
      expect(capture.inputAdmissions).toHaveLength(4);
      expect(harness.terminal.dimensions).toEqual({ columns: 40, rows: 8 });
      const repeated = await harness.capture();
      expect(repeated.canonicalJson).toBe(capture.canonicalJson);
    });
  });

  it("keeps input and capture boundaries bounded and refuses use after disposal", async () => {
    const harness = createNativeTestHarness({ maxCaptureBytes: 4, maxDrain: 1 });
    try {
      expect(() => harness.terminal.text("x".repeat(262_145))).toThrowError(NativeTestHarnessError);
      expect(() => harness.terminal.resize(0, 4)).toThrowError(NativeTestHarnessError);
      harness.commit(rootBatch(2));
      await harness.flush();
      harness.commit(childBatch(3));
      await expect(harness.capture()).rejects.toThrow(/SYTUI_NATIVE_TEST_CAPTURE_LIMIT/u);
    } finally {
      harness.dispose();
    }
    expect(harness.disposed).toBe(true);
    expect(() => harness.terminal.text("late")).toThrowError(/SYTUI_NATIVE_TEST_CLOSED/u);
    await expect(harness.capture()).rejects.toThrow(/SYTUI_NATIVE_TEST_CLOSED/u);
  });
});
