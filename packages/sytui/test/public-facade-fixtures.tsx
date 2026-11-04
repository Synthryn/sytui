import { EventEmitter } from "node:events";
import { expect } from "vitest";
import type { TextInputController } from "@sytui/controllers";
import {
  isSytuiError,
  type SytuiApp,
  type SytuiAdvancedAppOptions,
  type SytuiCloseReport,
  type SytuiError,
  type SytuiJobControlSignal,
  type SytuiProcessHooks,
  type SytuiProcessSignal,
  type SytuiRenderOptions,
  type SytuiWriteReceipt,
  type UIChild,
  type UIComponent,
} from "../src/index.ts";
import {
  type InputInteractionArtifactSnapshot,
  type InputInteractionReceipt,
  type InputMouseEvent,
  type NodeTerminalApp,
  type NodeTerminalAppFactoryOptions,
  type StdioInputStream,
  type StdioOutputStream,
  type TerminalAppRenderContext,
} from "@sytui/host-node";
import { createViewportElement, type RenderContext, type UIElement } from "@sytui/jsx";
import { completeOwnedProcessHooks } from "./process-hook-fixtures.ts";
import { Button, Input, Text } from "@sytui/ui";
import type { HitRegion } from "@sytui/core";
import type { FrameSource, SourceAppOptions } from "../src/frame-producer.ts";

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
function assertNoInternalFacadeFields<Fields extends never>(fields: Fields | null): Fields | null {
  expect(fields).toBeNull();
  return fields;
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

function stripAnsiCsi(value: string): string {
  return value.replace(ANSI_CSI, "");
}

function pointerReceipt(
  action: InputMouseEvent["action"],
  targetId: bigint,
): InputInteractionReceipt {
  const event: InputMouseEvent = {
    action,
    button: action === "wheel" || action === "move" ? "none" : "primary",
    column: 1,
    delta: action === "wheel" ? 1 : 0,
    modifiers: [],
    routeGeneration: "0",
    row: 1,
    type: "mouse",
  };
  return Object.freeze({
    command: null,
    event,
    handled: false,
    keyboard: null,
    pointer: null,
    route: "pointer",
    targetId,
    terminalFocused: true,
    viewport: { columns: 20, rows: 4 },
  });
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

const EXPECTED_OWNED_SIGNAL_CLEANUP = "SIGINT SIGTERM SIGHUP SIGQUIT SIGABRT SIGPIPE".split(" ");

function createSource(): FrameSource<Readonly<{ readonly label: string }>> {
  return {
    getSnapshot: () => ({ label: "hello" }),
    render: ({ label }) => <text>{label}</text>,
    subscribe: () => () => undefined,
    dispose: () => undefined,
  };
}

function createStyledSource(): FrameSource<null> {
  return {
    getSnapshot: () => null,
    render: () => (
      <text
        text="styled"
        style={{ paint: { background: "black", emphasis: ["bold"], foreground: "cyan" } }}
      />
    ),
    subscribe: () => () => undefined,
    dispose: () => undefined,
  };
}

function createGlyphSource(text: string): FrameSource<null> {
  return {
    getSnapshot: () => null,
    render: () => <text text={text} glyph="horizontal" />,
    subscribe: () => () => undefined,
    dispose: () => undefined,
  };
}

function responsiveSessionAction(): UIElement {
  return createViewportElement(({ viewport }) =>
    viewport.columns < 40 ? (
      <Text
        id={2n}
        text="New"
        style={{
          interaction: { focusable: true },
          layout: { height: { kind: "cells", value: 1 }, width: { kind: "cells", value: 8 } },
        }}
        bindings={[
          { commandId: "session.new", pointerRoutes: [{ gesture: "activate", button: "primary" }] },
        ]}
      />
    ) : (
      <text text="wide" />
    ),
  );
}

function renderFailureSource(failed: boolean): UIElement {
  if (failed) throw new Error("source refresh failed");
  return <text>before</text>;
}

function renderConditionalInput(
  state: Readonly<{ readonly open: boolean }>,
  controller: TextInputController,
): UIElement {
  return <view>{state.open ? <Input id={501n} controller={controller} /> : null}</view>;
}

function renderModalInput(
  state: Readonly<{ readonly open: boolean }>,
  controller: TextInputController,
): UIElement {
  return (
    <view>
      <Button id={601n}>open</Button>
      {state.open ? (
        <overlay layer="modal" style={{ interaction: { focusable: false } }}>
          <Input id={602n} controller={controller} />
          <view
            stacking="backdrop"
            style={{
              layout: {
                width: { kind: "cells", value: 0 },
                height: { kind: "cells", value: 0 },
                overflow: "clip",
              },
              interaction: { disabled: false, focusable: false, pointerEvents: "none" },
            }}
          />
        </overlay>
      ) : null}
    </view>
  );
}

function renderTwoInputs(
  first: TextInputController,
  second: TextInputController,
  firstId = 801n,
  secondId = 802n,
): UIElement {
  return (
    <view>
      <Input
        id={firstId}
        controller={first}
        style={{ layout: { height: { kind: "cells", value: 1 } } }}
      />
      <Input
        id={secondId}
        controller={second}
        style={{ layout: { height: { kind: "cells", value: 1 } } }}
      />
    </view>
  );
}

function appOptions(
  input: TestInput,
  output: TestOutput,
  options: Partial<SytuiAdvancedAppOptions> = {},
): SourceAppOptions<Readonly<{ readonly label: string }>> {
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
    source: createSource(),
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

function requireArtifacts<T extends { readonly artifacts?: unknown }>(
  result: T,
): NonNullable<T["artifacts"]> {
  if (result.artifacts === undefined || result.artifacts === null)
    throw new Error("render artifacts missing");
  return result.artifacts;
}

function requireRenderContext(context: RenderContext | undefined): RenderContext {
  if (context === undefined) throw new Error("source render context missing");
  return context;
}

function requireAggregateFailure(value: unknown): AggregateError {
  if (!(value instanceof AggregateError)) throw new Error("expected aggregate cleanup failure");
  return value;
}

function requirePublicError(value: unknown): SytuiError {
  if (!isSytuiError(value)) throw new Error("expected a bounded public error");
  return value;
}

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

interface BadgeProps {
  readonly label: string;
  readonly children?: UIChild;
}

const Badge: UIComponent<BadgeProps> = ({ children, label }) => (
  <view label={label}>{children}</view>
);

export {
  ANSI_CSI,
  ESC,
  appOptions,
  assertNoInternalFacadeFields,
  Badge,
  collectPublicErrors,
  createGlyphSource,
  createSource,
  createStyledSource,
  DeferredOutput,
  EXPECTED_OWNED_SIGNAL_CLEANUP,
  pointerReceipt,
  pointerEventAt,
  renderConditionalInput,
  renderContext,
  renderFailureSource,
  renderModalInput,
  renderTwoInputs,
  responsiveSessionAction,
  required,
  requireAggregateFailure,
  requireArtifacts,
  requireHitRegion,
  requireInteractionArtifacts,
  requirePublicError,
  requireRenderContext,
  resourceProfile,
  stripAnsiCsi,
  TestInput,
  TestOutput,
  TestProcessHooks,
  waitForFrames,
  waitForInput,
};

export type {
  BadgeProps,
  FlatHostOptionKey,
  NodeAssemblyOptionKey,
  PublicAppAssemblyLeak,
  PublicFacadeAssemblyLeak,
  PublicFacadeFlatHostLeak,
  PublicLifecycleAssemblyLeak,
  PublicRenderAssemblyLeak,
};
