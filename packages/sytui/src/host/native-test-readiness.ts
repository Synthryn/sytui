import { createHash } from "node:crypto";

import {
  NativeTestHelperError,
  SHA256,
  type NativeTestHelperResponse,
} from "./native-test-helper-provenance.ts";
import { isRecord } from "../runtime/guards.ts";

export const NATIVE_TEST_READINESS_SCHEMA = "sytui.native-test-readiness:0.4" as const;
const MAX_READINESS_PAGE = 256;

export interface NativeTestReadinessReceipt {
  readonly transaction: string;
  readonly readinessReadCount: number;
  readonly firstReadyEdgeCount: number;
  readonly firstReadyEdgeMicros: number | null;
  readonly workerReadyPublicationCount: number;
  readonly workerReadyPublicationMicros: number | null;
  readonly drainBatchCount: number;
  readonly drainEventCount: number;
  readonly drainDecodeCount: number;
  readonly workerPhases?: NativeTestWorkerCompletionPhases;
}

export type NativeTestFinalizedReadinessReceipt = NativeTestReadinessReceipt & {
  readonly workerPhases: NativeTestWorkerCompletionPhases;
};

export interface NativeTestWorkerCompletionPhases {
  readonly applyMicros: number;
  readonly styleMicros: number;
  readonly layoutMicros: number;
  readonly compositionMicros: number;
  readonly damageMicros: number;
  readonly outputMicros: number;
  readonly receiptMicros: number;
  readonly schedulingMicros: number;
  readonly totalMicros: number;
  readonly dominantSubphase:
    | "apply"
    | "style"
    | "layout"
    | "composition"
    | "damage"
    | "output"
    | "receipt"
    | "scheduling";
  readonly dominantMicros: number;
}

interface NativeTestReadinessCounters {
  readonly readinessReadCount: number;
  readonly firstReadyEdgeCount: number;
  readonly workerReadyPublicationCount: number;
  readonly drainBatchCount: number;
  readonly drainEventCount: number;
  readonly drainDecodeCount: number;
}

export interface NativeTestReadinessReceiptPage {
  readonly schema: typeof NATIVE_TEST_READINESS_SCHEMA;
  readonly artifactHash: string;
  readonly buildDigest: string;
  readonly receipts: readonly NativeTestReadinessReceipt[];
  readonly cursor: string;
  readonly count: number;
  readonly total: number;
  readonly hasMore: boolean;
  readonly nextCursor: string | null;
  readonly pageHash: string;
  readonly streamHash: string;
  readonly acknowledged: boolean;
  readonly acknowledgedCursor: string | null;
  readonly pageCounters: NativeTestReadinessCounters;
  readonly counters: NativeTestReadinessCounters;
}

export interface NativeTestReadinessStream {
  readonly schema: typeof NATIVE_TEST_READINESS_SCHEMA;
  readonly artifactHash: string;
  readonly buildDigest: string;
  readonly receipts: readonly NativeTestFinalizedReadinessReceipt[];
  readonly pageCount: number;
  readonly streamHash: string;
  readonly counters: NativeTestReadinessCounters;
}

export interface NativeTestReadinessOptions {
  readonly pageSize?: number;
  /** Drain pending native events/output without retaining capture state before paging. */
  readonly acknowledge?: boolean;
  /** Testing-only retry injection after a bounded acknowledgement batch. */
  readonly failAfterBatches?: number;
}

export type ReadinessRequest = (
  operation: string,
  payload: Readonly<Record<string, unknown>>,
) => Promise<NativeTestHelperResponse>;

/** Testing-only page collector for deterministic protocol fault campaigns. */
export function collectNativeTestReadinessReceipts(
  request: ReadinessRequest,
  expectedBuildDigest: string,
  expectedArtifactHash: string,
  options?: NativeTestReadinessOptions,
): Promise<NativeTestReadinessStream> {
  return collectReadinessReceipts(request, expectedBuildDigest, expectedArtifactHash, options);
}

