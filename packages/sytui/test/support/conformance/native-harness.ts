import {
  createNativeSession,
  disposeNativeSessionWithRetry,
  decodeSemanticEventBatch,
  type NativeAppliedCommit,
  type NativeCommitAcknowledgement,
  type NativeCommitContext,
  type NativeInputAdmission,
  type NativeInputDrain,
  type NativeResizeAcknowledgement,
  type NativeOutputChunk,
  type NativeSemanticEvent,
  type NativeSessionHandle,
  type NativeSessionDiagnostics,
  type SemanticEvent,
  type SemanticEventBatch,
} from "../../../src/host/index.ts";
import { serializeCanonicalJson, sha256Text, type JsonValue } from "../../../src/spec/index.ts";

import { VirtualClock } from "./scenario.ts";
import { omitUndefined } from "../../../src/runtime/optional.ts";

export const NATIVE_TEST_HARNESS_REVISION = "0.1" as const;
export const NATIVE_TEST_CAPTURE_SCHEMA = "sytui.native-test-capture:0.1" as const;
export const DEFAULT_NATIVE_TEST_VIEWPORT = Object.freeze({ columns: 80, rows: 24 });
export const DEFAULT_NATIVE_TEST_MAX_DRAIN = 128;
export const DEFAULT_NATIVE_TEST_MAX_CAPTURE_BYTES = 4_194_304;
export const MAX_NATIVE_TEST_INPUT_BYTES = 262_144;
const MAX_NATIVE_READY_TURNS = 256;

export type NativeTestModifier = "shift" | "alt" | "ctrl" | "meta";

export interface NativeTestViewport {
  readonly columns: number;
  readonly rows: number;
}

export interface NativeTestHarnessOptions {
  readonly artifactPath?: string | URL;
  readonly viewport?: NativeTestViewport;
  readonly clock?: VirtualClock;
  readonly initialMicros?: string;
  readonly maxDrain?: number;
  readonly maxCaptureBytes?: number;
}

export type NativeTestCommit =
  | Uint8Array
  | Readonly<{
      readonly bytes: Uint8Array;
      readonly context?: NativeCommitContext;
    }>;

export type NativeTestHarnessErrorCode =
  | "SYTUI_NATIVE_TEST_INVALID_INPUT"
  | "SYTUI_NATIVE_TEST_CAPTURE_LIMIT"
  | "SYTUI_NATIVE_TEST_READINESS_TIMEOUT"
  | "SYTUI_NATIVE_TEST_CLOSED";

export class NativeTestHarnessError extends Error {
  readonly code: NativeTestHarnessErrorCode;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;

  constructor(
    code: NativeTestHarnessErrorCode,
    expected: string,
    received: string,
    remedy: string,
  ) {
    super(`${code}: ${received}`);
    this.name = "NativeTestHarnessError";
    this.code = code;
    this.expected = expected;
    this.received = received;
    this.remedy = remedy;
  }
}

export interface NativeTestInputReceipt {
  readonly kind: "bytes" | "key" | "text" | "paste";
  readonly bytes: Uint8Array;
  /** Number of decoded native parser records admitted by this feed. */
  readonly count: number;
  readonly admissionId: string | null;
  readonly atMicros: string;
}

export interface NativeTestResizeReceipt {
  readonly kind: "resize";
  readonly acknowledgement: NativeResizeAcknowledgement;
  readonly viewport: NativeTestViewport;
  readonly atMicros: string;
}

export interface NativeTestTerminal {
  readonly dimensions: NativeTestViewport;
  inject(input: Uint8Array | string): NativeTestInputReceipt;
  injectBytes(input: Uint8Array): NativeTestInputReceipt;
  key(key: string, modifiers?: readonly NativeTestModifier[]): NativeTestInputReceipt;
  text(input: string): NativeTestInputReceipt;
  paste(input: string): NativeTestInputReceipt;
  resize(columns: number, rows: number): NativeTestResizeReceipt;
}

export interface NativeTestInputCapture {
  readonly bytes: Uint8Array;
  readonly admissions: readonly NativeInputAdmission[];
  readonly batch: SemanticEventBatch | null;
}

export interface NativeTestDrain {
  readonly atMicros: string;
  readonly commits: readonly NativeSemanticEvent[];
  readonly input: NativeTestInputCapture;
  readonly output: Uint8Array;
  readonly diagnostics: NativeSessionDiagnostics;
}

