import { EventEmitter } from "node:events";

import { CommandRegistry } from "../../src/core/interaction-commands.ts";
import { EventDispatcher } from "../../src/core/interaction-events.ts";
import { FocusManager } from "../../src/core/interaction-focus.ts";
import { HitTester } from "../../src/core/interaction-pointer.ts";
import type {
  CellFrame,
  ResourceProfile,
  RouteEvidence,
  TerminalTransaction,
} from "../../src/spec/index.ts";
import {
  CapabilityLedger,
  InputInteractionHost,
  TerminalInputDecoder,
  ModeLeaseManager,
  NodeTerminalHost,
  POSIX_TTY_ADAPTER,
  ProbeBroker,
  SerializedWriter,
  StdioTerminalHandle,
  type StdioInputStream,
  type StdioOutputStream,
  type NodeTerminalApp,
  type NodeTerminalAppAdvancedAssembly,
  type NodeTerminalAppFactoryOptions,
  TerminalSession,
  type NodeTerminalHandle,
  type TerminalResourceProfile,
  type WriterSink,
} from "../../src/host/index.ts";
import { createNativeFrameTransaction } from "../../src/host/native-frame-transaction.ts";

export const HASH = "a".repeat(64);

export function route(): RouteEvidence {
  return {
    routeId: "factory-route",
    routeGeneration: "1",
    observedAt: "1",
    topology: [
      {
        kind: "terminal",
        name: "factory-terminal",
        version: "0.1",
        configurationHash: HASH,
      },
    ],
  };
}

