import { EventEmitter } from "node:events";
import { createElement } from "react";
import {
  isSytuiError,
  type SytuiAdvancedAppOptions,
  type SytuiError,
  type SytuiJobControlSignal,
  type SytuiProcessHooks,
  type SytuiProcessSignal,
} from "../src/index.ts";
import type {
  StdioInputStream,
  StdioOutputStream,
  TerminalAppRenderContext,
} from "@sytui/host-node";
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

async function waitForInput(input: TestInput): Promise<void> {
  for (let attempt = 0; attempt < 32; attempt += 1) {
    if (input.listenerCount("data") === 1) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  throw new Error("stdio input listener did not attach");
}

async function waitForFrames(
  app: { readonly snapshot: Readonly<{ readonly framesWritten: number }> },
  expected: number,
): Promise<void> {
  for (let attempt = 0; attempt < 32; attempt += 1) {
    if (app.snapshot.framesWritten >= expected) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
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
  appOptions,
  renderContext,
  required,
  requireAggregateFailure,
  requirePublicError,
  resourceProfile,
  stripAnsiCsi,
  TestInput,
  TestOutput,
  TestProcessHooks,
  waitForFrames,
  waitForInput,
};