export interface NativeTestCapture {
  readonly schema: typeof NATIVE_TEST_CAPTURE_SCHEMA;
  readonly harnessRevision: typeof NATIVE_TEST_HARNESS_REVISION;
  readonly atMicros: string;
  readonly commits: readonly NativeSemanticEvent[];
  readonly inputEvents: readonly SemanticEvent[];
  readonly inputAdmissions: readonly NativeInputAdmission[];
  readonly output: Uint8Array;
  readonly outputBase64: string;
  readonly outputText: string;
  readonly canonicalJson: string;
  readonly sha256: string;
  readonly diagnostics: NativeSessionDiagnostics;
}

export interface NativeTestHarness {
  readonly session: NativeSessionHandle;
  readonly clock: VirtualClock;
  readonly terminal: NativeTestTerminal;
  readonly disposed: boolean;
  commit(submission: NativeTestCommit): NativeCommitAcknowledgement;
  drain(): NativeTestDrain;
  flush(): Promise<NativeTestDrain>;
  capture(): Promise<NativeTestCapture>;
  dispose(): void;
}

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();
const EMPTY_EVENT_BATCH: SemanticEventBatch = Object.freeze({
  revision: Object.freeze({ major: 0, minor: 1 }),
  events: Object.freeze([]),
});

const KEY_SEQUENCES: Readonly<Record<string, string>> = Object.freeze({
  ArrowUp: "\u001b[A",
  ArrowDown: "\u001b[B",
  ArrowRight: "\u001b[C",
  ArrowLeft: "\u001b[D",
  Home: "\u001b[H",
  End: "\u001b[F",
  Insert: "\u001b[2~",
  Delete: "\u001b[3~",
  PageUp: "\u001b[5~",
  PageDown: "\u001b[6~",
  F1: "\u001bOP",
  F2: "\u001bOQ",
  F3: "\u001bOR",
  F4: "\u001bOS",
  F5: "\u001b[15~",
  F6: "\u001b[17~",
  F7: "\u001b[18~",
  F8: "\u001b[19~",
  F9: "\u001b[20~",
  F10: "\u001b[21~",
  F11: "\u001b[23~",
  F12: "\u001b[24~",
  Enter: "\r",
  Return: "\r",
  Tab: "\t",
  Escape: "\u001b",
  Esc: "\u001b",
  Backspace: "\u007f",
  Space: " ",
});

const MODIFIER_CODES: Readonly<Record<NativeTestModifier, number>> = Object.freeze({
  shift: 2,
  alt: 3,
  ctrl: 5,
  meta: 9,
});

function checkedPositive(value: number | undefined, fallback: number, label: string): number {
  const candidate = value ?? fallback;
  if (!Number.isSafeInteger(candidate) || candidate < 1) {
    throw new NativeTestHarnessError(
      "SYTUI_NATIVE_TEST_INVALID_INPUT",
      `${label} as a positive safe integer`,
      String(candidate),
      `provide ${label} as a positive safe integer`,
    );
  }
  return candidate;
}

function checkedViewport(viewport: NativeTestViewport | undefined): NativeTestViewport {
  const value = viewport ?? DEFAULT_NATIVE_TEST_VIEWPORT;
  const columns = checkedPositive(value.columns, DEFAULT_NATIVE_TEST_VIEWPORT.columns, "columns");
  const rows = checkedPositive(value.rows, DEFAULT_NATIVE_TEST_VIEWPORT.rows, "rows");
  if (columns > 65_535 || rows > 65_535) {
    throw new NativeTestHarnessError(
      "SYTUI_NATIVE_TEST_INVALID_INPUT",
      "viewport dimensions no greater than 65535",
      `${columns}x${rows}`,
      "use bounded terminal dimensions",
    );
  }
  return Object.freeze({ columns, rows });
}