interface ReadinessAccumulator {
  readonly receipts: NativeTestReadinessReceipt[];
  readonly seenTransactions: Set<string>;
  previousTransaction: string | undefined;
  total: number | undefined;
  streamHash: string | undefined;
  streamCounters: NativeTestReadinessCounters | undefined;
  counters: NativeTestReadinessCounters | undefined;
  pageCount: number;
}

async function collectReadinessReceipts(
  request: ReadinessRequest,
  expectedBuildDigest: string,
  expectedArtifactHash: string,
  options: NativeTestReadinessOptions | undefined,
): Promise<NativeTestReadinessStream> {
  const pageSize = options?.pageSize ?? MAX_READINESS_PAGE;
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > MAX_READINESS_PAGE) {
    throw new NativeTestHelperError(
      `readiness receipt page size must be an integer between 1 and ${String(MAX_READINESS_PAGE)}`,
    );
  }
  const state: ReadinessAccumulator = {
    receipts: [],
    seenTransactions: new Set<string>(),
    previousTransaction: undefined,
    total: undefined,
    streamHash: undefined,
    streamCounters: undefined,
    counters: undefined,
    pageCount: 0,
  };
  let cursor = "0";
  const acknowledge = options?.acknowledge ?? true;
  if (acknowledge) {
    return collectRetiredReadinessReceipts(
      request,
      pageSize,
      expectedBuildDigest,
      expectedArtifactHash,
      state,
      options?.failAfterBatches,
    );
  }
  for (;;) {
    const page = await requestReadinessReceiptPage(
      request,
      pageSize,
      cursor,
      false,
      expectedBuildDigest,
      expectedArtifactHash,
    );
    consumeReadinessReceiptPage(page, cursor, state);
    const nextCursor = readinessNextCursor(page, cursor);
    if (nextCursor === null) break;
    cursor = nextCursor;
  }
  const expectedTotal = state.total ?? 0;
  if (state.receipts.length !== expectedTotal) {
    throw new NativeTestHelperError(
      `readiness receipt stream ended after ${String(state.receipts.length)} of ${String(expectedTotal)} receipts`,
    );
  }
  assertFinalizedWorkerPhases(state.receipts);
  const aggregateHash = hashReadinessStructure(state.receipts);
  if (state.streamHash === undefined || state.streamHash !== aggregateHash) {
    throw new NativeTestHelperError("readiness receipt stream hash does not match its receipts");
  }
  const aggregateCounters = sumReadinessCounters(state.receipts);
  if (state.counters === undefined) state.counters = aggregateCounters;
  assertReadinessCountersEqual(state.counters, aggregateCounters);
  return Object.freeze({
    schema: NATIVE_TEST_READINESS_SCHEMA,
    artifactHash: expectedArtifactHash,
    buildDigest: expectedBuildDigest,
    receipts: Object.freeze(state.receipts),
    pageCount: state.pageCount,
    streamHash: state.streamHash,
    counters: Object.freeze(state.counters),
  });
}

async function collectRetiredReadinessReceipts(
  request: ReadinessRequest,
  pageSize: number,
  expectedBuildDigest: string,
  expectedArtifactHash: string,
  state: ReadinessAccumulator,
  failAfterBatches: number | undefined,
): Promise<NativeTestReadinessStream> {
  for (;;) {
    const page = await requestReadinessReceiptPage(
      request,
      pageSize,
      "0",
      false,
      expectedBuildDigest,
      expectedArtifactHash,
    );
    assertReadinessPageCounters(page);
    if (page.total === 0) break;
    const ack = await acknowledgeReadinessPage(
      request,
      page,
      expectedBuildDigest,
      expectedArtifactHash,
      failAfterBatches,
    );
    assertReadinessAcknowledgement(page, ack);
    if (ack.receipts.length !== page.receipts.length) {
      throw new NativeTestHelperError("readiness receipt acknowledgement count changed");
    }
    for (const [index, receipt] of ack.receipts.entries()) {
      if (receipt.transaction !== page.receipts[index]?.transaction) {
        throw new NativeTestHelperError("readiness receipt acknowledgement order changed");
      }
    }
    assertReadinessPageCounters(ack);
    if (
      ack.receipts.some(
        (receipt) =>
          receipt.workerReadyPublicationCount !== 1 ||
          receipt.drainEventCount !== 1 ||
          receipt.drainDecodeCount !== 1 ||
          receipt.workerPhases === undefined,
      )
    ) {
      throw new NativeTestHelperError(
        "readiness receipt acknowledgement event evidence is not exact",
      );
    }
    appendReadinessReceipts(ack.receipts, state);
    state.pageCount += 1;
  }
  return finalizeReadinessReceipts(state, expectedBuildDigest, expectedArtifactHash);
}

