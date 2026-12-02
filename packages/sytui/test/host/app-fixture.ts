import { promiseHooks } from "node:v8";
import { expect } from "vitest";
import { CommandRegistry } from "../../src/core/interaction-commands.ts";
import { EventDispatcher } from "../../src/core/interaction-events.ts";
import { FocusManager } from "../../src/core/interaction-focus.ts";
import { HitTester } from "../../src/core/interaction-pointer.ts";
import { type CommandInvocation } from "../../src/core/interaction-shared.ts";
import type { ResourceProfile, RouteEvidence } from "../../src/spec/index.ts";
import {
  CapabilityLedger,
  createTerminalApp,
  InputInteractionHost,
  TerminalInputDecoder,
  ModeLeaseManager,
  NodeTerminalHost,
  POSIX_TTY_ADAPTER,
  ProbeBroker,
  SerializedWriter,
  TerminalSession,
  type ModeController,
  type NodeTerminalHandle,
  type NodeHostTeardownScheduler,
  type PlatformAdapterAccepted,
  type PosixTtyRouteConfiguration,
  type WriterSink,
  type InputKeyEvent,
  type TerminalAppRenderContext,
  type TerminalAppRenderResult,
} from "../../src/host/index.ts";
import { frame } from "./frame-fixture.ts";
import { omitUndefined } from "../../src/runtime/optional.ts";
const HASH = "a".repeat(64);
const NEVER = new Promise<void>(() => undefined);
type FixtureRead =
  | Readonly<{ readonly outcome: "input"; readonly input: string }>
  | Readonly<{ readonly outcome: "resize"; readonly columns: number; readonly rows: number }>
  | Readonly<{ readonly outcome: "eof" }>;

function route(): RouteEvidence {
  return {
    routeId: "app-route",
    routeGeneration: "1",
    observedAt: "1",
    topology: [
      {
        kind: "terminal",
        name: "declared-terminal",
        version: "0.1",
        configurationHash: HASH,
      },
    ],
  };
}

function configuration(routeEvidence: RouteEvidence): PosixTtyRouteConfiguration {
  return {
    kind: "posix-tty",
    adapterVersion: "0.1",
    configurationRevision: "0.1",
    route: routeEvidence,
    profile: {
      kind: "posix-tty",
      revision: "0.1",
      terminfoProfile: "xterm-256color",
    },
  };
}

export function acceptedPlatformRoute(): PlatformAdapterAccepted {
  const result = POSIX_TTY_ADAPTER.validate(configuration(route()));
  if (result.outcome === "accepted") return result.value;
  throw new Error(`unexpected route error: ${result.error.code}`);
}