function checkedInput(input: Uint8Array | string): Uint8Array {
  const bytes = typeof input === "string" ? TEXT_ENCODER.encode(input) : new Uint8Array(input);
  if (!(input instanceof Uint8Array) && typeof input !== "string") {
    throw new NativeTestHarnessError(
      "SYTUI_NATIVE_TEST_INVALID_INPUT",
      "UTF-8 text or Uint8Array input",
      typeof input,
      "inject terminal bytes or a string",
    );
  }
  if (bytes.byteLength > MAX_NATIVE_TEST_INPUT_BYTES) {
    throw new NativeTestHarnessError(
      "SYTUI_NATIVE_TEST_INVALID_INPUT",
      `at most ${MAX_NATIVE_TEST_INPUT_BYTES} input bytes`,
      `${bytes.byteLength} input bytes`,
      "split input into bounded terminal writes",
    );
  }
  return bytes;
}

function checkedCommitBytes(input: Uint8Array): Uint8Array {
  if (!(input instanceof Uint8Array)) {
    throw new NativeTestHarnessError(
      "SYTUI_NATIVE_TEST_INVALID_INPUT",
      "mutation bytes as a Uint8Array",
      typeof input,
      "provide encoded native mutation bytes",
    );
  }
  return new Uint8Array(input);
}

function checkedModifiers(modifiers: readonly NativeTestModifier[]): readonly NativeTestModifier[] {
  const unique = new Set<NativeTestModifier>();
  for (const modifier of modifiers) {
    if (!(modifier in MODIFIER_CODES)) {
      throw new NativeTestHarnessError(
        "SYTUI_NATIVE_TEST_INVALID_INPUT",
        "known terminal modifiers",
        modifier,
        "use shift, alt, ctrl, or meta",
      );
    }
    unique.add(modifier);
  }
  return Object.freeze([...unique]);
}

function keyBytes(key: string, modifiers: readonly NativeTestModifier[]): Uint8Array {
  if (key.length === 0) {
    throw new NativeTestHarnessError(
      "SYTUI_NATIVE_TEST_INVALID_INPUT",
      "a non-empty terminal key name",
      "empty key",
      "provide a named key or one printable character",
    );
  }
  const normalized = checkedModifiers(modifiers);
  const base = KEY_SEQUENCES[key];
  if (normalized.length === 0) return checkedInput(base ?? key);
  const arrow = { ArrowUp: "A", ArrowDown: "B", ArrowRight: "C", ArrowLeft: "D" }[key];
  const modifierCode =
    1 + normalized.reduce((value, modifier) => value | (MODIFIER_CODES[modifier] - 1), 0);
  const csiFinal = arrow ?? { Home: "H", End: "F", Tab: "Z" }[key];
  if (csiFinal !== undefined) {
    return checkedInput(`\u001b[1;${modifierCode}${csiFinal}`);
  }
  const tilde = {
    Insert: "2",
    Delete: "3",
    PageUp: "5",
    PageDown: "6",
    F1: "11",
    F2: "12",
    F3: "13",
    F4: "14",
    F5: "15",
    F6: "17",
    F7: "18",
    F8: "19",
    F9: "20",
    F10: "21",
    F11: "23",
    F12: "24",
  }[key];
  if (tilde !== undefined) return checkedInput(`\u001b[${tilde};${modifierCode}~`);
  if (normalized.includes("ctrl") && normalized.length === 1 && Array.from(key).length === 1) {
    const code = key.toUpperCase().charCodeAt(0);
    if (code >= 0x40 && code <= 0x5f) return checkedInput(new Uint8Array([code - 0x40]));
  }
  if (normalized.length === 1 && normalized[0] === "alt")
    return checkedInput(`\u001b${base ?? key}`);
  const controlKeyCode = { Enter: 13, Escape: 27, Backspace: 127 }[key];
  if (controlKeyCode !== undefined)
    return checkedInput(`\u001b[${controlKeyCode};${modifierCode}u`);
  if (Array.from(key).length === 1) {
    const codePoint = key.codePointAt(0);
    if (codePoint !== undefined) return checkedInput(`\u001b[${codePoint};${modifierCode}u`);
  }
  return checkedInput(base ?? key);
}

function copyBytes(bytes: Uint8Array): Uint8Array {
  return new Uint8Array(bytes);
}

function freezeBytes(bytes: Uint8Array): Uint8Array {
  return copyBytes(bytes);
}

