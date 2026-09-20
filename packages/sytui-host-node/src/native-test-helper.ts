import { createHash } from "node:crypto";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { dirname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";

import {
  assertRegularFile,
  digest,
  HELPER_PROTOCOL_REVISION,
  isRecord,
  isResponse,
  NativeTestHelperError,
  readProvenance,
  realpath,
  SHA256,
  validateHandshake,
  type NativeTestHelperResponse,
} from "./native-test-helper-provenance.ts";

export type { NativeTestHelperResponse } from "./native-test-helper-provenance.ts";

const PACKAGE_ROOT = resolvePath(dirname(fileURLToPath(import.meta.url)), "..");
const REPOSITORY_ROOT = resolvePath(PACKAGE_ROOT, "../..");
const PROFILE = process.env.SYTUI_NATIVE_TEST_PROFILE === "release" ? "release" : "debug";
const TARGET = process.env.CARGO_BUILD_TARGET?.trim();
const TARGET_ROOT = resolvePath(REPOSITORY_ROOT, process.env.CARGO_TARGET_DIR?.trim() || "target");
const EXECUTABLE = process.platform === "win32" ? "sytui-native-test.exe" : "sytui-native-test";
const DEFAULT_ARTIFACT = join(
  TARGET_ROOT,
  ...(TARGET === undefined ? [] : [TARGET]),
  PROFILE,
  EXECUTABLE,
);
const MAX_HANDSHAKE_BYTES = 64 * 1024;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_STDERR_BYTES = 64 * 1024;
const MAX_ARTIFACT_BYTES = 128 * 1024 * 1024;
const MAX_PROVENANCE_BYTES = 64 * 1024;
const MAX_REQUESTS = 1_000_000;
export const NATIVE_TEST_READINESS_SCHEMA = "sytui.native-test-readiness:0.2" as const;
const MAX_READINESS_PAGE = 256;
const ENVELOPE_FIELDS = new Set([
  "requestId",
  "request_id",
  "op",
  "operation",
  "protocol",
  "protocolRevision",
  "protocol_revision",
  "buildDigest",
  "build_digest",
  "sessionId",
  "session_id",
]);

export interface NativeTestReadinessReceipt {
  readonly transaction: string;
  readonly readinessReadCount: number;
  readonly firstReadyEdgeCount: number;
  readonly firstReadyEdgeMicros: number | null;
  readonly drainBatchCount: number;
  readonly drainEventCount: number;
  readonly drainDecodeCount: number;
}

export interface NativeTestReadinessCounters {
  readonly readinessReadCount: number;
  readonly firstReadyEdgeCount: number;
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
  readonly receipts: readonly NativeTestReadinessReceipt[];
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

export interface NativeTestHelper {
  readonly buildDigest: string;
  readonly artifactHash: string;
  readonly sessionId: string | undefined;
  request(
    operation: string,
    payload?: Readonly<Record<string, unknown>>,
  ): Promise<NativeTestHelperResponse>;
  readinessReceipts(options?: NativeTestReadinessOptions): Promise<NativeTestReadinessStream>;
  send(envelope: unknown): Promise<NativeTestHelperResponse>;
  close(): Promise<void>;
}

export { NativeTestHelperError } from "./native-test-helper-provenance.ts";

/** Start the one canonical, build-attested helper without loading a test addon. */
export async function createNativeTestHelper(): Promise<NativeTestHelper> {
  assertRegularFile(DEFAULT_ARTIFACT, "native test helper", MAX_ARTIFACT_BYTES);
  const artifact = realpath(DEFAULT_ARTIFACT, "native test helper");
  const provenancePath = `${artifact}.provenance.json`;
  assertRegularFile(provenancePath, "native test helper provenance", MAX_PROVENANCE_BYTES);
  const provenance = readProvenance(provenancePath, TARGET, PROFILE);
  if (provenance.artifact !== artifact || provenance.profile !== PROFILE) {
    throw new NativeTestHelperError("helper provenance does not name the canonical artifact");
  }
  const metadata = statSync(artifact);
  if (!metadata.isFile() || metadata.size !== provenance.bytes) {
    throw new NativeTestHelperError("helper artifact size does not match provenance");
  }
  const bytes = readFileSync(artifact);
  if (digest(bytes) !== provenance.sha256) {
    throw new NativeTestHelperError("helper artifact digest does not match provenance");
  }
  const transport = new HelperTransport(artifact);
  try {
    const handshake = await transport.readHandshake();
    validateHandshake(handshake, provenance, MAX_RESPONSE_BYTES);
    return transport.bind(provenance.buildDigest, provenance.sha256);
  } catch (cause: unknown) {
    await transport.close();
    if (cause instanceof NativeTestHelperError) throw cause;
    throw new NativeTestHelperError(
      `helper startup failed (${cause instanceof Error ? cause.message : "unknown error"})`,
    );
  }
}

/** Testing-only page collector for deterministic protocol fault campaigns. */
export function collectNativeTestReadinessReceipts(
  request: ReadinessRequest,
  expectedBuildDigest: string,
  expectedArtifactHash: string,
  options?: NativeTestReadinessOptions,
): Promise<NativeTestReadinessStream> {
  return collectReadinessReceipts(request, expectedBuildDigest, expectedArtifactHash, options);
}

class HelperTransport {
  readonly #child: ChildProcessWithoutNullStreams;
  readonly #iterator: AsyncIterator<Uint8Array>;
  #buffer = Buffer.alloc(0);
  #busy = false;
  #closed = false;
  #nextRequest = 1;
  #sessionId: string | undefined;
  #stderr = "";

  constructor(artifact: string) {
    this.#child = spawn(artifact, [], { cwd: REPOSITORY_ROOT, stdio: ["pipe", "pipe", "pipe"] });
    this.#iterator = this.#child.stdout[Symbol.asyncIterator]();
    this.#child.stderr.setEncoding("utf8");
    this.#child.stderr.on("data", (chunk: string) => {
      if (this.#stderr.length < MAX_STDERR_BYTES) {
        this.#stderr += chunk.slice(0, MAX_STDERR_BYTES - this.#stderr.length);
      }
    });
  }

  async readHandshake(): Promise<Readonly<Record<string, unknown>>> {
    const value = await this.#readJson(MAX_HANDSHAKE_BYTES);
    if (!isRecord(value)) throw new NativeTestHelperError("helper handshake is not an object");
    return value;
  }

  bind(buildDigest: string, artifactHash: string): NativeTestHelper {
    const sessionId = (): string | undefined => this.#sessionId;
    const request = (
      operation: string,
      payload: Readonly<Record<string, unknown>> = {},
    ): Promise<NativeTestHelperResponse> => {
      if (typeof operation !== "string" || operation.length === 0 || operation.length > 64) {
        return Promise.reject(new NativeTestHelperError("helper operation is invalid"));
      }
      if (Object.keys(payload).some((key) => ENVELOPE_FIELDS.has(key))) {
        return Promise.reject(
          new NativeTestHelperError("helper payload contains an envelope field"),
        );
      }
      if (this.#nextRequest > MAX_REQUESTS) {
        return Promise.reject(new NativeTestHelperError("helper request budget is exhausted"));
      }
      const requestId = String(this.#nextRequest++);
      const operationResponse = this.send({
        ...payload,
        requestId,
        op: operation,
        protocol: "sytui-native-test",
        protocolRevision: HELPER_PROTOCOL_REVISION,
        buildDigest,
        ...(this.#sessionId === undefined
          ? {}
          : { sessionId: this.#sessionId, sessionGeneration: this.#sessionId }),
      });
      return operationResponse.then((response) => {
        if (response.requestId !== undefined && response.requestId !== requestId) {
          throw new NativeTestHelperError("helper response request ID does not match");
        }
        return response;
      });
    };
    const readinessReceipts = (
      options?: NativeTestReadinessOptions,
    ): Promise<NativeTestReadinessStream> =>
      collectReadinessReceipts(request, buildDigest, artifactHash, options);
    return Object.freeze({
      buildDigest,
      artifactHash,
      get sessionId(): string | undefined {
        return sessionId();
      },
      request,
      readinessReceipts,
      send: (envelope: unknown): Promise<NativeTestHelperResponse> => this.send(envelope),
      close: (): Promise<void> => this.close(),
    });
  }

  async send(envelope: unknown): Promise<NativeTestHelperResponse> {
    if (this.#closed) throw new NativeTestHelperError("helper is closed");
    if (this.#busy) throw new NativeTestHelperError("helper already has an active request");
    let line: string;
    try {
      line = `${JSON.stringify(envelope)}\n`;
    } catch (cause: unknown) {
      throw new NativeTestHelperError(
        `helper request is not JSON (${cause instanceof Error ? cause.message : "encode failed"})`,
      );
    }
    if (Buffer.byteLength(line) > 1024 * 1024) {
      throw new NativeTestHelperError("helper request exceeds its byte limit");
    }
    this.#busy = true;
    try {
      await write(this.#child, line);
      const value = await this.#readJson(MAX_RESPONSE_BYTES);
      if (!isResponse(value)) throw new NativeTestHelperError("helper response is malformed");
      const result = value.result;
      if (value.ok && isRecord(result)) {
        const sessionId = result.sessionId;
        if (typeof sessionId === "string") this.#sessionId = sessionId;
        if (result.disposed === true) this.#sessionId = undefined;
      }
      return value;
    } finally {
      this.#busy = false;
    }
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#child.stdin.end();
    if (this.#child.exitCode !== null) return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#child.kill();
        reject(new NativeTestHelperError("helper did not exit after stdin closed"));
      }, 5_000);
      timer.unref();
      this.#child.once("exit", (code, signal) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else {
          reject(
            new NativeTestHelperError(
              `helper exited with ${String(code ?? signal)}${this.#stderr === "" ? "" : `: ${this.#stderr.trim()}`}`,
            ),
          );
        }
      });
      this.#child.once("error", (cause) => {
        clearTimeout(timer);
        reject(
          new NativeTestHelperError(
            `helper process failed (${cause instanceof Error ? cause.message : "unknown error"})`,
          ),
        );
      });
    });
  }

  async #readJson(maximum: number): Promise<unknown> {
    for (;;) {
      const newline = this.#buffer.indexOf(0x0a);
      if (newline !== -1) {
        if (newline > maximum) throw new NativeTestHelperError("helper response exceeds its bound");
        const line = this.#buffer.subarray(0, newline);
        this.#buffer = this.#buffer.subarray(newline + 1);
        try {
          return JSON.parse(line.toString("utf8")) as unknown;
        } catch (cause: unknown) {
          throw new NativeTestHelperError(
            `helper response is invalid JSON (${cause instanceof Error ? cause.message : "parse failed"})`,
          );
        }
      }
      if (this.#buffer.byteLength > maximum) {
        throw new NativeTestHelperError("helper response exceeds its bound");
      }
      const chunk = await this.#iterator.next();
      if (chunk.done) {
        throw new NativeTestHelperError(
          `helper closed before responding${this.#stderr === "" ? "" : `: ${this.#stderr.trim()}`}`,
        );
      }
      this.#buffer = Buffer.concat([this.#buffer, Buffer.from(chunk.value)]);
    }
  }
}

