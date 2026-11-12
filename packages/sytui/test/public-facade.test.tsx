import { createElement, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRenderContext } from "../src/react/index.ts";
import {
  Button,
  Image,
  type SytuiAdvancedAppOptions,
  type SytuiCommandInvocation,
  type SytuiInputBinding,
  type SytuiInteractionOptions,
  type SytuiProcessSignal,
  type SytuiSignalPolicy,
} from "../src/index.ts";
import { registerLoadedNativeSession } from "../src/host/native.ts";
import { nativeOutputCommitCall } from "../src/host/native-cell-opacity-error.ts";
import type { UIActionContext } from "../src/jsx/index.ts";
import { createVirtualScreen } from "./host/virtual-screen.ts";
import { FramedFakeNativeSession } from "./native-facade-fixtures.ts";
import {
  appOptions,
  assertNoInternalFacadeFields,
  collectPublicErrors,
  DeferredOutput,
  ESC,
  EXPECTED_OWNED_SIGNAL_CLEANUP,
  namedNodeId,
  required,
  requireAggregateFailure,
  requirePublicError,
  resourceProfile,
  TestInput,
  TestOutput,
  TestProcessHooks,
  waitForFrames,
  waitForInput,
  type PublicAppAssemblyLeak,
  type PublicFacadeAssemblyLeak,
  type PublicFacadeFlatHostLeak,
  type PublicLifecycleAssemblyLeak,
  type PublicRenderAssemblyLeak,
} from "./public-facade-fixtures.ts";
import { createSourceApp, runSourceApp } from "../src/host-app.ts";
import { createHostedApp } from "../src/react-app.ts";
import {
  createTestFrameSource,
  staticSource,
  type TestFrameSource,
} from "./support/host-source.ts";
import type { SourceAppOptions } from "../src/host-source.ts";

const READY = "ready";
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAECAIAAAA8r+mnAAAAFElEQVR4nGP4z8AAR0jM/wzUkwAAOn4f4QhCQp4AAAAASUVORK5CYII=";

function ready(): TestFrameSource<null> {
  return staticSource(createElement("text", null, READY));
}

/** A ready source whose subscription and disposal order is recorded. */
function trackedSource(events: string[]): TestFrameSource<null> {
  const base = ready();
  return Object.freeze({
    ...base,
    subscribe: (listener: () => void): (() => void) => {
      events.push("subscribe");
      const unsubscribe = base.subscribe(listener);
      return (): void => {
        events.push("unsubscribe");
        unsubscribe();
      };
    },
    dispose: (): void => {
      events.push("dispose");
      base.dispose();
    },
  });
}

/** A ready source that fails to dispose after releasing what it owns. */
function failingDisposeSource(failure: Error): TestFrameSource<null> {
  const base = ready();
  return Object.freeze({
    ...base,
    dispose: (): void => {
      base.dispose();
      throw failure;
    },
  });
}

function styledText(className: string): TestFrameSource<null> {
  return staticSource(createElement("text", { className }, "styled"));
}

function Viewport(props: {
  readonly seen: Array<Readonly<{ readonly columns: number; readonly rows: number }>>;
}): ReactElement {
  const { viewport } = useRenderContext();
  props.seen.push(viewport);
  return createElement("text", null, "viewport");
}

function Failing(props: { readonly failed: boolean; readonly label: string }): ReactElement {
  if (props.failed) throw new Error("source refresh failed");
  return createElement("text", null, props.label);
}

function environmentOptions(input: TestInput, output: TestOutput, environment: object) {
  return {
    ...appOptions(input, output),
    advanced: { ...appOptions(input, output).advanced, environment },
  } as SourceAppOptions<null>;
}

function cellsOf(output: TestOutput) {
  const screen = createVirtualScreen(output.columns, output.rows);
  screen.apply(Uint8Array.from(output.bytes));
  return screen.snapshot();
}

function outputText(output: TestOutput): string {
  return new TextDecoder().decode(Uint8Array.from(output.bytes));
}

const STYLED = "font-bold text-cyan-500 bg-black";