export function resource(): ResourceProfile {
  return {
    profileId: "factory-test",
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

export const terminalResourceProfile: TerminalResourceProfile = {
  profileId: "terminal-only",
  revision: "0.1",
  outputBytes: 4_096,
  terminalOperations: 256,
  writeBoundaries: 256,
};

export function advancedInputs(): Readonly<{
  readonly assembly: NodeTerminalAppAdvancedAssembly;
  readonly host: NodeTerminalHost;
}> {
  const terminalRoute = route();
  const capabilities = new CapabilityLedger({
    route: terminalRoute.routeId,
    routeGeneration: terminalRoute.routeGeneration,
  });
  const writer = new SerializedWriter(emptySink());
  const session = new TerminalSession({
    parser: new TerminalInputDecoder({ routeGeneration: terminalRoute.routeGeneration }),
    writer,
    modes: new ModeLeaseManager(),
    routeGeneration: terminalRoute.routeGeneration,
    surfaceId: "factory-test",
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
  const handle: NodeTerminalHandle = {
    open: () => ({ outcome: "opened" }),
    read: () => ({ outcome: "eof" }),
    close: () => ({ outcome: "closed" }),
  };
  const routeConfiguration = {
    kind: "posix-tty" as const,
    adapterVersion: "0.1" as const,
    configurationRevision: "0.1" as const,
    route: terminalRoute,
    profile: {
      kind: "posix-tty" as const,
      revision: "0.1" as const,
      terminfoProfile: "xterm-256color",
    },
  };
  const teardown = {
    scheduler: {
      schedule: () => ({ expired: new Promise<void>(() => undefined), cancel: () => undefined }),
    },
    timeoutMs: 5_000,
  };
  const assembly: NodeTerminalAppAdvancedAssembly = Object.freeze({
    adapter: POSIX_TTY_ADAPTER,
    capabilities,
    clock: { now: () => 0 },
    handle,
    probes,
    profile: { kind: "terminfo" as const, name: "xterm-256color" },
    routeConfiguration,
    selection: {
      kind: "posix-tty" as const,
      adapter: POSIX_TTY_ADAPTER,
      profile: { kind: "terminfo" as const, name: "xterm-256color" },
      rawMode: true,
      modes: { alternateScreen: true, bracketedPaste: true, cursor: true, mouse: true },
    },
    session,
    stdio: null,
    teardown,
    writer,
  });
  const host = new NodeTerminalHost({
    adapter: assembly.adapter,
    capabilities: assembly.capabilities,
    clock: assembly.clock,
    handle: assembly.handle,
    probes: assembly.probes,
    route: assembly.routeConfiguration,
    session: assembly.session,
    teardown: assembly.teardown,
  });
  return Object.freeze({ assembly, host });
}

export function inputs(): Readonly<{
  readonly host: NodeTerminalHost;
  readonly session: TerminalSession;
}> {
  const injected = advancedInputs();
  return Object.freeze({ host: injected.host, session: injected.assembly.session });
}

export function advancedOptions(
  assembly: NodeTerminalAppAdvancedAssembly,
): NodeTerminalAppFactoryOptions<string, string> {
  return {
    advanced: assembly,
    renderRoot: () => frame(),
    resourceProfile: resource(),
    source: {
      getSnapshot: () => "root",
      render: (state: string) => state,
      subscribe: () => () => undefined,
    },
  };
}

export function withUnsupportedPosixProfile(
  assembly: NodeTerminalAppAdvancedAssembly,
): NodeTerminalAppAdvancedAssembly {
  if (assembly.routeConfiguration.kind !== "posix-tty" || assembly.selection.kind !== "posix-tty") {
    throw new Error("advanced fixture did not select a POSIX route");
  }
  return {
    ...assembly,
    routeConfiguration: {
      ...assembly.routeConfiguration,
      profile: {
        kind: "posix-tty" as const,
        revision: "0.1" as const,
        terminfoProfile: "vt100",
      },
    },
    selection: {
      ...assembly.selection,
      profile: { kind: "terminfo" as const, name: "vt100" },
    },
  };
}

export function alternateProbe(capabilities: CapabilityLedger): ProbeBroker {
  return new ProbeBroker({
    ledger: capabilities,
    parserLeases: {
      acquire(context) {
        return Object.freeze({ ...context, release: () => undefined });
      },
    },
    querySink: { send: () => undefined },
  });
}

export function emptySink(): WriterSink {
  return {
    write: (bytes, offset) => ({ status: "accepted", acceptedBytes: bytes.byteLength - offset }),
    close: () => undefined,
  };
}

export function interaction(): InputInteractionHost {
  return new InputInteractionHost({
    commands: new CommandRegistry(),
    dispatcher: new EventDispatcher(),
    focus: new FocusManager(),
    hitTester: new HitTester(),
  });
}

export class FactoryInput extends EventEmitter implements StdioInputStream {
  columns = 80;
  isTTY = true;
  isRaw = false;
  onResume: (() => void) | undefined;
  rows = 24;

  pause(): this {
    return this;
  }

  resume(): this {
    this.onResume?.();
    return this;
  }

  setRawMode(enabled: boolean): this {
    this.isRaw = enabled;
    return this;
  }
}

export class NoRawInput extends EventEmitter implements StdioInputStream {
  isTTY = true;

  pause(): this {
    return this;
  }

  resume(): this {
    return this;
  }
}

export class ThrowingTTYInput extends EventEmitter implements StdioInputStream {
  get isTTY(): boolean {
    throw new Error("tty probe failed");
  }

  pause(): this {
    return this;
  }

  resume(): this {
    return this;
  }
}

export class FactoryOutput extends EventEmitter implements StdioOutputStream {
  isTTY = true;
  columns: number | undefined = 80;
  rows: number | undefined = 24;
  readonly bytes: number[] = [];

  write(bytes: Uint8Array, callback?: (error?: Error) => void): boolean {
    this.bytes.push(...bytes);
    callback?.();
    return true;
  }
}

export class FactoryJobControlSource {
  readonly #listeners = new Map<string, Set<() => void>>();

  on(event: string, listener: () => void): void {
    const listeners = this.#listeners.get(event) ?? new Set<() => void>();
    listeners.add(listener);
    this.#listeners.set(event, listeners);
  }

  removeListener(event: string, listener: () => void): void {
    this.#listeners.get(event)?.delete(listener);
  }

  emit(event: string): void {
    for (const listener of this.#listeners.get(event) ?? []) listener();
  }

  listenerCount(event: string): number {
    return this.#listeners.get(event)?.size ?? 0;
  }
}

export function factoryOptions(input: StdioInputStream, output: StdioOutputStream) {
  return {
    input,
    output,
    renderRoot: () => frame(),
    resourceProfile: resource(),
    source: {
      getSnapshot: () => "root",
      render: (state: string) => state,
      subscribe: () => () => undefined,
    },
  };
}

export function requireAddedResizeListener(listenersBefore: readonly unknown[]): () => void {
  const listener = process
    .listeners("SIGWINCH")
    .find((candidate) => !listenersBefore.includes(candidate));
  if (listener === undefined) throw new Error("expected a standard resize listener");
  return () => {
    Reflect.apply(listener, process, []);
  };
}

export function withProcessEnvironment(
  values: Readonly<{ readonly noColor?: string; readonly term?: string }>,
  callback: () => void,
): void {
  const previousNoColor = process.env.NO_COLOR;
  const previousTerm = process.env.TERM;
  try {
    if (values.noColor === undefined) delete process.env.NO_COLOR;
    else process.env.NO_COLOR = values.noColor;
    if (values.term === undefined) delete process.env.TERM;
    else process.env.TERM = values.term;
    callback();
  } finally {
    if (previousNoColor === undefined) delete process.env.NO_COLOR;
    else process.env.NO_COLOR = previousNoColor;
    if (previousTerm === undefined) delete process.env.TERM;
    else process.env.TERM = previousTerm;
  }
}

export async function withSshTty(callback: () => Promise<void>): Promise<void> {
  const previousSshTty = process.env.SSH_TTY;
  try {
    process.env.SSH_TTY = "/dev/pts/9";
    await callback();
  } finally {
    if (previousSshTty === undefined) delete process.env.SSH_TTY;
    else process.env.SSH_TTY = previousSshTty;
  }
}

export function frame(): CellFrame {
  const spanId = "0";
  return {
    spec: { contractId: "CellFrame", revision: "0.6" },
    frameId: "1",
    sceneRevision: "1",
    columns: 1,
    rows: 1,
    unicodeProfileHash: HASH,
    themeProfileHash: HASH,
    cursor: null,
    styles: [{ id: "0", foreground: "default", background: "default", attributes: [] }],
    links: [],
    spans: [
      {
        id: spanId,
        row: 0,
        startColumn: 0,
        width: 1,
        text: "x",
        styleId: "0",
        linkId: null,
        semanticOwner: "0",
        hitOwner: null,
        sourceStart: null,
        sourceEnd: null,
      },
    ],
    cells: [{ kind: "head", spanId }],
    frameHash: HASH,
  };
}

export function acceptedRoute(runtime: NodeTerminalApp<string, string>): RouteEvidence {
  const accepted = runtime.host.snapshot.acceptedRoute;
  if (accepted === null) throw new Error("expected an accepted route");
  return accepted.route;
}

export function requireStdioHandle(runtime: NodeTerminalApp<string, string>): StdioTerminalHandle {
  const handle = runtime.stdio?.handle;
  if (!(handle instanceof StdioTerminalHandle))
    throw new Error("expected the standard stdio handle");
  return handle;
}

export function transaction(runtime: NodeTerminalApp<string, string>): TerminalTransaction {
  return createNativeFrameTransaction({
    transactionId: "2",
    frame: frame(),
    routeEvidence: acceptedRoute(runtime),
    capabilitySnapshot: runtime.capabilities.snapshot.capabilities,
    resourceProfile: resource(),
    modeEpoch: runtime.session.snapshot.mode.epoch,
  });
}

export const ambientTerminalEnvironment = {
  COLORTERM: process.env.COLORTERM,
  NO_COLOR: process.env.NO_COLOR,
  SSH_TTY: process.env.SSH_TTY,
  STY: process.env.STY,
  TERM: process.env.TERM,
  TMUX: process.env.TMUX,
  ZELLIJ: process.env.ZELLIJ,
} as const;