export function resource(): ResourceProfile {
  return {
    profileId: "app-test",
    revision: "0.1",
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
}

export interface AppFixture {
  readonly app: ReturnType<typeof createTerminalApp>;
  readonly closeCalls: number[];
  readonly frames: string[];
  readonly focus: FocusManager;
  readonly host: NodeTerminalHost;
  readonly interaction: InputInteractionHost;
  readonly writes: number[];
}

interface FixtureOptions {
  readonly beforeHostClose?: () => void | Promise<void>;
  readonly onCommand?: (invocation: CommandInvocation) => undefined;
  readonly onCommandAsync?: (invocation: CommandInvocation) => undefined | Promise<void>;
  readonly onKey?: (event: InputKeyEvent) => boolean | void;
  readonly onWriteStart?: (writeNumber: number) => void;
  readonly readDelay?: (readNumber: number) => Promise<void>;
  readonly reads?: readonly FixtureRead[];
  readonly trace?: string[];
  readonly writeDelay?: (writeNumber: number) => Promise<void>;
}

export function fixture(options: FixtureOptions = {}): AppFixture {
  const terminalRoute = route();
  const capabilities = new CapabilityLedger({
    route: terminalRoute.routeId,
    routeGeneration: terminalRoute.routeGeneration,
  });
  const parser = new TerminalInputDecoder({ routeGeneration: terminalRoute.routeGeneration });
  const reads: FixtureRead[] = [
    ...(options.reads ?? [
      {
        outcome: "input",
        input: `${String.fromCharCode(0x1b)}[<0;3;2M${String.fromCharCode(0x1b)}[<0;3;2m`,
      },
      { outcome: "input", input: "\r" },
      { outcome: "resize", columns: 80, rows: 24 },
      { outcome: "eof" },
    ]),
  ];
  const writes: number[] = [];
  let readCalls = 0;
  const sink: WriterSink = {
    write(bytes, offset) {
      writes.push(...bytes.subarray(offset));
      return { status: "accepted" as const, acceptedBytes: bytes.byteLength - offset };
    },
    close() {
      return undefined;
    },
  };
  const modeController: ModeController = {
    read: () => "disabled",
    set: () => undefined,
  };
  const session = new TerminalSession({
    parser,
    writer: new SerializedWriter(sink),
    modes: new ModeLeaseManager(modeController),
    initialModes: ["raw"],
    routeGeneration: terminalRoute.routeGeneration,
    surfaceId: "app-test",
  });
  const probes = new ProbeBroker({
    ledger: capabilities,
    parserLeases: {
      acquire(context) {
        return Object.freeze({ ...context, release: () => undefined });
      },
    },
    querySink: { send: () => undefined },
  });
  const closeCalls: number[] = [];
  const handle: NodeTerminalHandle = {
    open: () => ({ outcome: "opened" }),
    read: () => {
      readCalls += 1;
      const result = reads.shift() ?? { outcome: "eof" };
      const delay = options.readDelay?.(readCalls);
      return delay === undefined ? result : delay.then(() => result);
    },
    close: () => {
      closeCalls.push(1);
      return { outcome: "closed" };
    },
  };
  const scheduler: NodeHostTeardownScheduler = {
    schedule: () => ({ expired: NEVER, cancel: () => undefined }),
  };
  const host = new NodeTerminalHost({
    adapter: POSIX_TTY_ADAPTER,
    capabilities,
    clock: { now: () => 10 },
    handle,
    probes,
    route: configuration(terminalRoute),
    session,
    teardown: { scheduler, timeoutMs: 100 },
  });
  const hostWrite = host.write.bind(host);
  let hostWriteCalls = 0;
  host.write = (transaction) => {
    hostWriteCalls += 1;
    options.onWriteStart?.(hostWriteCalls);
    const delay = options.writeDelay?.(hostWriteCalls);
    return delay === undefined ? hostWrite(transaction) : delay.then(() => hostWrite(transaction));
  };
  const commands = new CommandRegistry();
  const dispatcher = new EventDispatcher();
  const focus = new FocusManager();
  const hitTester = new HitTester();
  expect(
    dispatcher.registerTarget({
      nodeId: 2n,
      parentId: null,
      layer: "content",
      visible: true,
      pointerEvents: "auto",
      focusable: true,
      disabled: false,
    }).ok,
  ).toBe(true);
  expect(focus.registerScope({ id: "main", nodeIds: [2n] }).ok).toBe(true);
  expect(
    commands.register({
      id: "button.activate",
      title: "activate button",
      source: "focused-component",
      keyboardRoutes: [{ keys: [{ key: "enter" }] }],
      pointerRoutes: [{ gesture: "activate", button: "primary" }],
    }).ok,
  ).toBe(true);
  expect(
    hitTester.replace([
      {
        targetId: 2n,
        ownerId: 2n,
        rect: { column: 2, row: 1, width: 4, height: 2 },
        layer: "content",
        paintOrder: 0,
        visible: true,
        pointerEvents: "auto",
      },
    ]).ok,
  ).toBe(true);
  const interaction = new InputInteractionHost(
    omitUndefined({
      commands,
      dispatcher,
      focus,
      hitTester,
      onCommand: options.onCommand,
      onCommandAsync: options.onCommandAsync,
      onKey: options.onKey,
    }),
  );
  const frames: string[] = [];
  const app = createTerminalApp({
    ...(options.beforeHostClose === undefined ? {} : { beforeHostClose: options.beforeHostClose }),
    host,
    interaction,
    profile: { kind: "terminfo", name: "xterm-256color" },
    resourceProfile: resource(),
    render: ({ events, previousFrame, reason }) => {
      const id = String(frames.length + 1);
      frames.push(`${reason}:${events.length}:${previousFrame?.frameId ?? "none"}`);
      options.trace?.push("render");
      return frame(id, `${id}   `);
    },
  });
  return { app, closeCalls, focus, frames, host, interaction, writes };
}

export async function awaitWithTimeout<Value>(
  operation: Promise<Value>,
  release: () => void,
): Promise<Value> {
  const timeout = Symbol("operation-timeout");
  const timeoutGate = Promise.withResolvers<typeof timeout>();
  const timer = setTimeout(() => timeoutGate.resolve(timeout), 100);
  try {
    const result = await Promise.race([operation, timeoutGate.promise]);
    if (result === timeout) {
      release();
      throw new Error("operation did not settle before timeout");
    }
    return result;
  } finally {
    clearTimeout(timer);
  }
}

export async function settlementTailCallbackRepaint(): Promise<{
  readonly rendered: readonly string[];
  readonly snapshot: ReturnType<typeof createTerminalApp>["snapshot"];
  readonly hostState: NodeTerminalHost["snapshot"]["state"];
  readonly closeCalls: number;
}> {
  const firstWrite = Promise.withResolvers<void>();
  const repaintWrite = Promise.withResolvers<void>();
  const firstWriteStarted = Promise.withResolvers<void>();
  const repaintWriteStarted = Promise.withResolvers<void>();
  const callbackEntered = Promise.withResolvers<void>();
  const invalidate = Promise.withResolvers<void>();
  const acknowledged = Promise.withResolvers<void>();
  const releaseCallback = Promise.withResolvers<void>();
  const delays = [Promise.resolve(), firstWrite.promise, repaintWrite.promise];
  const rendered: string[] = [];
  let value = "init";
  let app: ReturnType<typeof createTerminalApp>;
  let callbackOwned = false;
  let acknowledgement: Awaited<ReturnType<typeof app.requestRender>> | undefined;
  const state = fixture({
    onWriteStart: (number) => {
      if (number === 2) firstWriteStarted.resolve();
      if (number === 3) repaintWriteStarted.resolve();
    },
    writeDelay: () => delays.shift() ?? Promise.resolve(),
    onCommandAsync: async () => {
      callbackEntered.resolve();
      await invalidate.promise;
      callbackOwned = app.isInputHandlerContext();
      value = "edit";
      acknowledgement = await app.requestRender({ settleDuringInput: "acknowledge" });
      acknowledged.resolve();
      await releaseCallback.promise;
    },
  });
  app = createTerminalApp({
    host: state.host,
    interaction: state.interaction,
    profile: { kind: "plain" },
    resourceProfile: resource(),
    render: () => {
      rendered.push(value);
      return frame(String(rendered.length), value);
    },
  });
  const parents = new WeakMap<Promise<unknown>, Promise<unknown>>();
  let series: Promise<unknown> | undefined;
  let released = false;
  // Node/V8 observes settlement before reactions, releasing the real callback at the tail boundary.
  const stop = promiseHooks.createHook({
    init(promise, parent: Promise<unknown> | undefined) {
      if (parent !== undefined) parents.set(promise, parent);
    },
    settled(promise) {
      if (promise === series && !released) {
        released = true;
        invalidate.resolve();
      }
    },
  });
  const pending: Promise<unknown>[] = [];
  const release = (): void => {
    firstWrite.resolve();
    invalidate.resolve();
    releaseCallback.resolve();
    repaintWrite.resolve();
  };
  let failed = false;
  try {
    await app.start();
    expect(state.focus.focus(2n)).toEqual({ ok: true, value: 2n });
    value = "base";
    const refresh = app.requestRender();
    series = parents.get(refresh);
    pending.push(Promise.allSettled([refresh]));
    expect(series).toBeInstanceOf(Promise);
    await awaitWithTimeout(firstWriteStarted.promise, release);
    const dispatch = state.interaction.dispatchAsync({
      type: "key",
      key: "enter",
      modifiers: [],
      routeGeneration: "1",
    });
    pending.push(Promise.allSettled([dispatch]));
    await awaitWithTimeout(callbackEntered.promise, release);
    firstWrite.resolve();
    await awaitWithTimeout(acknowledged.promise, release);
    expect(released).toBe(true);
    expect(callbackOwned).toBe(true);
    expect(acknowledgement).toBeNull();
    let idleSettled = false;
    const idle = app.whenIdle().then(() => {
      idleSettled = true;
      return undefined;
    });
    pending.push(Promise.allSettled([idle]));
    expect(rendered).toEqual(["init", "base"]);
    releaseCallback.resolve();
    const next = await awaitWithTimeout(
      Promise.race([repaintWriteStarted.promise.then(() => "write"), idle.then(() => "idle")]),
      release,
    );
    expect(next).toBe("write");
    expect(idleSettled).toBe(false);
    repaintWrite.resolve();
    await expect(dispatch).resolves.toMatchObject({ ok: true, value: { handled: true } });
    await refresh;
    await idle;
    expect(rendered).toEqual(["init", "base", "edit"]);
    expect(app.snapshot).toMatchObject({ framesWritten: 3, inputEvents: 0 });
    await app.whenIdle();
    await expect(app.close()).resolves.toMatchObject({ outcome: "closed" });
    return {
      rendered,
      snapshot: app.snapshot,
      hostState: state.host.snapshot.state,
      closeCalls: state.closeCalls.length,
    };
  } catch (cause: unknown) {
    failed = true;
    throw cause;
  } finally {
    Reflect.apply(stop, undefined, []);
    release();
    await Promise.all(pending);
    await app.close().catch((cause: unknown) => {
      if (!failed) throw cause;
    });
  }
}

export function signalSecondWrite(writeNumber: number, signal: () => void): void {
  if (writeNumber === 2) signal();
}

export function failRefreshRender(
  _root: string,
  context: TerminalAppRenderContext,
): TerminalAppRenderResult {
  if (context.reason === "refresh") throw new Error("refresh render failed");
  return frame("1", "1   ");
}

/**
 * A terminal can hold a frame back until its probe replies arrive, and the replies are input: the
 * frame an input step renders is written only once a further read has started.
 */
export async function runWithWriteHeldUntilNextRead(): Promise<{ readonly outcome: string }> {
  const readAgain = Promise.withResolvers<void>();
  const onRead = [() => undefined, readAgain.resolve];
  // Write 1 is the first frame; write 2 is the frame the key press renders.
  const writeDelays = [Promise.resolve(), readAgain.promise];
  const state = fixture({
    reads: [{ outcome: "input", input: "\r" }, { outcome: "eof" }],
    onKey: () => true,
    readDelay: () => {
      onRead.shift()?.();
      return Promise.resolve();
    },
    writeDelay: () => writeDelays.shift() ?? Promise.resolve(),
  });
  const receipt = await awaitWithTimeout(state.app.run(), () => readAgain.resolve());
  return { outcome: receipt.outcome };
}