async function acknowledgeReadinessPage(
  request: ReadinessRequest,
  page: NativeTestReadinessReceiptPage,
  expectedBuildDigest: string,
  expectedArtifactHash: string,
  failAfterBatches: number | undefined,
): Promise<NativeTestReadinessReceiptPage> {
  if (page.cursor !== "0") {
    throw new NativeTestHelperError("readiness receipt acknowledgement must start at cursor 0");
  }
  const acknowledgedCursor = String(page.count);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const response = await request("evidence.receipt", {
      acknowledge: {
        cursor: acknowledgedCursor,
        pageHash: page.pageHash,
        streamHash: page.streamHash,
        ...(attempt === 0 && failAfterBatches !== undefined ? { failAfterBatches } : {}),
      },
      maximum: page.count,
      cursor: "0",
    });
    if (response.ok) {
      return parseReadinessReceiptPage(response.result, expectedBuildDigest, expectedArtifactHash);
    }
    const message = responseError(response);
    if (attempt === 0 && message.includes("retry the same acknowledgement")) continue;
    throw new NativeTestHelperError(`readiness receipt acknowledgement interrupted (${message})`);
  }
  throw new NativeTestHelperError("readiness receipt acknowledgement did not complete");
}

function assertReadinessAcknowledgement(
  page: NativeTestReadinessReceiptPage,
  acknowledgement: NativeTestReadinessReceiptPage,
): void {
  if (!acknowledgement.acknowledged) {
    throw new NativeTestHelperError("readiness receipt acknowledgement was not committed");
  }
  if (acknowledgement.acknowledgedCursor !== String(page.count)) {
    throw new NativeTestHelperError("readiness receipt acknowledgement range changed");
  }
  if (
    acknowledgement.cursor !== "0" ||
    acknowledgement.total !== page.count ||
    acknowledgement.hasMore ||
    acknowledgement.nextCursor !== null
  ) {
    throw new NativeTestHelperError("readiness receipt acknowledgement page range is invalid");
  }
  if (acknowledgement.streamHash !== page.streamHash) {
    throw new NativeTestHelperError("readiness receipt acknowledgement stream changed");
  }
}

function appendReadinessReceipts(
  receipts: readonly NativeTestReadinessReceipt[],
  state: ReadinessAccumulator,
): void {
  for (const receipt of receipts) {
    if (state.seenTransactions.has(receipt.transaction)) {
      throw new NativeTestHelperError(
        `readiness receipt stream contains duplicate transaction ${receipt.transaction}`,
      );
    }
    if (
      state.previousTransaction !== undefined &&
      compareTransactions(state.previousTransaction, receipt.transaction) >= 0
    ) {
      throw new NativeTestHelperError(
        `readiness receipt stream transaction order is invalid at ${receipt.transaction}`,
      );
    }
    state.seenTransactions.add(receipt.transaction);
    state.previousTransaction = receipt.transaction;
    state.receipts.push(receipt);
  }
}

function assertReadinessPageCounters(page: NativeTestReadinessReceiptPage): void {
  assertReadinessCountersEqual(page.pageCounters, sumReadinessCounters(page.receipts));
}

function finalizeReadinessReceipts(
  state: ReadinessAccumulator,
  expectedBuildDigest: string,
  expectedArtifactHash: string,
): NativeTestReadinessStream {
  assertFinalizedWorkerPhases(state.receipts);
  const streamHash = hashReadinessStructure(state.receipts);
  const counters = sumReadinessCounters(state.receipts);
  return Object.freeze({
    schema: NATIVE_TEST_READINESS_SCHEMA,
    artifactHash: expectedArtifactHash,
    buildDigest: expectedBuildDigest,
    receipts: Object.freeze(state.receipts),
    pageCount: state.pageCount,
    streamHash,
    counters: Object.freeze(counters),
  });
}

