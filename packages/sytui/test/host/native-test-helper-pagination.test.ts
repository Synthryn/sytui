import { at } from "../../src/runtime/indexed.ts";
import { omitUndefined } from "../../src/runtime/optional.ts";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  collectNativeTestReadinessReceipts,
  NATIVE_TEST_READINESS_SCHEMA,
  type NativeTestHelperResponse,
  type NativeTestReadinessReceipt,
  type NativeTestWorkerCompletionPhases,
} from "../../src/host/native-test-helper.ts";

const BUILD = "b".repeat(64);
const ARTIFACT = "a".repeat(64);

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function packedFiles(): readonly unknown[] {
  const manifest: unknown = JSON.parse(
    readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
  );
  if (!isRecord(manifest) || !Array.isArray(manifest.files)) {
    throw new Error("host package files allowlist is malformed");
  }
  return manifest.files;
}

function receipt(transaction: string): NativeTestReadinessReceipt {
  return {
    drainBatchCount: 1,
    drainDecodeCount: 1,
    drainEventCount: 1,
    firstReadyEdgeCount: 1,
    firstReadyEdgeMicros: 1,
    workerReadyPublicationCount: 1,
    workerReadyPublicationMicros: 1,
    readinessReadCount: 2,
    transaction,
    workerPhases: {
      applyMicros: 1,
      styleMicros: 2,
      layoutMicros: 3,
      compositionMicros: 4,
      damageMicros: 5,
      outputMicros: 6,
      receiptMicros: 7,
      schedulingMicros: 8,
      totalMicros: 36,
      dominantSubphase: "scheduling",
      dominantMicros: 8,
    },
  };
}

function workerPhasesFixture(
  receiptValue: NativeTestReadinessReceipt,
): NativeTestWorkerCompletionPhases {
  const phases = receiptValue.workerPhases;
  if (phases === undefined) throw new Error("worker phases fixture is incomplete");
  return phases;
}

function counters(receipts: readonly NativeTestReadinessReceipt[]) {
  return {
    readinessReadCount: receipts.reduce((sum, value) => sum + value.readinessReadCount, 0),
    firstReadyEdgeCount: receipts.reduce((sum, value) => sum + value.firstReadyEdgeCount, 0),
    workerReadyPublicationCount: receipts.reduce(
      (sum, value) => sum + value.workerReadyPublicationCount,
      0,
    ),
    drainBatchCount: receipts.length,
    drainEventCount: receipts.length,
    drainDecodeCount: receipts.length,
  };
}

function hash(receipts: readonly NativeTestReadinessReceipt[]): string {
  return createHash("sha256")
    .update(
      JSON.stringify(
        receipts.map((value) => [
          value.transaction,
          value.drainBatchCount,
          value.drainEventCount,
          value.drainDecodeCount,
          value.workerPhases === undefined
            ? null
            : [
                value.workerPhases.applyMicros,
                value.workerPhases.styleMicros,
                value.workerPhases.layoutMicros,
                value.workerPhases.compositionMicros,
                value.workerPhases.damageMicros,
                value.workerPhases.outputMicros,
                value.workerPhases.receiptMicros,
                value.workerPhases.schedulingMicros,
                value.workerPhases.totalMicros,
                value.workerPhases.dominantSubphase,
                value.workerPhases.dominantMicros,
              ],
        ]),
      ),
    )
    .digest("hex");
}

function pageRequest(pages: Readonly<Record<string, NativeTestHelperResponse>>) {
  return (_operation: string, payload: Readonly<Record<string, unknown>>) => {
    const page = pages[String(payload.cursor)];
    if (page === undefined) {
      return Promise.reject(new Error(`no page fixture for cursor ${String(payload.cursor)}`));
    }
    return Promise.resolve(page);
  };
}
function response(
  receipts: readonly NativeTestReadinessReceipt[],
  cursor: string,
  total: number,
  stream: readonly NativeTestReadinessReceipt[],
  streamCounters = counters(stream),
): NativeTestHelperResponse {
  return {
    ok: true,
    result: {
      schema: NATIVE_TEST_READINESS_SCHEMA,
      artifactHash: ARTIFACT,
      buildDigest: BUILD,
      receipts,
      page: {
        cursor,
        count: receipts.length,
        total,
        hasMore: Number(cursor) + receipts.length < total,
        nextCursor:
          Number(cursor) + receipts.length < total
            ? String(Number(cursor) + receipts.length)
            : null,
        pageHash: hash(receipts),
        streamHash: hash(stream),
        pageCounters: counters(receipts),
        counters: streamCounters,
      },
    },
  };
}

describe("native readiness receipt pagination", () => {
  it("excludes the readiness collector from packed host files", () => {
    expect(packedFiles()).toContain("!dist/host/native-test-readiness.*");
  });

  it("checks every page counters and rejects a middle-page stream mutation", async () => {
    const all = [receipt("1"), receipt("2"), receipt("3")];
    const firstPage = response(all.slice(0, 2), "0", 3, all);
    const mutatedPage = response([at(all, 2)], "2", 3, [at(all, 0), at(all, 1), receipt("4")]);
    const pages: Record<string, NativeTestHelperResponse> = { "0": firstPage, "2": mutatedPage };
    const request = pageRequest(pages);
    await expect(
      collectNativeTestReadinessReceipts(request, BUILD, ARTIFACT, {
        acknowledge: false,
        pageSize: 2,
      }),
    ).rejects.toThrow("stream hash changed while paging");
  });

  it("rejects a transient middle-page counter mutation", async () => {
    const all = [receipt("1"), receipt("2"), receipt("3")];
    const baseline = counters(all);
    const changed = { ...baseline, readinessReadCount: baseline.readinessReadCount + 1 };
    const pages: Record<string, NativeTestHelperResponse> = {
      "0": response([at(all, 0)], "0", 3, all),
      "1": response([at(all, 1)], "1", 3, all, changed),
      "2": response([at(all, 2)], "2", 3, all),
    };
    const request = pageRequest(pages);
    await expect(
      collectNativeTestReadinessReceipts(request, BUILD, ARTIFACT, {
        acknowledge: false,
        pageSize: 1,
      }),
    ).rejects.toThrow("readiness receipt readinessReadCount changed while paging");
  });

  it("rejects a finalized stream that omits worker phases", async () => {
    const omitted = omitUndefined({ ...receipt("1"), workerPhases: undefined });
    const page = response([omitted], "0", 1, [omitted]);
    const request = () => Promise.resolve(page);
    await expect(
      collectNativeTestReadinessReceipts(request, BUILD, ARTIFACT, {
        acknowledge: false,
        pageSize: 1,
      }),
    ).rejects.toThrow("worker phases are incomplete");
  });

  it("binds worker phase content into the stream hash", async () => {
    const all = [receipt("1"), receipt("2")];
    const workerPhases = workerPhasesFixture(at(all, 1));
    const changed = {
      ...receipt("2"),
      workerPhases: {
        ...workerPhases,
        applyMicros: 9,
        totalMicros: 44,
        dominantSubphase: "apply" as const,
        dominantMicros: 9,
      },
    };
    const pages: Record<string, NativeTestHelperResponse> = {
      "0": response([at(all, 0)], "0", 2, all),
      "1": response([changed], "1", 2, [at(all, 0), changed]),
    };
    const request = pageRequest(pages);
    await expect(
      collectNativeTestReadinessReceipts(request, BUILD, ARTIFACT, {
        acknowledge: false,
        pageSize: 1,
      }),
    ).rejects.toThrow("stream hash changed while paging");
  });
});