type ReadinessRequest = NativeTestHelper["request"];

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
      acknowledge && cursor === "0",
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
    if (!ack.acknowledged || ack.acknowledgedCursor !== String(page.count)) {
      throw new NativeTestHelperError("readiness receipt acknowledgement was not committed");
    }
    if (ack.receipts.length !== page.receipts.length) {
      throw new NativeTestHelperError("readiness receipt acknowledgement count changed");
    }
    for (const [index, receipt] of ack.receipts.entries()) {
      if (receipt.transaction !== page.receipts[index]?.transaction) {
        throw new NativeTestHelperError("readiness receipt acknowledgement order changed");
      }
    }
    assertReadinessPageCounters(ack);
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
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const response = await request("evidence.receipt", {
      acknowledge: {
        cursor: String(page.count),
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
  const acknowledged = value.acknowledged === true;
  const acknowledgedCursor =
    value.acknowledgedCursor === undefined || value.acknowledgedCursor === null
      ? null
      : requiredCursor(value.acknowledgedCursor, "acknowledged cursor");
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
  const receipt = {
    drainBatchCount: requiredCount(value.drainBatchCount, "drain batch count"),
    drainDecodeCount: requiredCount(value.drainDecodeCount, "drain decode count"),
    drainEventCount: requiredCount(value.drainEventCount, "drain event count"),
    firstReadyEdgeCount: requiredCount(value.firstReadyEdgeCount, "first-ready edge count"),
    firstReadyEdgeMicros,
    readinessReadCount: requiredCount(value.readinessReadCount, "readiness read count"),
    transaction,
  };
  if (receipt.firstReadyEdgeCount !== Number(receipt.firstReadyEdgeMicros !== null)) {
    throw new NativeTestHelperError(
      `readiness receipt ${transaction} first-ready edge accounting is inconsistent`,
    );
  }
  if (receipt.drainDecodeCount !== receipt.drainEventCount) {
    throw new NativeTestHelperError(
      `readiness receipt ${transaction} drain accounting is inconsistent`,
    );
  }
  return Object.freeze(receipt);
}

function parseReadinessCounters(value: unknown): NativeTestReadinessCounters {
  if (!isRecord(value)) throw new NativeTestHelperError("readiness receipt counters are malformed");
  return Object.freeze({
    readinessReadCount: requiredCount(value.readinessReadCount, "readiness read total"),
    firstReadyEdgeCount: requiredCount(value.firstReadyEdgeCount, "first-ready edge total"),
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
  // Polling counts and edge latency remain per-receipt evidence, not stream identity.
  return hashJson(
    receipts.map((receipt) => ({
      drainBatchCount: receipt.drainBatchCount,
      drainDecodeCount: receipt.drainDecodeCount,
      drainEventCount: receipt.drainEventCount,
      transaction: receipt.transaction,
    })),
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

function write(child: ChildProcessWithoutNullStreams, line: string): Promise<void> {
  return new Promise((resolve, reject) => {
    child.stdin.write(line, "utf8", (cause) => {
      if (cause === null || cause === undefined) resolve();
      else reject(new NativeTestHelperError(`helper request write failed (${cause.message})`));
    });
  });
}