function assertFinalizedWorkerPhases(
  receipts: readonly NativeTestReadinessReceipt[],
): asserts receipts is readonly NativeTestFinalizedReadinessReceipt[] {
  if (receipts.some((receipt) => receipt.workerPhases === undefined)) {
    throw new NativeTestHelperError("readiness receipt worker phases are incomplete");
  }
}

async function requestReadinessReceiptPage(
  request: ReadinessRequest,
  pageSize: number,
  cursor: string,
  acknowledge: boolean,
  expectedBuildDigest: string,
  expectedArtifactHash: string,
): Promise<NativeTestReadinessReceiptPage> {
  let response: NativeTestHelperResponse;
  try {
    response = await request("evidence.receipt", {
      maximum: pageSize,
      cursor,
      ...(acknowledge ? { acknowledge: true } : {}),
    });
  } catch (cause: unknown) {
    throw new NativeTestHelperError(
      `readiness receipt stream interrupted at cursor ${cursor} (${errorMessage(cause)})`,
    );
  }
  if (!response.ok) {
    throw new NativeTestHelperError(
      `readiness receipt stream interrupted at cursor ${cursor} (${responseError(response)})`,
    );
  }
  const page = parseReadinessReceiptPage(
    response.result,
    expectedBuildDigest,
    expectedArtifactHash,
  );
  if (page.cursor !== cursor) {
    throw new NativeTestHelperError(
      `readiness receipt stream missing page at cursor ${cursor} (received ${page.cursor})`,
    );
  }
  if (page.count !== page.receipts.length) {
    throw new NativeTestHelperError(
      `readiness receipt stream page ${cursor} count does not match its receipts`,
    );
  }
  return page;
}

function consumeReadinessReceiptPage(
  page: NativeTestReadinessReceiptPage,
  cursor: string,
  state: ReadinessAccumulator,
): void {
  if (page.acknowledged) {
    throw new NativeTestHelperError("unexpected acknowledged readiness page");
  }
  assertReadinessPageCounters(page);
  if (state.total !== undefined && state.total !== page.total) {
    throw new NativeTestHelperError("readiness receipt stream total changed while paging");
  }
  if (state.streamHash !== undefined && state.streamHash !== page.streamHash) {
    throw new NativeTestHelperError("readiness receipt stream hash changed while paging");
  }
  if (state.streamCounters === undefined) state.streamCounters = page.counters;
  else assertReadinessCountersEqual(state.streamCounters, page.counters);
  state.total = page.total;
  state.streamHash = page.streamHash;
  state.counters = state.streamCounters;
  appendReadinessReceipts(page.receipts, state);
  state.pageCount += 1;
  if (!page.hasMore && page.nextCursor !== null) {
    throw new NativeTestHelperError(
      `readiness receipt stream final page ${cursor} unexpectedly has a next cursor`,
    );
  }
}

function readinessNextCursor(page: NativeTestReadinessReceiptPage, cursor: string): string | null {
  if (!page.hasMore) return null;
  if (page.nextCursor === null || page.nextCursor === cursor) {
    throw new NativeTestHelperError(
      `readiness receipt stream page ${cursor} did not advance its cursor`,
    );
  }
  const next = parseCursor(page.nextCursor);
  const current = parseCursor(cursor);
  if (next <= current || next !== current + page.count) {
    throw new NativeTestHelperError(
      `readiness receipt stream missing page between cursors ${cursor} and ${page.nextCursor}`,
    );
  }
  return page.nextCursor;
}

