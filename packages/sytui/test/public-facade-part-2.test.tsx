import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  appOptions,
  collectPublicErrors,
  DeferredOutput,
  ESC,
  EXPECTED_OWNED_SIGNAL_CLEANUP,
  requireAggregateFailure,
  requirePublicError,
  TestInput,
  TestOutput,
  TestProcessHooks,
  waitForFrames,
  waitForInput,
} from "./public-facade-fixtures.ts";
import { createSourceApp } from "../src/host-app.ts";
import { runSourceApp } from "../src/host-run.ts";
import { createHostedApp } from "../src/react-app.ts";
import { createTestFrameSource } from "./support/host-source.ts";

import {
  ready,
  trackedSource,
  failingDisposeSource,
  Viewport,
  Failing,
  cellsOf,
  outputText,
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