function nativeJsonValue(value: unknown): JsonValue {
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("native capture contains a non-finite number");
    return value;
  }
  if (value instanceof Uint8Array) return toBase64(value);
  if (Array.isArray(value)) return value.map((entry) => nativeJsonValue(entry));
  if (typeof value === "object") {
    const result: Record<string, JsonValue> = {};
    for (const [key, entry] of Object.entries(value)) result[key] = nativeJsonValue(entry);
    return result;
  }
  throw new TypeError("native capture contains a non-JSON value");
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function createClock(options: NativeTestHarnessOptions): VirtualClock {
  if (options.clock !== undefined) return options.clock;
  const result = VirtualClock.create(options.initialMicros ?? "0");
  if (!result.ok) {
    throw new NativeTestHarnessError(
      "SYTUI_NATIVE_TEST_INVALID_INPUT",
      "initialMicros as a decimal uint64 string",
      result.error.received.join(", "),
      result.error.remedy,
    );
  }
  return result.value;
}

class NativeTestTerminalImpl implements NativeTestTerminal {
  readonly #session: NativeSessionHandle;
  readonly #clock: VirtualClock;
  readonly #injectBytes: (
    bytes: Uint8Array,
    kind: NativeTestInputReceipt["kind"],
  ) => NativeTestInputReceipt;
  #dimensions: NativeTestViewport;

  constructor(
    session: NativeSessionHandle,
    clock: VirtualClock,
    dimensions: NativeTestViewport,
    injectBytes: (
      bytes: Uint8Array,
      kind: NativeTestInputReceipt["kind"],
    ) => NativeTestInputReceipt,
  ) {
    this.#session = session;
    this.#clock = clock;
    this.#dimensions = dimensions;
    this.#injectBytes = injectBytes;
  }

  get dimensions(): NativeTestViewport {
    return this.#dimensions;
  }

  inject(input: Uint8Array | string): NativeTestInputReceipt {
    return this.#injectBytes(checkedInput(input), "bytes");
  }

  injectBytes(input: Uint8Array): NativeTestInputReceipt {
    return this.inject(input);
  }

  key(key: string, modifiers: readonly NativeTestModifier[] = []): NativeTestInputReceipt {
    return this.#injectBytes(keyBytes(key, modifiers), "key");
  }

  text(input: string): NativeTestInputReceipt {
    return this.#injectBytes(checkedInput(input), "text");
  }

  paste(input: string): NativeTestInputReceipt {
    const bytes = checkedInput(`\u001b[200~${input}\u001b[201~`);
    return this.#injectBytes(bytes, "paste");
  }

  resize(columns: number, rows: number): NativeTestResizeReceipt {
    const viewport = checkedViewport({ columns, rows });
    ensureActive(this.#session);
    const acknowledgement = this.#session.resize(viewport.columns, viewport.rows);
    this.#dimensions = viewport;
    return Object.freeze({
      kind: "resize",
      acknowledgement,
      viewport,
      atMicros: this.#clock.nowMicros,
    });
  }
}

class NativeTestHarnessImpl implements NativeTestHarness {
  readonly session: NativeSessionHandle;
  readonly clock: VirtualClock;
  readonly terminal: NativeTestTerminalImpl;
  readonly #maxDrain: number;
  readonly #maxCaptureBytes: number;
  readonly #commits: NativeSemanticEvent[] = [];
  readonly #inputEvents: SemanticEvent[] = [];
  readonly #inputAdmissions: NativeInputAdmission[] = [];
  readonly #output: number[] = [];
  #disposed = false;

