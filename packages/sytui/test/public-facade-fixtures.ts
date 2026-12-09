import { EventEmitter } from "node:events";
import { createElement } from "react";
import { expect } from "vitest";
import type { HitRegion } from "../src/core/interaction-pointer.ts";
import {
  isSytuiError,
  type SytuiAdvancedAppOptions,
  type SytuiApp,
  type SytuiCloseReport,
  type SytuiError,
  type SytuiJobControlSignal,
  type SytuiProcessHooks,
  type SytuiProcessSignal,
  type SytuiRenderOptions,
  type SytuiWriteReceipt,
} from "../src/index.ts";
import type {
  InputInteractionArtifactSnapshot,
  InputMouseEvent,
  NodeTerminalApp,
  NodeTerminalAppFactoryOptions,
  StdioInputStream,
  StdioOutputStream,
  TerminalAppRenderContext,
} from "../src/host/index.ts";
import type { UIElement } from "../src/jsx/index.ts";
import { completeOwnedProcessHooks } from "./process-hook-fixtures.ts";
import type { SourceAppOptions } from "../src/host-source.ts";
import { staticSource } from "./support/host-source.ts";

const resourceProfile = {
  profileId: "facade-test",
  revision: "0.1" as const,
  memoryBytes: 1_048_576,
  stackBytes: 65_536,
  executionMicros: 100_000,
  hostCallMicros: 10_000,
  messageBytes: 1_048_576,
  sceneNodes: 256,
  sceneDepth: 32,
  pendingTasks: 8,
  eventsPerSecond: 100,
  outputBytes: 1_048_576,
  terminalOperations: 4_096,
  writeBoundaries: 4_096,
  persistentStateBytes: 0,
  restartsPerMinute: 3,
};
const renderContext: TerminalAppRenderContext = {
  events: [],
  interaction: {
    focusedNodeId: null,
    terminalFocused: true,
    viewport: { columns: 20, rows: 4 },
  },
  previousFrame: null,
  reason: "initial",
};
const ESC = "\u001b";
const ANSI_CSI = new RegExp(`${ESC}\\[[0-?]*[ -/]*[@-~]`, "gu");

function stripAnsiCsi(value: string): string {
  return value.replace(ANSI_CSI, "");
}

function required<Value>(value: Value | undefined): Value {
  if (value === undefined) throw new Error("test fixture did not provide a value");
  return value;
}

class TestInput extends EventEmitter implements StdioInputStream {
  readonly isTTY = true;
  columns = 70;
  isRaw = false;
  readonly rawCalls: boolean[] = [];
  rows = 20;

  pause(): this {
    return this;
  }

  resume(): this {
    return this;
  }

  setRawMode(enabled: boolean): this {
    this.rawCalls.push(enabled);
    this.isRaw = enabled;
    return this;
  }
}

class TestOutput extends EventEmitter implements StdioOutputStream {
  isTTY = true;
  columns = 20;
  rows = 4;
  readonly bytes: number[] = [];

  write(bytes: Uint8Array): boolean {
    this.bytes.push(...bytes);
    return true;
  }
}

class DeferredOutput extends TestOutput {
  readonly writeStarted = Promise.withResolvers<void>();
  readonly #blockedWrites: Uint8Array[] = [];
  #blocked = false;

  block(): void {
    this.#blocked = true;
  }