function parseReadinessReceiptPage(
  value: unknown,
  expectedBuildDigest: string,
  expectedArtifactHash: string,
): NativeTestReadinessReceiptPage {
  if (!isRecord(value) || value.schema !== NATIVE_TEST_READINESS_SCHEMA) {
    throw new NativeTestHelperError("readiness receipt page schema is invalid");
  }
  if (value.artifactHash !== expectedArtifactHash || !SHA256.test(expectedArtifactHash)) {
    throw new NativeTestHelperError("readiness receipt page artifact hash is inconsistent");
  }
  if (value.buildDigest !== expectedBuildDigest || !SHA256.test(expectedBuildDigest)) {
    throw new NativeTestHelperError("readiness receipt page build digest is inconsistent");
  }
  if (!Array.isArray(value.receipts) || !isRecord(value.page)) {
    throw new NativeTestHelperError("readiness receipt page is malformed");
  }
  const page = value.page;
  const cursor = requiredCursor(page.cursor, "cursor");
  const count = requiredCount(page.count, "page count");
  const total = requiredCount(page.total, "stream count");
  const hasMore = page.hasMore;
  if (typeof hasMore !== "boolean") {
    throw new NativeTestHelperError("readiness receipt page continuation flag is invalid");
  }
  const nextCursor =
    page.nextCursor === null ? null : requiredCursor(page.nextCursor, "next cursor");
  const pageHash = requiredHash(page.pageHash, "page hash");
  const streamHash = requiredHash(page.streamHash, "stream hash");
  if (value.acknowledged !== undefined && typeof value.acknowledged !== "boolean") {
    throw new NativeTestHelperError("readiness receipt acknowledgement flag is invalid");
  }
  const acknowledged = value.acknowledged === true;
  const acknowledgedCursor =
    value.acknowledgedCursor === undefined || value.acknowledgedCursor === null
      ? null
      : requiredCursor(value.acknowledgedCursor, "acknowledged cursor");
  if (acknowledged !== (acknowledgedCursor !== null)) {
    throw new NativeTestHelperError("readiness receipt acknowledgement metadata is inconsistent");
  }
  const pageCounters = parseReadinessCounters(page.pageCounters);
  const counters = parseReadinessCounters(page.counters);
  const receipts = value.receipts.map(parseReadinessReceipt);
  if (count !== receipts.length || count > MAX_READINESS_PAGE || count > total) {
    throw new NativeTestHelperError("readiness receipt page count is invalid");
  }
  if (hasMore !== (nextCursor !== null)) {
    throw new NativeTestHelperError("readiness receipt page continuation is inconsistent");
  }
  if (nextCursor !== null && parseCursor(nextCursor) !== parseCursor(cursor) + count) {
    throw new NativeTestHelperError("readiness receipt page next cursor is not contiguous");
  }
  if (hashReadinessStructure(receipts) !== pageHash) {
    throw new NativeTestHelperError(`readiness receipt page ${cursor} hash is invalid`);
  }
  return Object.freeze({
    schema: NATIVE_TEST_READINESS_SCHEMA,
    artifactHash: expectedArtifactHash,
    buildDigest: expectedBuildDigest,
    receipts: Object.freeze(receipts),
    cursor,
    count,
    total,
    hasMore,
    nextCursor,
    pageHash,
    streamHash,
    acknowledged,
    acknowledgedCursor,
    pageCounters: Object.freeze(pageCounters),
    counters: Object.freeze(counters),
  });
}