  constructor(options: NativeTestHarnessOptions) {
    this.clock = createClock(options);
    this.#maxDrain = checkedPositive(options.maxDrain, DEFAULT_NATIVE_TEST_MAX_DRAIN, "maxDrain");
    this.#maxCaptureBytes = checkedPositive(
      options.maxCaptureBytes,
      DEFAULT_NATIVE_TEST_MAX_CAPTURE_BYTES,
      "maxCaptureBytes",
    );
    const viewport = checkedViewport(options.viewport);
    const session = createNativeSession(
      omitUndefined({ artifactPath: options.artifactPath, headless: true }),
    );
    this.session = session;
    try {
      this.terminal = new NativeTestTerminalImpl(session, this.clock, viewport, (bytes, kind) =>
        this.inject(bytes, kind),
      );
      if (options.viewport !== undefined) this.terminal.resize(viewport.columns, viewport.rows);
    } catch (cause: unknown) {
      disposeNativeSessionWithRetry(session);
      throw cause;
    }
  }

  get disposed(): boolean {
    return this.#disposed || this.session.isDisposed();
  }

  commit(submission: NativeTestCommit): NativeCommitAcknowledgement {
    ensureActive(this.session);
    if (submission instanceof Uint8Array) return this.session.commit(copyBytes(submission));
    if (submission === null || typeof submission !== "object") {
      throw new NativeTestHarnessError(
        "SYTUI_NATIVE_TEST_INVALID_INPUT",
        "a mutation Uint8Array or contextual submission",
        typeof submission,
        "provide native mutation bytes",
      );
    }
    const bytes = checkedCommitBytes(submission.bytes);
    if (submission.context !== undefined) {
      const contextual = this.session.commitWithContext;
      if (contextual === undefined) {
        throw new NativeTestHarnessError(
          "SYTUI_NATIVE_TEST_INVALID_INPUT",
          "a native session with contextual commits",
          "contextual commit method unavailable",
          "use a native host artifact that supports commit context",
        );
      }
      return contextual.call(this.session, bytes, submission.context);
    }
    return this.session.commit(bytes);
  }

  drain(): NativeTestDrain {
    ensureActive(this.session);
    const readyCommitCount = this.readyCommitCount();
    const canInspectOutput = this.session.peekOutputWithProvenance !== undefined;
    const initialOutput = canInspectOutput
      ? (this.session.peekOutputWithProvenance?.() ?? null)
      : undefined;
    const commits = Object.freeze(
      (readyCommitCount === 0 ? [] : this.session.drainEvents(this.#maxDrain)).map((event) =>
        freezeCommit(event),
      ),
    );
    const input = this.drainInput();
    const knownTransactions = new Set(this.#commits.map((event) => event.transaction));
    for (const commit of commits) knownTransactions.add(commit.transaction);
    const output = this.drainOutput(initialOutput, knownTransactions, readyCommitCount > 0);
    this.#commits.push(...commits);
    this.#inputEvents.push(...(input.batch?.events ?? []));
    this.#inputAdmissions.push(...input.admissions);
    for (const byte of output) this.#output.push(byte);
    return Object.freeze({
      atMicros: this.clock.nowMicros,
      commits,
      input,
      output: freezeBytes(output),
      diagnostics: this.session.diagnostics(),
    });
  }

  async flush(): Promise<NativeTestDrain> {
    ensureActive(this.session);
    let latest = this.drain();
    for (let turn = 0; turn < MAX_NATIVE_READY_TURNS; turn += 1) {
      if (!this.hasPendingWork()) return latest;
      await nextNativeTurn();
      latest = this.drain();
    }
    throw nativeReadinessTimeout(this.session);
  }

  async capture(): Promise<NativeTestCapture> {
    await this.flush();
    const output = Uint8Array.from(this.#output);
    const outputBase64 = toBase64(output);
    const canonicalJson = serializeCanonicalJson({
      schema: NATIVE_TEST_CAPTURE_SCHEMA,
      harnessRevision: NATIVE_TEST_HARNESS_REVISION,
      atMicros: this.clock.nowMicros,
      commits: this.#commits.map((event) => nativeJsonValue(event)),
      inputEvents: this.#inputEvents.map((event) => nativeJsonValue(event)),
      inputAdmissions: this.#inputAdmissions.map((admission) => nativeJsonValue(admission)),
      outputBase64,
    });
    return Object.freeze({
      schema: NATIVE_TEST_CAPTURE_SCHEMA,
      harnessRevision: NATIVE_TEST_HARNESS_REVISION,
      atMicros: this.clock.nowMicros,
      commits: Object.freeze(this.#commits.map((event) => freezeCommit(event))),
      inputEvents: Object.freeze([...this.#inputEvents]),
      inputAdmissions: Object.freeze([...this.#inputAdmissions]),
      output: freezeBytes(output),
      outputBase64,
      outputText: TEXT_DECODER.decode(output),
      canonicalJson,
      sha256: sha256Text(canonicalJson),
      diagnostics: this.session.diagnostics(),
    });
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    disposeNativeSessionWithRetry(this.session);
  }

  private inject(bytes: Uint8Array, kind: NativeTestInputReceipt["kind"]): NativeTestInputReceipt {
    ensureActive(this.session);
    const copy = copyBytes(bytes);
    const admission = this.session.feedInputWithAdmission?.(copy);
    const count = admission?.count ?? this.session.feedInput(copy);
    return Object.freeze({
      kind,
      bytes: freezeBytes(copy),
      count,
      admissionId: admission?.admissionId ?? null,
      atMicros: this.clock.nowMicros,
    });
  }

  private drainInput(): NativeTestInputCapture {
    if (this.readyInputCount() === 0) {
      return Object.freeze({
        bytes: new Uint8Array(),
        admissions: Object.freeze([]),
        batch: null,
      });
    }
    let bytes: Uint8Array;
    let admissions: readonly NativeInputAdmission[] = [];
    const withProvenance = this.session.drainInputEventsWithProvenance;
    if (withProvenance !== undefined) {
      const drained: NativeInputDrain = withProvenance.call(this.session, this.#maxDrain);
      bytes = drained.bytes;
      admissions = Object.freeze(
        drained.admissions.map((admission) => Object.freeze({ ...admission })),
      );
    } else {
      bytes = this.session.drainInputEvents(this.#maxDrain);
    }
    const batch = bytes.byteLength === 0 ? EMPTY_EVENT_BATCH : decodeSemanticEventBatch(bytes);
    return Object.freeze({ bytes: freezeBytes(bytes), admissions, batch });
  }

  private readyCommitCount(): number {
    return this.session.pendingReadyEvents?.() ?? this.session.pendingEvents();
  }

  private readyInputCount(): number {
    return this.session.pendingReadyInputEvents?.() ?? this.session.pendingInputEvents();
  }

  private hasPendingWork(): boolean {
    return (
      this.session.pendingEvents() > 0 ||
      this.session.pendingInputEvents() > 0 ||
      this.session.pendingOutput() > 0
    );
  }

  private drainOutput(
    initialOutput: NativeOutputChunk | null | undefined,
    knownTransactions: ReadonlySet<string>,
    hadReadyCommit: boolean,
  ): Uint8Array {
    if (
      (initialOutput !== undefined &&
        (initialOutput === null || !knownTransactions.has(initialOutput.transaction))) ||
      (initialOutput === undefined && !hadReadyCommit)
    ) {
      return new Uint8Array();
    }
    const pending = this.session.pendingOutput();
    const remaining = this.#maxCaptureBytes - this.#output.length;
    if (pending > remaining) {
      throw new NativeTestHarnessError(
        "SYTUI_NATIVE_TEST_CAPTURE_LIMIT",
        `at most ${this.#maxCaptureBytes} cumulative output bytes`,
        `${this.#output.length + pending} output bytes`,
        "increase maxCaptureBytes or capture smaller frames",
      );
    }
    if (pending === 0) return new Uint8Array();
    return this.session.drainOutput(Math.max(remaining, 1));
  }
}

function nativeReadinessTimeout(session: NativeSessionHandle): NativeTestHarnessError {
  return new NativeTestHarnessError(
    "SYTUI_NATIVE_TEST_READINESS_TIMEOUT",
    "native worker completion within a bounded event-loop readiness budget",
    `commits=${session.pendingEvents()}, input=${session.pendingInputEvents()}, output=${session.pendingOutput()}`,
    `inspect native diagnostics and resolve the worker failure before retrying (${MAX_NATIVE_READY_TURNS} event-loop turns)`,
  );
}

function nextNativeTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function freezeCommit(event: NativeSemanticEvent): NativeSemanticEvent {
  const applied = event.applied;
  let copiedApplied: NativeAppliedCommit | undefined;
  if (applied !== undefined) copiedApplied = Object.freeze({ ...applied });
  return Object.freeze({
    ...event,
    ...(copiedApplied === undefined ? {} : { applied: copiedApplied }),
  });
}

function ensureActive(session: NativeSessionHandle): void {
  if (session.isDisposed()) {
    throw new NativeTestHarnessError(
      "SYTUI_NATIVE_TEST_CLOSED",
      "an active native test session",
      "disposed session",
      "create a new native test harness",
    );
  }
}

export function createNativeTestHarness(options: NativeTestHarnessOptions = {}): NativeTestHarness {
  return new NativeTestHarnessImpl(options);
}