  release(): void {
    this.#blocked = false;
    for (const bytes of this.#blockedWrites.splice(0)) super.write(bytes);
    this.emit("drain");
  }

  override write(bytes: Uint8Array): boolean {
    if (!this.#blocked) return super.write(bytes);
    this.#blockedWrites.push(bytes.slice());
    this.writeStarted.resolve();
    return false;
  }
}

class TestProcessHooks implements SytuiProcessHooks {
  readonly #listeners = new Map<SytuiProcessSignal | SytuiJobControlSignal, Set<() => void>>();
  readonly #failureSignal: SytuiProcessSignal | undefined;
  readonly #failure: Error;
  readonly removeAttempts: SytuiProcessSignal[] = [];
  readonly removeFailures = new Set<SytuiProcessSignal>();
  readonly throwBeforeDelete = new Set<SytuiProcessSignal>();

  constructor(failureSignal?: SytuiProcessSignal, failure = new Error("process hook failed")) {
    this.#failureSignal = failureSignal;
    this.#failure = failure;
    completeOwnedProcessHooks(this);
  }

  on(signal: SytuiProcessSignal, listener: () => void): this {
    if (signal === this.#failureSignal) throw this.#failure;
    const listeners = this.#listeners.get(signal) ?? new Set<() => void>();
    listeners.add(listener);
    this.#listeners.set(signal, listeners);
    return this;
  }

  removeListener(signal: SytuiProcessSignal, listener: () => void): this {
    this.removeAttempts.push(signal);
    if (this.throwBeforeDelete.has(signal)) throw new Error(`signal cleanup failed: ${signal}`);
    this.#listeners.get(signal)?.delete(listener);
    if (this.removeFailures.has(signal)) throw new Error(`signal cleanup failed: ${signal}`);
    return this;
  }

  emit(signal: SytuiProcessSignal): void {
    for (const listener of this.#listeners.get(signal) ?? []) listener();
  }

  listenerCount(signal: SytuiProcessSignal | SytuiJobControlSignal): number {
    return this.#listeners.get(signal)?.size ?? 0;
  }
}

function appOptions(
  input: TestInput,
  output: TestOutput,
  options: Partial<SytuiAdvancedAppOptions> = {},
): SourceAppOptions<null> {
  return {
    advanced: {
      environment: {
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      input,
      output,
      resourceProfile,
      ...options,
    },
    source: staticSource(createElement("text", null, "ready")),
  };
}

const EXPECTED_OWNED_SIGNAL_CLEANUP = "SIGINT SIGTERM SIGHUP SIGQUIT SIGABRT SIGPIPE".split(" ");

function collectPublicErrors(value: unknown): SytuiError[] {
  if (isSytuiError(value)) return [value];
  if (!(value instanceof AggregateError)) return [];
  return value.errors.flatMap((cause) => collectPublicErrors(cause));
}

function requireHitRegion(regions: readonly HitRegion[], targetId: bigint): HitRegion {
  const region = regions.find((candidate) => candidate.targetId === targetId);
  if (region === undefined) throw new Error(`missing hit region ${targetId.toString(10)}`);
  return region;
}

function requireInteractionArtifacts(
  artifacts: InputInteractionArtifactSnapshot | null,
): InputInteractionArtifactSnapshot {
  if (artifacts === null) throw new Error("interaction artifacts missing");
  return artifacts;
}

function pointerEventAt(region: HitRegion): Omit<InputMouseEvent, "action"> {
  return {
    button: "primary",
    column: region.rect.column,
    delta: 0,
    modifiers: [],
    routeGeneration: "1",
    row: region.rect.row,
    type: "mouse",
  };
}

function assertNoInternalFacadeFields<Fields extends never>(fields: Fields | null): Fields | null {
  expect(fields).toBeNull();
  return fields;
}

/** The native node of the accessibility entry called `name` (a `Button`'s text, an input's label). */
function namedNodeId(
  app: { readonly interaction: { readonly artifacts: InputInteractionArtifactSnapshot | null } },
  name: string,
): bigint {
  const node = app.interaction.artifacts?.accessibility.nodes.find((entry) => entry.name === name);
  if (node === undefined) throw new Error(`no accessibility node named ${name}`);
  return BigInt(node.id);
}

/** The only native node whose hit region starts on `row`, for elements with no accessibility entry. */
function nodeIdOnRow(
  app: { readonly interaction: { readonly artifacts: InputInteractionArtifactSnapshot | null } },
  row: number,
): bigint {
  const regions = requireInteractionArtifacts(app.interaction.artifacts).hitRegions.filter(
    (region) => region.rect.row === row,
  );
  if (regions.length !== 1) throw new Error(`expected one hit region on row ${row}`);
  return required(regions[0]).targetId;
}

type NodeAssemblyOptionKey = Extract<
  keyof NodeTerminalAppFactoryOptions<null, UIElement>,
  | "advanced"
  | "adapter"
  | "capabilities"
  | "clock"
  | "handle"
  | "host"
  | "initialModes"
  | "parser"
  | "platformSelection"
  | "profile"
  | "probes"
  | "route"
  | "routeConfiguration"
  | "routeGeneration"
  | "session"
  | "stdio"
  | "teardown"
  | "writer"
>;

type PublicFacadeAssemblyLeak = Extract<
  keyof SourceAppOptions<null>,
  Exclude<NodeAssemblyOptionKey, "advanced">
>;
type PublicAppAssemblyLeak = Extract<
  keyof SytuiApp<null>,
  Exclude<keyof NodeTerminalApp<null, UIElement>, "capabilities" | "interaction">
>;

type FlatHostOptionKey =
  | "environment"
  | "input"
  | "interrupts"
  | "onRead"
  | "output"
  | "rawMode"
  | "resourceProfile"
  | "surfaceId";

type PublicFacadeFlatHostLeak = Extract<keyof SourceAppOptions<null>, FlatHostOptionKey>;

type PublicRenderAssemblyLeak = Extract<
  keyof SytuiRenderOptions,
  "sessionGeneration" | "themeProfileHash" | "unicodeProfile"
>;

type PublicLifecycleAssemblyLeak = Extract<
  keyof SytuiWriteReceipt | keyof SytuiCloseReport,
  "session" | "writer"
>;

/** Polls once per event-loop turn; the bound is wall time so a loaded machine does not fail it. */
async function settles(done: () => boolean, limitMs = 2000): Promise<boolean> {
  const deadline = Date.now() + limitMs;
  while (Date.now() < deadline) {
    if (done()) return true;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  return done();
}

async function waitForInput(input: TestInput): Promise<void> {
  if (await settles(() => input.listenerCount("data") === 1)) return;
  throw new Error("stdio input listener did not attach");
}

async function waitForFrames(
  app: { readonly snapshot: Readonly<{ readonly framesWritten: number }> },
  expected: number,
): Promise<void> {
  if (await settles(() => app.snapshot.framesWritten >= expected)) return;
  throw new Error(`expected at least ${expected} frames`);
}

function requireAggregateFailure(value: unknown): AggregateError {
  if (!(value instanceof AggregateError)) throw new Error("expected aggregate cleanup failure");
  return value;
}

function requirePublicError(value: unknown): SytuiError {
  if (!isSytuiError(value)) throw new Error("expected a bounded public error");
  return value;
}

export {
  ESC,
  assertNoInternalFacadeFields,
  collectPublicErrors,
  DeferredOutput,
  EXPECTED_OWNED_SIGNAL_CLEANUP,
  pointerEventAt,
  requireHitRegion,
  namedNodeId,
  nodeIdOnRow,
  requireInteractionArtifacts,
  appOptions,
  renderContext,
  required,
  requireAggregateFailure,
  settles,
  requirePublicError,
  resourceProfile,
  stripAnsiCsi,
  TestInput,
  TestOutput,
  TestProcessHooks,
  waitForFrames,
  waitForInput,
};

export type {
  PublicAppAssemblyLeak,
  PublicFacadeAssemblyLeak,
  PublicFacadeFlatHostLeak,
  PublicLifecycleAssemblyLeak,
  PublicRenderAssemblyLeak,
};