function parseReadinessReceipt(value: unknown): NativeTestReadinessReceipt {
  if (!isRecord(value) || typeof value.transaction !== "string") {
    throw new NativeTestHelperError("readiness receipt is malformed");
  }
  const transaction = value.transaction;
  if (!/^(?:0|[1-9][0-9]*)$/u.test(transaction)) {
    throw new NativeTestHelperError("readiness receipt transaction is not canonical");
  }
  const firstReadyEdgeMicros =
    value.firstReadyEdgeMicros === null
      ? null
      : requiredCount(value.firstReadyEdgeMicros, "first-ready edge latency");
  const workerReadyPublicationMicros =
    value.workerReadyPublicationMicros === null
      ? null
      : requiredCount(value.workerReadyPublicationMicros, "worker-ready publication latency");
  const workerPhases = parseWorkerCompletionPhases(value.workerPhases);
  const receipt = {
    drainBatchCount: requiredCount(value.drainBatchCount, "drain batch count"),
    drainDecodeCount: requiredCount(value.drainDecodeCount, "drain decode count"),
    drainEventCount: requiredCount(value.drainEventCount, "drain event count"),
    firstReadyEdgeCount: requiredCount(value.firstReadyEdgeCount, "first-ready edge count"),
    firstReadyEdgeMicros,
    workerReadyPublicationCount: requiredCount(
      value.workerReadyPublicationCount,
      "worker-ready publication count",
    ),
    workerReadyPublicationMicros,
    readinessReadCount: requiredCount(value.readinessReadCount, "readiness read count"),
    transaction,
    ...(workerPhases === undefined ? {} : { workerPhases }),
  };
  if (receipt.firstReadyEdgeCount !== Number(receipt.firstReadyEdgeMicros !== null)) {
    throw new NativeTestHelperError(
      `readiness receipt ${transaction} first-ready edge accounting is inconsistent`,
    );
  }
  if (
    receipt.workerReadyPublicationCount !== Number(receipt.workerReadyPublicationMicros !== null)
  ) {
    throw new NativeTestHelperError(
      `readiness receipt ${transaction} worker-ready publication accounting is inconsistent`,
    );
  }
  if (receipt.drainDecodeCount !== receipt.drainEventCount) {
    throw new NativeTestHelperError(
      `readiness receipt ${transaction} drain accounting is inconsistent`,
    );
  }
  return Object.freeze(receipt);
}

function parseWorkerCompletionPhases(value: unknown): NativeTestWorkerCompletionPhases | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isRecord(value)) {
    throw new NativeTestHelperError("readiness worker phases are malformed");
  }
  const dominantSubphases = [
    "apply",
    "style",
    "layout",
    "composition",
    "damage",
    "output",
    "receipt",
    "scheduling",
  ] as const;
  const dominantSubphase = dominantSubphases.find(
    (candidate) => candidate === value.dominantSubphase,
  );
  if (dominantSubphase === undefined) {
    throw new NativeTestHelperError("readiness dominant worker phase is invalid");
  }
  const phases = {
    applyMicros: requiredCount(value.applyMicros, "apply duration"),
    styleMicros: requiredCount(value.styleMicros, "style duration"),
    layoutMicros: requiredCount(value.layoutMicros, "layout duration"),
    compositionMicros: requiredCount(value.compositionMicros, "composition duration"),
    damageMicros: requiredCount(value.damageMicros, "damage duration"),
    outputMicros: requiredCount(value.outputMicros, "output duration"),
    receiptMicros: requiredCount(value.receiptMicros, "receipt duration"),
    schedulingMicros: requiredCount(value.schedulingMicros, "scheduling duration"),
    totalMicros: requiredCount(value.totalMicros, "worker completion total duration"),
    dominantSubphase,
    dominantMicros: requiredCount(value.dominantMicros, "dominant worker phase duration"),
  };
  const total =
    phases.applyMicros +
    phases.styleMicros +
    phases.layoutMicros +
    phases.compositionMicros +
    phases.damageMicros +
    phases.outputMicros +
    phases.receiptMicros +
    phases.schedulingMicros;
  if (total !== phases.totalMicros) {
    throw new NativeTestHelperError("readiness worker phase total is inconsistent");
  }
  const candidates = [
    ["apply", phases.applyMicros],
    ["style", phases.styleMicros],
    ["layout", phases.layoutMicros],
    ["composition", phases.compositionMicros],
    ["damage", phases.damageMicros],
    ["output", phases.outputMicros],
    ["receipt", phases.receiptMicros],
    ["scheduling", phases.schedulingMicros],
  ] as const;
  const dominant = candidates.reduce((current, candidate) =>
    candidate[1] > current[1] ? candidate : current,
  );
  if (phases.dominantSubphase !== dominant[0] || phases.dominantMicros !== dominant[1]) {
    throw new NativeTestHelperError("readiness worker dominant phase is inconsistent");
  }
  return Object.freeze(phases);
}

