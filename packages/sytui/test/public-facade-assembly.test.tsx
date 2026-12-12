import { EventEmitter } from "node:events";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

import { FramedFakeNativeSession } from "./native-facade-fake-session.ts";
import {
  appOptions,
  assertNoInternalFacadeFields,
  ESC,
  namedNodeId,
  required,
  requirePublicError,
  resourceProfile,
  TestInput,
  TestOutput,
  TestProcessHooks,
  waitForInput,
  type PublicAppAssemblyLeak,
  type PublicFacadeAssemblyLeak,
  type PublicFacadeFlatHostLeak,
  type PublicLifecycleAssemblyLeak,
  type PublicRenderAssemblyLeak,
} from "./public-facade-fixtures.ts";
import { createSourceApp } from "../src/host-app.ts";
import { runSourceApp } from "../src/host-run.ts";
import { createHostedApp } from "../src/react-app.ts";

import type { SourceAppOptions } from "../src/host-source.ts";
import {
  PNG,
  ready,
  trackedSource,
  styledText,
  environmentOptions,
  cellsOf,
  outputText,
  STYLED,
} from "./public-facade-support.tsx";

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
    const options = {
      onCommand,
      onCommandAsync,
    } satisfies SytuiInteractionOptions;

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
      "notify",
      "run",
      "setKeymap",
      "snapshot",
      "start",
      "step",
      "styleEnvironment",
      "suspend",
      "terminalTitle",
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
    const app = createSourceApp({
      ...appOptions(input, output, { nativeSession: factory }),
    });

    const failure = await app.start().then(
      () => null,
      (cause: unknown) => cause,
    );
    expect(factory).toHaveBeenCalledOnce();
    expect(commit).toHaveBeenCalledOnce();
    const publicError = requirePublicError(failure);

    expect(publicError).toMatchObject({
      code: "SYTUI_APP_WRITE_FAILURE",
      message:
        "physical terminal cursor capability is unavailable for TERM=xterm-256color: it has no terminfo entry with cursor addressing and did not answer the cursor position report; install its terminfo (tic -x, or set TERMINFO) or set TERM=xterm-256color",
      remedy:
        "install the terminfo entry for TERM, or run from a terminal that answers the cursor position report (CSI 6n)",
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

    await expect(running).resolves.toMatchObject({
      outcome: "terminated",
      signal: "SIGTERM",
    });
    expect(session.commits.length).toBeGreaterThan(0);
    expect(input.rawCalls).toEqual([]);
    expect(output.bytes).toEqual([]);
    expect(session.isDisposed()).toBe(false);
    session.dispose();
  });

  it("drives native job control through release, stop, reacquire and repaint", async () => {
    const session = new FramedFakeNativeSession();
    registerLoadedNativeSession(session);
    const input = new TestInput();
    const output = new TestOutput();
    const signals = new EventEmitter();
    const order: string[] = [];
    const stop = vi.fn<() => void>(() => {
      order.push(`stop after [${session.terminalControl.join(",")}]`);
    });
    const app = createSourceApp({
      ...appOptions(input, output, {
        nativeSession: session,
        interrupts: {
          jobControl: true,
          jobControlSource: signals,
          jobControlStop: stop,
        },
      }),
      source: ready(),
    });
    const running = app.run();
    await waitForInput(input);
    await app.whenIdle();
    const before = session.commits.length;

    app.suspend();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(order).toEqual(["stop after [suspend]"]);
    signals.emit("SIGCONT");
    expect(session.terminalControl).toEqual(["suspend", "resume"]);
    const afterResume = session.commits.length;
    await app.whenIdle();
    expect(session.commits.length).toBeGreaterThan(Math.max(before, afterResume));

    await app.close();
    await running;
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
      ...appOptions(new TestInput(), new TestOutput(), {
        nativeSession: factory,
      }),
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

    expect(() => {
      Reflect.apply(createSourceApp, undefined, [invalidOptions]);
    }).toThrow("native session injection was rejected");

    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(events).toEqual(["subscribe", "unsubscribe", "dispose"]);
    expect(controllerUnsubscribes).toBe(1);
  });

  it("cleans up the assembled source when a factory session is rejected", async () => {
    const events: string[] = [];
    const source = trackedSource(events);
    const session = new FramedFakeNativeSession();
    registerLoadedNativeSession(session);
    Object.defineProperty(session, "peekOutputWithProvenance", {
      value: undefined,
    });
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
      ...appOptions(new TestInput(), new TestOutput(), {
        nativeSession: session,
      }),
    });
    const second = createSourceApp({
      ...appOptions(new TestInput(), new TestOutput(), {
        nativeSession: session,
      }),
    });

    await first.start();
    await expect(second.start()).rejects.toMatchObject({
      code: "SYTUI_APP_INVALID_STATE",
    });
    await expect(first.invalidate()).resolves.not.toBeNull();
    await first.close();
    expect(session.isDisposed()).toBe(false);

    const replacement = createSourceApp({
      ...appOptions(new TestInput(), new TestOutput(), {
        nativeSession: session,
      }),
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
        {
          id: "first.activate",
          title: "first",
          source: "application",
          keys: "x",
        },
        {
          id: "second.activate",
          title: "second",
          source: "application",
          keys: "y",
        },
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

    await expect(pending).resolves.toMatchObject({
      ok: true,
      value: { handled: true },
    });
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
    const resize = {
      type: "resize",
      columns: 10,
      rows: 8,
      routeGeneration: "1",
    } as const;
    const key = {
      type: "key",
      key: "x",
      modifiers: [],
      routeGeneration: "1",
    } as const;
    const rejected = {
      ok: false,
      error: {
        code: "interaction-event-failed",
        operation: "interaction.dispatch.resize",
      },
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
    expect(cellsOf(output).cells[0]?.[0]).toMatchObject({
      foreground: null,
      background: null,
    });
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
});