describe("sytui public facade", () => {
  beforeEach(() => {
    vi.stubEnv("COLORTERM", "");
    vi.stubEnv("NO_COLOR", "");
    vi.stubEnv("TERM", "xterm-256color");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("accepts ordinary void command observers without exposing host callback contracts", () => {
    const calls: SytuiCommandInvocation[] = [];
    const onCommand = (invocation: SytuiCommandInvocation): void => {
      calls.push(invocation);
    };
    const onCommandAsync = (invocation: SytuiCommandInvocation): Promise<void> => {
      calls.push(invocation);
      return Promise.resolve();
    };
    const options = { onCommand, onCommandAsync } satisfies SytuiInteractionOptions;

    expect(options.onCommand).toBe(onCommand);
    expect(options.onCommandAsync).toBe(onCommandAsync);
    expect(calls).toEqual([]);
  });

  it("keeps the assembled host boundaries out of the public app type", async () => {
    assertNoInternalFacadeFields<PublicAppAssemblyLeak>(null);
    assertNoInternalFacadeFields<PublicFacadeAssemblyLeak>(null);
    assertNoInternalFacadeFields<PublicRenderAssemblyLeak>(null);
    assertNoInternalFacadeFields<PublicLifecycleAssemblyLeak>(null);
    assertNoInternalFacadeFields<Extract<"SIGTSTP", SytuiProcessSignal>>(null);
    const callerPolicy: SytuiSignalPolicy = "caller";
    expect(callerPolicy).toBe("caller");
    const app = createSourceApp({ source: ready() });
    expect(app).not.toHaveProperty("app");
    expect(app).not.toHaveProperty("host");
    expect(app).not.toHaveProperty("writer");
    expect(Object.getOwnPropertyNames(app).toSorted()).toEqual([
      "capabilities",
      "clipboard",
      "close",
      "dispose",
      "interaction",
      "invalidate",
      "keymap",
      "lastError",
      "run",
      "snapshot",
      "start",
      "step",
      "styleEnvironment",
      "textSelection",
      "whenIdle",
    ]);
    await app.dispose();
  });

  it("keeps host integration controls behind the advanced boundary", () => {
    assertNoInternalFacadeFields<PublicFacadeFlatHostLeak>(null);
    const semanticOptions = {
      actions: {},
      inputBindings: [],
      render: { defaultViewport: { columns: 80, rows: 24 } },
      source: styledText(STYLED),
      styleEnvironment: { ascii: true },
    } satisfies SourceAppOptions<null>;
    const advancedOptions = {
      environment: { inputIsTTY: true, outputIsTTY: true, platform: "linux" },
      input: new TestInput(),
      output: new TestOutput(),
      resourceProfile,
    } satisfies SytuiAdvancedAppOptions;
    const options = {
      ...semanticOptions,
      advanced: advancedOptions,
    } satisfies SourceAppOptions<null>;

    expect(options.source.getSnapshot()).toBe(null);
    expect(options.advanced?.environment?.platform).toBe("linux");
  });

  it("routes createSourceApp through a borrowed native session without disposing it", async () => {
    const session = new FramedFakeNativeSession();
    registerLoadedNativeSession(session);
    const input = new TestInput();
    const output = new TestOutput();
    const app = createSourceApp({
      ...appOptions(input, output, { nativeSession: session }),
    });

    await app.start();
    expect(session.commits.length).toBeGreaterThan(0);
    expect(input.listenerCount("data")).toBe(1);
    expect(output.listenerCount("resize")).toBe(1);
    expect(input.rawCalls).toEqual([]);
    expect(output.bytes).toEqual([]);
    await app.close();

    expect(input.listenerCount("data")).toBe(0);
    expect(output.listenerCount("resize")).toBe(0);
    expect(session.isDisposed()).toBe(false);
    session.dispose();
  });

  it("preserves native cursor write failures during startup", async () => {
    const marker =
      "SYTUI_NAPI_INVALID_INPUT: SYTUI_NATIVE_CURSOR_CAPABILITY_REQUIRED: " +
      "private route=password=do-not-forward";
    const session = new FramedFakeNativeSession();
    registerLoadedNativeSession(session);
    const commit = vi.spyOn(session, "commitWithContext").mockImplementation(() =>
      nativeOutputCommitCall(() => {
        throw new Error(marker);
      }),
    );
    const factory = vi.fn<() => FramedFakeNativeSession>(() => session);
    const input = new TestInput();
    const output = new TestOutput();
    const app = createSourceApp({ ...appOptions(input, output, { nativeSession: factory }) });

    const failure = await app.start().then(
      () => null,
      (cause: unknown) => cause,
    );
    expect(factory).toHaveBeenCalledOnce();
    expect(commit).toHaveBeenCalledOnce();
    const publicError = requirePublicError(failure);

    expect(publicError).toMatchObject({
      code: "SYTUI_APP_WRITE_FAILURE",
      message: "physical terminal cursor capability is unavailable",
      remedy:
        "configure cursor=true with a capability route bound to the current native route, or select a plain streaming profile",
    });
    expect(JSON.stringify(publicError)).not.toContain(marker);
    expect(session.commits).toEqual([]);
    expect(session.disposeCalls()).toBe(1);
    expect(input.listenerCount("data")).toBe(0);
    expect(output.listenerCount("resize")).toBe(0);
    expect(app.snapshot).toMatchObject({ state: "closed", framesWritten: 0 });
  });

  it("runs a native session without enabling host job control by default", async () => {
    const session = new FramedFakeNativeSession();
    registerLoadedNativeSession(session);
    const input = new TestInput();
    const output = new TestOutput();
    const processHooks = new TestProcessHooks();
    const running = runSourceApp(
      appOptions(input, output, {
        nativeSession: session,
        interrupts: { process: processHooks },
      }),
    );

    await waitForInput(input);
    expect(processHooks.listenerCount("SIGTSTP")).toBe(0);
    processHooks.emit("SIGTERM");

    await expect(running).resolves.toMatchObject({ outcome: "terminated", signal: "SIGTERM" });
    expect(session.commits.length).toBeGreaterThan(0);
    expect(input.rawCalls).toEqual([]);
    expect(output.bytes).toEqual([]);
    expect(session.isDisposed()).toBe(false);
    session.dispose();
  });

  it("rejects explicit native job control before assembling public effects", async () => {
    const events: string[] = [];
    const session = new FramedFakeNativeSession();
    registerLoadedNativeSession(session);
    const input = new TestInput();
    const output = new TestOutput();
    const processHooks = new TestProcessHooks();
    const base = appOptions(input, output, {
      nativeSession: session,
      interrupts: { jobControl: true, process: processHooks },
    });
    const source = trackedSource(events);

    await expect(runSourceApp({ ...base, source })).rejects.toMatchObject({
      code: "SYTUI_APP_INVALID_STATE",
      message: "native terminal ownership does not provide suspend/resume restoration",
    });
    expect(events).toEqual([]);
    expect(processHooks.listenerCount("SIGINT")).toBe(0);
    expect(processHooks.listenerCount("SIGTSTP")).toBe(0);
    expect(input.listenerCount("data")).toBe(0);
    expect(input.rawCalls).toEqual([]);
    expect(output.bytes).toEqual([]);
    expect(session.isDisposed()).toBe(false);
    session.dispose();
  });

  it("rejects a headless native session before assembling host subscriptions", () => {
    const events: string[] = [];
    const source = trackedSource(events);
    const session = new FramedFakeNativeSession(true);
    registerLoadedNativeSession(session);
    const base = appOptions(new TestInput(), new TestOutput());

    expect(() =>
      createSourceApp({
        ...base,
        source,
        advanced: { ...base.advanced, nativeSession: session },
      }),
    ).toThrow("native session injection was rejected");
    expect(events).toEqual([]);
    session.dispose();
  });

  it("disposes a factory-created native session exactly once", async () => {
    const session = new FramedFakeNativeSession();
    registerLoadedNativeSession(session);
    const factory = vi.fn<() => FramedFakeNativeSession>(() => session);
    const app = createSourceApp({
      ...appOptions(new TestInput(), new TestOutput(), { nativeSession: factory }),
    });

    await app.start();
    await app.close();

    expect(factory).toHaveBeenCalledOnce();
    expect(session.disposeCalls()).toBe(1);
  });

  it("cleans up the assembled source when direct native admission is rejected", async () => {
    const events: string[] = [];
    const source = trackedSource(events);
    let controllerUnsubscribes = 0;
    const inputBinding: SytuiInputBinding = {
      nodeId: 101n,
      controller: {
        snapshot: { focused: false },
        dispatch: () => ({ ok: true, value: undefined }),
        subscribe: () => (): void => {
          controllerUnsubscribes += 1;
        },
      },
      clipboard: { capability: {} },
    };
    const base = appOptions(new TestInput(), new TestOutput());
    const invalidOptions = {
      ...base,
      inputBinding,
      source,
      advanced: { ...base.advanced, nativeSession: {} },
    };

    // @ts-expect-error invalid native session is the admission failure under test.
    expect(() => createSourceApp(invalidOptions)).toThrow("native session injection was rejected");

    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(events).toEqual(["subscribe", "unsubscribe", "dispose"]);
    expect(controllerUnsubscribes).toBe(1);
  });

  it("cleans up the assembled source when a factory session is rejected", async () => {
    const events: string[] = [];
    const source = trackedSource(events);
    const session = new FramedFakeNativeSession();
    registerLoadedNativeSession(session);
    Object.defineProperty(session, "peekOutputWithProvenance", { value: undefined });
    const factory = vi.fn<() => FramedFakeNativeSession>(() => session);
    const base = appOptions(new TestInput(), new TestOutput());
    const app = createSourceApp({
      ...base,
      source,
      advanced: { ...base.advanced, nativeSession: factory },
    });

    await expect(app.start()).rejects.toThrow("native session injection was rejected");
    expect(events).toEqual(["subscribe", "unsubscribe", "dispose"]);
    expect(factory).toHaveBeenCalledOnce();
    expect(session.disposeCalls()).toBe(1);
  });

  it("leases one injected session exclusively while the first app remains usable", async () => {
    const session = new FramedFakeNativeSession();
    registerLoadedNativeSession(session);
    const first = createSourceApp({
      ...appOptions(new TestInput(), new TestOutput(), { nativeSession: session }),
    });
    const second = createSourceApp({
      ...appOptions(new TestInput(), new TestOutput(), { nativeSession: session }),
    });

    await first.start();
    await expect(second.start()).rejects.toMatchObject({ code: "SYTUI_APP_INVALID_STATE" });
    await expect(first.invalidate()).resolves.not.toBeNull();
    await first.close();
    expect(session.isDisposed()).toBe(false);

    const replacement = createSourceApp({
      ...appOptions(new TestInput(), new TestOutput(), { nativeSession: session }),
    });
    await replacement.start();
    await replacement.close();
    session.dispose();
  });

  it("keeps committed focus while the pointer hovers or wheels elsewhere, and moves it on a press", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const app = createHostedApp({
      ...appOptions(input, output),
      element: createElement(
        "view",
        { className: "flex-col" },
        createElement(Button, { size: "sm" }, "first"),
        createElement(Button, { size: "sm" }, "second"),
      ),
    });
    await app.start();
    await app.whenIdle();
    const first = namedNodeId(app, "first");
    const second = namedNodeId(app, "second");
    const focused = (): string | null | undefined =>
      app.interaction.artifacts?.accessibility.focusedNodeId;
    const feed = async (bytes: string): Promise<void> => {
      const step = app.step();
      input.emit("data", bytes);
      await step;
      await app.whenIdle();
    };

    expect(focused()).toBe(String(first));
    await feed(`${ESC}[<35;1;2M`);
    expect(focused()).toBe(String(first));
    await feed(`${ESC}[<65;1;2M`);
    expect(focused()).toBe(String(first));
    await feed(`${ESC}[<0;1;2M`);
    await feed(`${ESC}[<0;1;2m`);
    expect(focused()).toBe(String(second));
    await app.close();
  });

  it("bridges one press across keyboard routes and the command observer with a default profile", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const presses: string[] = [];
    const observedCommands: SytuiCommandInvocation[] = [];
    const configuredOptions = appOptions(input, output);
    const { advanced, ...withoutProfile } = configuredOptions;
    const { resourceProfile: _resourceProfile, ...advancedWithoutProfile } = required(advanced);
    const app = createHostedApp({
      ...withoutProfile,
      advanced: advancedWithoutProfile,
      interactionOptions: {
        onCommand: (invocation: SytuiCommandInvocation): void => {
          observedCommands.push(invocation);
        },
      },
      element: createElement(
        Button,
        { onPress: (event) => presses.push(event.pointerType) },
        "run",
      ),
    });

    await app.start();
    await app.whenIdle();
    await app.interaction.dispatchAsync({
      key: "enter",
      modifiers: [],
      routeGeneration: "1",
      type: "key",
    });
    await app.whenIdle();

    expect(presses).toEqual(["keyboard"]);
    expect(observedCommands).toHaveLength(1);
    await app.close();
  });

  it("pins a deferred public action to its original command and handler", async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const calls: Array<Readonly<{ readonly handler: string; readonly nodeId: string }>> = [];
    const firstHandler = (context: UIActionContext): void => {
      calls.push({ handler: "first", nodeId: context.nodeId });
    };
    const secondHandler = (context: UIActionContext): void => {
      calls.push({ handler: "second", nodeId: context.nodeId });
    };
    const actions = {
      "first.activate": firstHandler,
      "second.activate": secondHandler,
    };
    const app = createHostedApp({
      ...appOptions(new TestInput(), new TestOutput()),
      actions,
      keymap: [
        { id: "first.activate", title: "first", source: "application", keys: "x" },
        { id: "second.activate", title: "second", source: "application", keys: "y" },
      ],
      interactionOptions: {
        onCommandAsync: async () => {
          entered.resolve();
          await release.promise;
        },
      },
      element: createElement(
        "view",
        { className: "flex-col" },
        createElement(Button, { size: "sm" }, "first"),
        createElement(Button, { size: "sm" }, "second"),
      ),
    });

    await app.start();
    await app.whenIdle();
    const focused = String(app.interaction.snapshot.focusedNodeId);
    const pending = app.interaction.dispatchAsync({
      key: "x",
      modifiers: [],
      routeGeneration: "1",
      type: "key",
    });
    await entered.promise;
    const queued = app.interaction.dispatchBatchAsync([
      { key: "y", modifiers: [], routeGeneration: "1", type: "key" },
    ]);
    await expect(Promise.race([queued.then(() => true), Promise.resolve(false)])).resolves.toBe(
      false,
    );
    actions["first.activate"] = secondHandler;
    release.resolve();

    await expect(pending).resolves.toMatchObject({ ok: true, value: { handled: true } });
    await expect(queued).resolves.toMatchObject([{ ok: true, value: { handled: true } }]);
    expect(calls).toEqual([
      { handler: "first", nodeId: focused },
      { handler: "second", nodeId: focused },
    ]);
    await app.close();
  });

  it("delegates lifecycle and terminal output to the Node host", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const app = createSourceApp({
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
      },
      source: ready(),
    });

    const started = await app.start();
    const closed = await app.close();

    expect(started.framesWritten).toBe(1);
    expect(closed.outcome).toBe("closed");
    expect(output.bytes.length).toBeGreaterThan(0);
  });

  it("uses a public ConPTY build witness for input, resize, and restoration", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const app = createSourceApp({
      ...appOptions(input, output),
      advanced: {
        ...appOptions(input, output).advanced,
        environment: {
          conptyBuild: { build: 17_763, major: 10, minor: 0 },
          inputIsTTY: true,
          noColor: false,
          outputIsTTY: true,
          platform: "win32",
          rawModeAvailable: true,
          term: "kitty",
        },
      },
    });

    await app.start();
    expect(input.rawCalls).toEqual([true]);
    const initialOutput = new TextDecoder().decode(Uint8Array.from(output.bytes));
    expect(initialOutput).toContain("\u001b[?1049h");
    expect(initialOutput).not.toContain("\u001b_G");

    const inputStep = app.step();
    input.emit("data", Uint8Array.from([0x78]));
    await expect(inputStep).resolves.toMatchObject({
      input: { events: [{ text: "x", type: "text" }] },
      outcome: "events",
    });

    output.columns = 40;
    output.rows = 8;
    const resizeStep = app.step();
    output.emit("resize");
    await expect(resizeStep).resolves.toMatchObject({
      input: { events: [{ columns: 40, rows: 8, type: "resize" }] },
      outcome: "events",
    });
    expect(app.interaction.snapshot.viewport).toEqual({ columns: 40, rows: 8 });

    await expect(app.close()).resolves.toMatchObject({ outcome: "closed" });
    expect(input.rawCalls).toEqual([true, false]);
    expect(input.listenerCount("data")).toBe(0);
    expect(output.listenerCount("resize")).toBe(0);
    const finalOutput = new TextDecoder().decode(Uint8Array.from(output.bytes));
    expect(finalOutput).toContain("\u001b[?1049l");
    expect(finalOutput).toContain("\u001b[?25h");
  });

  it("rejects a resize dispatched through app.interaction and leaves the viewport to the stream", async () => {
    const app = createHostedApp({
      ...appOptions(new TestInput(), new TestOutput()),
      element: createElement("text", null, "resize"),
    });
    await app.start();
    const viewport = app.interaction.snapshot.viewport;
    const resize = { type: "resize", columns: 10, rows: 8, routeGeneration: "1" } as const;
    const key = { type: "key", key: "x", modifiers: [], routeGeneration: "1" } as const;
    const rejected = {
      ok: false,
      error: { code: "interaction-event-failed", operation: "interaction.dispatch.resize" },
    };
    expect(app.interaction.dispatch(resize)).toMatchObject(rejected);
    await expect(app.interaction.dispatchAsync(resize)).resolves.toMatchObject(rejected);
    await expect(app.interaction.dispatchBatchAsync([key, resize, key])).resolves.toMatchObject([
      { ok: true },
      rejected,
      { ok: true },
    ]);
    expect(app.interaction.snapshot.viewport).toEqual(viewport);
    await app.close();
  });

  it("keeps a non-empty media request readable when ConPTY lacks Kitty evidence", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const app = createHostedApp({
      ...appOptions(input, output),
      advanced: {
        ...appOptions(input, output).advanced,
        environment: {
          conptyBuild: { build: 17_763, major: 10, minor: 0 },
          inputIsTTY: true,
          noColor: false,
          outputIsTTY: true,
          platform: "win32",
          rawModeAvailable: true,
          term: "kitty",
        },
      },
      element: createElement(Image, {
        alt: "image preview unavailable",
        bounds: { columns: 20, rows: 1 },
        source: { mimeType: "image/png", data: PNG, width: 8, height: 4 },
        cellFallback: "image preview unavai",
      }),
    });

    await app.start();
    await app.whenIdle();
    expect(outputText(output)).not.toContain("\u001b_G");
    expect(cellsOf(output).rows[0]).toBe("image preview unavai");
    await expect(app.close()).resolves.toMatchObject({ outcome: "closed" });
  });

  it("applies app style options and preserves the host NO_COLOR constraint", async () => {
    const colored = new TestOutput();
    const coloredApp = createSourceApp({
      ...appOptions(new TestInput(), colored),
      source: styledText(STYLED),
      styleEnvironment: { colorScheme: "light" },
    });
    await coloredApp.start();
    expect(cellsOf(colored).cells[0]?.[0]).toMatchObject({ bold: true });
    expect(cellsOf(colored).cells[0]?.[0]?.foreground).not.toBeNull();
    await coloredApp.close();

    const input = new TestInput();
    const output = new TestOutput();
    const app = createSourceApp({
      ...appOptions(input, output),
      advanced: {
        ...appOptions(input, output).advanced,
        environment: {
          inputIsTTY: true,
          noColor: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
      },
      source: styledText(STYLED),
      styleEnvironment: { colorScheme: "light" },
    });

    await app.start();
    const text = outputText(output);

    expect(cellsOf(output).cells[0]?.[0]).toMatchObject({
      bold: true,
      foreground: null,
      background: null,
    });
    expect(text.replaceAll(ESC, "")).not.toMatch(/\[[0-9;]*(?:38|48|3[0-7]|4[0-7])[;m]/u);
    await app.close();
  });

  it("uses one host-derived TERM=dumb environment for source and public rendering", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const app = createSourceApp({
      ...environmentOptions(input, output, {
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "dumb",
      }),
      source: styledText(STYLED),
    });

    await app.start();

    expect(app.styleEnvironment).toEqual({
      ascii: true,
      colorDepth: "monochrome",
      mouse: false,
      noColor: true,
    });
    expect(cellsOf(output).cells[0]?.[0]).toMatchObject({ foreground: null, background: null });
    await app.close();
  });

  it("uses a conservative no-color environment when the public path is non-TTY", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const app = createSourceApp({
      ...environmentOptions(input, output, {
        inputIsTTY: false,
        noColor: false,
        outputIsTTY: false,
        platform: "linux",
        rawModeAvailable: false,
        term: "xterm-256color",
      }),
      source: styledText(STYLED),
    });

    await app.start();

    expect(app.styleEnvironment).toEqual({
      ascii: true,
      colorDepth: "monochrome",
      mouse: false,
      noColor: true,
    });
    await app.close();
  });

  it("rejects public style overrides that contradict host evidence", () => {
    const firstInput = new TestInput();
    const firstOutput = new TestOutput();
    expect(() =>
      createSourceApp({
        ...appOptions(firstInput, firstOutput),
        advanced: {
          ...appOptions(firstInput, firstOutput).advanced,
          environment: {
            inputIsTTY: true,
            noColor: false,
            outputIsTTY: true,
            platform: "linux",
            rawModeAvailable: true,
            term: "dumb",
          },
        },
        source: ready(),
        styleEnvironment: { ascii: false },
      }),
    ).toThrowError(expect.objectContaining({ code: "SYTUI_APP_INVALID_STATE" }));

    const secondInput = new TestInput();
    const secondOutput = new TestOutput();
    expect(() =>
      createSourceApp({
        ...appOptions(secondInput, secondOutput),
        advanced: {
          ...appOptions(secondInput, secondOutput).advanced,
          environment: {
            inputIsTTY: false,
            noColor: false,
            outputIsTTY: false,
            platform: "linux",
            rawModeAvailable: false,
            term: "xterm-256color",
          },
        },
        source: ready(),
        styleEnvironment: { mouse: true },
      }),
    ).toThrowError(expect.objectContaining({ code: "SYTUI_APP_INVALID_STATE" }));
  });

  it("repaints source updates through the canonical renderer", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const source = createTestFrameSource({
      initialState: { label: "before" },
      render: (state) => createElement("text", null, state.label),
    });
    const app = createSourceApp({ ...appOptions(input, output), source });

    await app.start();
    source.setState({ label: "after" });
    await app.whenIdle();

    expect(app.snapshot).toMatchObject({ framesWritten: 2, state: "active" });
    expect(cellsOf(output).rows[0]).toMatch(/^after/);
    await app.close();
  });

  it("repaints source updates while the public run waits for terminal input", async () => {
    const input = new TestInput();
    const output = new DeferredOutput();
    const source = createTestFrameSource({
      initialState: { label: "before" },
      render: (state) => createElement("text", null, state.label),
    });
    const app = createSourceApp({ ...appOptions(input, output), source });
    const running = app.run();

    await app.start();
    await waitForInput(input);
    output.block();
    source.setState({ label: "after" });
    await output.writeStarted.promise;
    output.release();
    await app.whenIdle();
    await waitForFrames(app, 2);

    expect(cellsOf(output).rows[0]).toMatch(/^after/);
    input.emit("data", Uint8Array.from([0x03]));
    await expect(running).resolves.toMatchObject({ outcome: "closed", signal: "interrupt" });
    expect(input.isRaw).toBe(false);
    expect(input.listenerCount("data")).toBe(0);
  });

  it("rejects a source refresh failure instead of reporting a quit", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const source = createTestFrameSource({
      initialState: { failed: false },
      render: (state) => createElement(Failing, { failed: state.failed, label: "before" }),
    });
    const app = createSourceApp({ ...appOptions(input, output), source });
    const running = app.run();

    await waitForInput(input);
    await app.whenIdle();
    await waitForFrames(app, 1);
    source.setState({ failed: true });

    await expect(running).rejects.toMatchObject({ code: "SYTUI_APP_RENDER_FAILURE" });
    expect(input.isRaw).toBe(false);
    expect(input.listenerCount("data")).toBe(0);
  });

  it("returns a failed close report after public output fails", async () => {
    const input = new TestInput();
    const outputFailure = new Error("injected public output failure");
    const output = new (class extends TestOutput {
      #writer = (bytes: Uint8Array): boolean => TestOutput.prototype.write.call(this, bytes);

      override write(bytes: Uint8Array): boolean {
        return this.#writer(bytes);
      }

      fail(): void {
        this.#writer = () => {
          throw outputFailure;
        };
      }
    })();
    const source = createTestFrameSource({
      initialState: { label: "before" },
      render: (state) => createElement("text", null, state.label),
    });
    const app = createSourceApp({ ...appOptions(input, output), source });

    await app.start();
    output.fail();
    source.setState({ label: "after" });
    await expect(app.whenIdle()).rejects.toBeInstanceOf(AggregateError);
    const report = await app.close();

    expect(["failed", "uncertain"]).toContain(report.outcome);
    expect(report.issues).toContainEqual(
      expect.objectContaining({ outcome: "failed", stage: "session" }),
    );
    expect(input.listenerCount("data")).toBe(0);
    expect(input.listenerCount("end")).toBe(0);
    expect(output.listenerCount("error")).toBe(0);
    expect(output.listenerCount("close")).toBe(0);
    expect(output.listenerCount("resize")).toBe(0);
  });

  it("reports source disposal failure after restoring terminal ownership", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const disposalError = new Error("source disposal failed");
    const app = createSourceApp({
      ...appOptions(input, output),
      source: failingDisposeSource(disposalError),
    });
    const running = app.run();

    await waitForInput(input);
    input.emit("data", Uint8Array.from([0x03]));

    const failure = await running.then(
      () => null,
      (cause: unknown) => cause,
    );
    const publicFailure = requirePublicError(failure);
    expect(publicFailure).not.toBe(disposalError);
    expect(publicFailure.code).toBe("SYTUI_APP_FAILURE");
    expect(publicFailure.message).toBe(disposalError.message);
    expect(publicFailure.cause).toContain(disposalError.message);
    expect(publicFailure.redacted).toBe(true);
    expect(input.isRaw).toBe(false);
    expect(input.listenerCount("data")).toBe(0);
    expect(output.listenerCount("resize")).toBe(0);
  });

  it("surfaces source cleanup from an awaited public close", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const disposalError = new Error("source close cleanup failed");
    const app = createSourceApp({
      ...appOptions(input, output),
      source: failingDisposeSource(disposalError),
    });

    await app.start();
    const failure = await app.close().then(
      () => null,
      (cause: unknown) => cause,
    );
    const publicFailure = requirePublicError(failure);
    expect(publicFailure).not.toBe(disposalError);
    expect(publicFailure.code).toBe("SYTUI_APP_FAILURE");
    expect(publicFailure.message).toBe(disposalError.message);
    expect(publicFailure.cause).toContain(disposalError.message);
    expect(publicFailure.redacted).toBe(true);
    expect(input.isRaw).toBe(false);
    expect(input.listenerCount("data")).toBe(0);
    expect(output.listenerCount("resize")).toBe(0);
  });

  it("surfaces source cleanup from an awaited public dispose", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const disposalError = new Error("source dispose cleanup failed");
    const app = createSourceApp({
      ...appOptions(input, output),
      source: failingDisposeSource(disposalError),
    });

    await app.start();
    const failure = await app.dispose().then(
      () => null,
      (cause: unknown) => cause,
    );
    const publicFailure = requirePublicError(failure);
    expect(publicFailure).not.toBe(disposalError);
    expect(publicFailure.code).toBe("SYTUI_APP_FAILURE");
    expect(publicFailure.message).toBe(disposalError.message);
    expect(publicFailure.cause).toContain(disposalError.message);
    expect(publicFailure.redacted).toBe(true);
    expect(input.isRaw).toBe(false);
    expect(input.listenerCount("data")).toBe(0);
    expect(output.listenerCount("resize")).toBe(0);
  });

  it("passes the live terminal viewport to rendered components", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const seen: Array<Readonly<{ readonly columns: number; readonly rows: number }>> = [];
    const app = createHostedApp({
      ...appOptions(input, output),
      element: createElement(Viewport, { seen }),
    });

    await app.start();
    await app.whenIdle();
    for (const viewport of [
      { columns: 40, rows: 8 },
      { columns: 80, rows: 24 },
      { columns: 120, rows: 40 },
    ]) {
      output.columns = viewport.columns;
      output.rows = viewport.rows;
      output.emit("resize");
      await app.step();
      await app.whenIdle();
    }

    expect([
      ...new Map(
        seen.map((viewport) => [`${viewport.columns}x${viewport.rows}`, viewport]),
      ).values(),
    ]).toEqual([
      { columns: 20, rows: 4 },
      { columns: 40, rows: 8 },
      { columns: 80, rows: 24 },
      { columns: 120, rows: 40 },
    ]);
    await app.close();
  });

  it("refreshes stream dimensions that change before the first facade frame", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    output.columns = 80;
    output.rows = 24;
    const seen: Array<Readonly<{ readonly columns: number; readonly rows: number }>> = [];
    const app = createHostedApp({
      ...appOptions(input, output),
      element: createElement(Viewport, { seen }),
    });

    output.columns = 120;
    output.rows = 32;
    await app.start();
    await app.whenIdle();
    expect(seen.at(-1)).toEqual({ columns: 120, rows: 32 });
    expect(app.interaction.snapshot.viewport).toEqual({ columns: 120, rows: 32 });
    await app.close();
  });

  it("passes one explicit viewport to public interaction and the Node host", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const app = createSourceApp({
      ...appOptions(input, output),
      render: { defaultViewport: { columns: 96, rows: 28 } },
    });

    expect(app.interaction.snapshot.viewport).toEqual({ columns: 96, rows: 28 });
    await app.start();
    expect(app.interaction.snapshot.viewport).toEqual({ columns: 96, rows: 28 });
    await app.close();
  });

  it("honors explicit environment dimensions before stream dimensions", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const app = createSourceApp({
      ...appOptions(input, output),
      advanced: {
        ...appOptions(input, output).advanced,
        environment: {
          dimensions: { columns: 132, rows: 44 },
          inputIsTTY: true,
          noColor: false,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
      },
    });

    expect(app.interaction.snapshot.viewport).toEqual({ columns: 132, rows: 44 });
    await app.close();
  });

  it("uses input dimensions when output dimensions are invalid", async () => {
    const input = new TestInput();
    input.columns = 71;
    input.rows = 21;
    const output = new TestOutput();
    output.isTTY = false;
    output.columns = 0;
    output.rows = 0;
    const environment = {
      inputIsTTY: true,
      outputIsTTY: false,
      platform: "linux",
      rawModeAvailable: true,
      term: "xterm-256color",
    } as const;
    const app = createSourceApp({
      ...appOptions(input, output),
      advanced: { ...appOptions(input, output).advanced, environment },
      render: { defaultViewport: { columns: 0, rows: 0 } },
    });

    expect(app.interaction.snapshot.viewport).toEqual({ columns: 71, rows: 21 });
    await app.dispose();
  });

  it("falls back safely when output dimension getters throw", async () => {
    const input = new TestInput();
    input.columns = 73;
    input.rows = 23;
    const output = new TestOutput();
    Object.defineProperties(output, {
      columns: {
        configurable: true,
        get: () => {
          throw new Error("columns unavailable");
        },
      },
      rows: {
        configurable: true,
        get: () => {
          throw new Error("rows unavailable");
        },
      },
    });
    const environment = {
      inputIsTTY: true,
      outputIsTTY: true,
      platform: "linux",
      rawModeAvailable: true,
      term: "xterm-256color",
    } as const;
    const app = createSourceApp({
      ...appOptions(input, output),
      advanced: { ...appOptions(input, output).advanced, environment },
    });

    expect(app.interaction.snapshot.viewport).toEqual({ columns: 73, rows: 23 });
    await app.dispose();
  });

  it("disposes a started app by restoring terminal ownership", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const app = createSourceApp(appOptions(input, output));

    await app.start();
    expect(input.listenerCount("data")).toBe(1);
    expect(input.listenerCount("end")).toBe(1);
    expect(output.listenerCount("resize")).toBe(1);

    const first = app.dispose();
    const second = app.dispose();
    const [firstReport, secondReport] = await Promise.all([first, second]);
    expect(firstReport.outcome).toBe("closed");
    expect(secondReport.outcome).toBe("closed");
    expect(input.isRaw).toBe(false);
    expect(input.rawCalls).toEqual([true, false]);
    expect(input.listenerCount("data")).toBe(0);
    expect(input.listenerCount("end")).toBe(0);
    expect(input.listenerCount("error")).toBe(0);
    expect(input.listenerCount("close")).toBe(0);
    expect(output.listenerCount("resize")).toBe(0);

    const closing = outputText(output);
    expect(closing).toContain("\u001b[?2004l");
    expect(closing).toContain("\u001b[?1049l");
  });

  it("closes normally when raw Ctrl-C arrives on the input stream", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const running = runSourceApp(appOptions(input, output));

    await waitForInput(input);
    input.emit("data", Uint8Array.from([0x03]));

    await expect(running).resolves.toMatchObject({ outcome: "closed" });
    expect(input.rawCalls).toEqual([true, false]);
  });

  it("closes when Kitty Ctrl-C reports an alternate-layout key", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const running = runSourceApp(appOptions(input, output));

    await waitForInput(input);
    input.emit("data", new TextEncoder().encode(`${ESC}[1103::99;5u`));

    await expect(running).resolves.toMatchObject({ outcome: "closed", inputEvents: 1 });
    expect(input.rawCalls).toEqual([true, false]);
  });

  it("does not close when Kitty reports a Ctrl-C release", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const running = runSourceApp(appOptions(input, output));

    await waitForInput(input);
    input.emit("data", new TextEncoder().encode(`${ESC}[99;5:3u`));
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(input.rawCalls).toEqual([true]);

    input.emit("data", new TextEncoder().encode(`${ESC}[99;5u`));
    await expect(running).resolves.toMatchObject({ outcome: "closed", inputEvents: 2 });
    expect(input.rawCalls).toEqual([true, false]);
  });

  it("consumes raw Ctrl-C before interaction handlers receive it", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    let dispatched = false;
    const app = createSourceApp({
      ...appOptions(input, output),
      interactionOptions: { onKey: () => (dispatched = true) },
    });
    const running = app.run();

    await waitForInput(input);
    input.emit("data", Uint8Array.from([0x03]));

    await expect(running).resolves.toMatchObject({ outcome: "closed", inputEvents: 1 });
    expect(dispatched).toBe(false);
  });

  it("preserves an input observer failure when Ctrl-C requests close", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const callbackError = new Error("input observer failed");
    const running = runSourceApp({
      ...appOptions(input, output),
      advanced: {
        ...appOptions(input, output).advanced,
        onRead: () => {
          throw callbackError;
        },
      },
    });

    await waitForInput(input);
    input.emit("data", Uint8Array.from([0x03]));

    const failure = await running.then(
      () => null,
      (cause: unknown) => cause,
    );
    const publicFailure = requirePublicError(failure);
    expect(publicFailure).not.toBe(callbackError);
    expect(publicFailure.code).toBe("SYTUI_APP_FAILURE");
    expect(publicFailure.message).toBe(callbackError.message);
    expect(publicFailure.cause).toContain(callbackError.message);
    expect(publicFailure.redacted).toBe(true);
    expect(input.rawCalls).toEqual([true, false]);
  });

  it("owns injected process signals only while the high-level runner is active", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const processHooks = new TestProcessHooks();
    const running = runSourceApp(
      appOptions(input, output, { interrupts: { jobControl: false, process: processHooks } }),
    );

    await waitForInput(input);
    expect(processHooks.listenerCount("SIGINT")).toBe(1);
    expect(processHooks.listenerCount("SIGTERM")).toBe(1);
    processHooks.emit("SIGTERM");

    await expect(running).resolves.toMatchObject({ outcome: "terminated", signal: "SIGTERM" });
    expect(processHooks.listenerCount("SIGINT")).toBe(0);
    expect(processHooks.listenerCount("SIGTERM")).toBe(0);
    expect(input.rawCalls).toEqual([true, false]);
  });

  it("supports an explicit caller-managed process signal policy", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const processHooks = new TestProcessHooks();
    const running = runSourceApp(
      appOptions(input, output, {
        interrupts: { process: processHooks, signalPolicy: "caller" },
      }),
    );

    await waitForInput(input);
    expect(processHooks.listenerCount("SIGINT")).toBe(0);
    expect(processHooks.listenerCount("SIGTERM")).toBe(0);
    processHooks.emit("SIGTERM");
    input.emit("data", Uint8Array.from([0x03]));

    await expect(running).resolves.toMatchObject({ outcome: "closed" });
    expect(input.rawCalls).toEqual([true, false]);
  });

  it("surfaces signal cleanup failure after removing every installed listener", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const processHooks = new TestProcessHooks();
    processHooks.removeFailures.add("SIGINT");
    const running = runSourceApp(
      appOptions(input, output, { interrupts: { jobControl: false, process: processHooks } }),
    );

    await waitForInput(input);
    input.emit("data", Uint8Array.from([0x03]));

    await expect(running).rejects.toMatchObject({ name: "AggregateError" });
    expect(processHooks.removeAttempts).toEqual(EXPECTED_OWNED_SIGNAL_CLEANUP);
    expect(processHooks.listenerCount("SIGINT")).toBe(0);
    expect(processHooks.listenerCount("SIGTERM")).toBe(0);
  });

  it("reports throw-before-delete cleanup without claiming the listener was removed", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const processHooks = new TestProcessHooks();
    processHooks.throwBeforeDelete.add("SIGINT");
    const running = runSourceApp(
      appOptions(input, output, { interrupts: { jobControl: false, process: processHooks } }),
    );

    await waitForInput(input);
    input.emit("data", Uint8Array.from([0x03]));

    const failure = await running.then(
      () => null,
      (cause: unknown) => cause,
    );
    expect(requireAggregateFailure(failure).errors).toContainEqual(
      expect.objectContaining({ message: "signal cleanup failed: SIGINT" }),
    );
    expect(processHooks.removeAttempts).toEqual(EXPECTED_OWNED_SIGNAL_CLEANUP);
    expect(processHooks.listenerCount("SIGINT")).toBe(1);
    expect(processHooks.listenerCount("SIGTERM")).toBe(0);
  });

  it("disposes an app when process signal setup fails before it starts", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const registrationError = Object.freeze(new Error("signal registration failed"));
    const processHooks = new TestProcessHooks("SIGTERM", registrationError);
    processHooks.removeFailures.add("SIGINT");
    const events: string[] = [];
    const source = trackedSource(events);

    const failure = await runSourceApp({
      ...appOptions(input, output),
      advanced: {
        ...appOptions(input, output).advanced,
        interrupts: { process: processHooks },
      },
      source,
    }).then(
      () => null,
      (cause: unknown) => cause,
    );
    const publicErrors = collectPublicErrors(failure);
    expect(publicErrors).toHaveLength(2);
    expect(publicErrors.map((error) => error.message).toSorted()).toEqual([
      "signal cleanup failed: SIGINT",
      "signal registration failed",
    ]);
    expect(publicErrors.every((error) => error.redacted)).toBe(true);

    expect(processHooks.listenerCount("SIGINT")).toBe(0);
    expect(processHooks.listenerCount("SIGTERM")).toBe(0);
    expect(processHooks.removeAttempts).toEqual(["SIGINT"]);
    expect(events).toEqual(["subscribe", "unsubscribe", "dispose"]);
    expect(input.rawCalls).toEqual([]);
  });

  it("does not install process handlers when interrupt handling is opted out", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const processHooks = new TestProcessHooks();
    const running = runSourceApp(
      appOptions(input, output, { interrupts: { enabled: false, process: processHooks } }),
    );

    await waitForInput(input);
    expect(processHooks.listenerCount("SIGINT")).toBe(0);
    expect(processHooks.listenerCount("SIGTERM")).toBe(0);
    processHooks.emit("SIGINT");
    input.emit("end");

    await expect(running).resolves.toMatchObject({ outcome: "eof" });
    expect(input.rawCalls).toEqual([true, false]);
  });

  it("leaves process signal ownership with caller-managed createSourceApp", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const processHooks = new TestProcessHooks();
    const app = createSourceApp(
      appOptions(input, output, { interrupts: { process: processHooks } }),
    );

    await app.start();
    expect(processHooks.listenerCount("SIGINT")).toBe(0);
    expect(processHooks.listenerCount("SIGTERM")).toBe(0);
    await app.close();
    expect(processHooks.listenerCount("SIGINT")).toBe(0);
    expect(processHooks.listenerCount("SIGTERM")).toBe(0);
  });

  it("shares concurrent close and restores terminal modes once", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const app = createSourceApp(appOptions(input, output));
    await app.start();

    const first = app.close();
    const second = app.close();

    await Promise.all([first, second]);
    expect(input.rawCalls).toEqual([true, false]);
  });
});