function parseReadinessCounters(value: unknown): NativeTestReadinessCounters {
  if (!isRecord(value)) throw new NativeTestHelperError("readiness receipt counters are malformed");
  return Object.freeze({
    readinessReadCount: requiredCount(value.readinessReadCount, "readiness read total"),
    firstReadyEdgeCount: requiredCount(value.firstReadyEdgeCount, "first-ready edge total"),
    workerReadyPublicationCount: requiredCount(
      value.workerReadyPublicationCount,
      "worker-ready publication total",
    ),
    drainBatchCount: requiredCount(value.drainBatchCount, "drain batch total"),
    drainEventCount: requiredCount(value.drainEventCount, "drain event total"),
    drainDecodeCount: requiredCount(value.drainDecodeCount, "drain decode total"),
  });
}

function sumReadinessCounters(
  receipts: readonly NativeTestReadinessReceipt[],
): NativeTestReadinessCounters {
  return Object.freeze({
    readinessReadCount: receipts.reduce((total, receipt) => total + receipt.readinessReadCount, 0),
    firstReadyEdgeCount: receipts.reduce(
      (total, receipt) => total + receipt.firstReadyEdgeCount,
      0,
    ),
    workerReadyPublicationCount: receipts.reduce(
      (total, receipt) => total + receipt.workerReadyPublicationCount,
      0,
    ),
    drainBatchCount: receipts.reduce((total, receipt) => total + receipt.drainBatchCount, 0),
    drainEventCount: receipts.reduce((total, receipt) => total + receipt.drainEventCount, 0),
    drainDecodeCount: receipts.reduce((total, receipt) => total + receipt.drainDecodeCount, 0),
  });
}

function assertReadinessCountersEqual(
  left: NativeTestReadinessCounters,
  right: NativeTestReadinessCounters,
): void {
  for (const key of [
    "readinessReadCount",
    "firstReadyEdgeCount",
    "workerReadyPublicationCount",
    "drainBatchCount",
    "drainEventCount",
    "drainDecodeCount",
  ] as const) {
    if (left[key] !== right[key]) {
      throw new NativeTestHelperError(`readiness receipt ${key} changed while paging`);
    }
  }
}

function requiredCount(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new NativeTestHelperError(`readiness receipt ${label} is invalid`);
  }
  return value;
}

function requiredCursor(value: unknown, label: string): string {
  if (typeof value !== "string" || !/^(?:0|[1-9][0-9]*)$/u.test(value)) {
    throw new NativeTestHelperError(`readiness receipt ${label} is invalid`);
  }
  parseCursor(value);
  return value;
}

function parseCursor(value: string): number {
  const cursor = Number(value);
  if (!Number.isSafeInteger(cursor) || cursor < 0) {
    throw new NativeTestHelperError("readiness receipt cursor exceeds the safe integer bound");
  }
  return cursor;
}

function requiredHash(value: unknown, label: string): string {
  if (typeof value !== "string" || !SHA256.test(value)) {
    throw new NativeTestHelperError(`readiness receipt ${label} is invalid`);
  }
  return value;
}

function hashJson(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function hashReadinessStructure(receipts: readonly NativeTestReadinessReceipt[]): string {
  // Polling counts and both latency intervals remain per-receipt evidence, not stream identity.
  return hashJson(
    receipts.map((receipt) => [
      receipt.transaction,
      receipt.drainBatchCount,
      receipt.drainEventCount,
      receipt.drainDecodeCount,
      receipt.workerPhases === undefined
        ? null
        : [
            receipt.workerPhases.applyMicros,
            receipt.workerPhases.styleMicros,
            receipt.workerPhases.layoutMicros,
            receipt.workerPhases.compositionMicros,
            receipt.workerPhases.damageMicros,
            receipt.workerPhases.outputMicros,
            receipt.workerPhases.receiptMicros,
            receipt.workerPhases.schedulingMicros,
            receipt.workerPhases.totalMicros,
            receipt.workerPhases.dominantSubphase,
            receipt.workerPhases.dominantMicros,
          ],
    ]),
  );
}

function compareTransactions(left: string, right: string): number {
  const leftValue = BigInt(left);
  const rightValue = BigInt(right);
  return leftValue < rightValue ? -1 : leftValue > rightValue ? 1 : 0;
}

function responseError(response: NativeTestHelperResponse): string {
  const message = response.error?.message;
  return typeof message === "string" ? message : "helper request failed";
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : "request failed";
}
