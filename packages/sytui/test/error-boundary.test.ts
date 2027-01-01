import { UNAVAILABLE_TERMINAL_PROGRESS } from "../src/terminal-services/progress.ts";
import { UNAVAILABLE_NOTIFY } from "../src/terminal-services/notify.ts";
import { UNAVAILABLE_PROGRAM_STATUS_SUPPORT } from "../src/terminal-services/program-status.ts";
import { UNAVAILABLE_TERMINAL_TITLE } from "../src/terminal-services/title.ts";
import { UNAVAILABLE_WRITE_SEQUENCE } from "../src/terminal-services/write-sequence.ts";
import { UNAVAILABLE_TERMINAL_COLORS } from "../src/terminal-services/terminal-colors.ts";
import { at } from "../src/runtime/indexed.ts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppTerminalLoan, registerAppTerminalLoan } from "../src/app-terminal-loan.ts";
import { adaptPublicFailure } from "../src/error-boundary.ts";
import { adaptPublicApp, adaptPublicPromise } from "../src/public-app-boundary.ts";
import { NativeLoaderError, type NativeLoaderErrorCode } from "../src/host/index.ts";
import {
  isOwnedNativeCursorCapabilityError,
  nativeOutputCommitCall,
} from "../src/host/native-cell-opacity-error.ts";
import type {
  SytuiApp,
  SytuiCloseReport,
  SytuiRunReceipt,
  SytuiStepReceipt,
  SytuiWriteReceipt,
  SytuiInteractionDispatchResult,
  SytuiInteractionReceipt,
  SytuiCapabilityInspection,
} from "../src/index.ts";
import { UNAVAILABLE_CLIPBOARD } from "../src/terminal-services/clipboard.ts";
import { isSytuiError, SytuiAppError, type SytuiError } from "../src/errors.ts";

const closeReport: SytuiCloseReport = {
  finishedAtMs: null,
  issues: [],
  outcome: "closed",
  startedAtMs: null,
  steps: [],
};

const writeReceipt: SytuiWriteReceipt = {
  probeError: null,
  probeReadiness: "not-requested",
};

const stepReceipt: SytuiStepReceipt = {
  events: [],
  input: { error: null, events: [], outcome: "unavailable" },
  output: writeReceipt,
  outcome: "unavailable",
};

const runReceipt: SytuiRunReceipt = {
  close: closeReport,
  error: null,
  framesWritten: 0,
  inputEvents: 0,
  outcome: "unavailable",
  signal: null,
  steps: 0,
};

const capabilities: SytuiCapabilityInspection = {
  snapshot: {
    route: "test",
    routeGeneration: "0",
    epoch: "0",
    records: [],
    evidence: [],
    quarantinedObservations: 0,
  },
  pointer: {
    feature: "mouse",
    state: "unknown",
    contactPolicy: "single-primary",
    record: {
      feature: "mouse",
      state: "unknown",
      route: "test",
      routeGeneration: "0",
      epoch: "0",
      source: "environment",
      observedAt: "0",
      recognition: "unknown",
      modeState: "unknown",
      immediatePeer: null,
      presentationObservation: false,
      conflict: false,
      contactPolicy: "single-primary",
    },
  },
  get: () => ({
    feature: "unknown",
    state: "unknown",
    route: "test",
    routeGeneration: "0",
    epoch: "0",
    source: "environment",
    observedAt: "0",
    recognition: "unknown",
    modeState: "unknown",
    immediatePeer: null,
    presentationObservation: false,
    conflict: false,
    contactPolicy: null,
  }),
  supports: () => false,
  subscribe: () => () => undefined,
};

const NATIVE_LOADER_ERROR_CODES = [
  "SYTUI_NATIVE_ARTIFACT_INVALID",
  "SYTUI_NATIVE_ARTIFACT_MISSING",
  "SYTUI_NATIVE_ARTIFACT_INTEGRITY_FAILED",
  "SYTUI_NATIVE_PLATFORM_UNSUPPORTED",
  "SYTUI_NATIVE_API_UNSUPPORTED",
  "SYTUI_NATIVE_LOAD_FAILED",
] as const satisfies readonly NativeLoaderErrorCode[];

function createSourceApp(): SytuiApp<null> {
  return {
    snapshot: { frameId: null, framesWritten: 0, inputEvents: 0, state: "new" },
    interaction: {
      artifacts: null,
      snapshot: { focusedNodeId: null, terminalFocused: false, viewport: null },
      dispatch: () => {
        throw new Error("test interaction is not used");
      },
      dispatchAsync: () => Promise.reject(new Error("test interaction is not used")),
      dispatchBatchAsync: () => Promise.reject(new Error("test interaction is not used")),
      focus: () => {
        throw new Error("test interaction is not used");
      },
      focusOnPublish: () => {
        throw new Error("test interaction is not used");
      },
    },
    capabilities,
    notify: UNAVAILABLE_NOTIFY,
    terminalTitle: UNAVAILABLE_TERMINAL_TITLE,
    writeSequence: UNAVAILABLE_WRITE_SEQUENCE,
    terminalProgress: UNAVAILABLE_TERMINAL_PROGRESS,
    programStatusSupport: UNAVAILABLE_PROGRAM_STATUS_SUPPORT,
    terminalColors: UNAVAILABLE_TERMINAL_COLORS,
    clipboard: {
      ...UNAVAILABLE_CLIPBOARD,
      write: () =>
        Promise.resolve({
          ok: false as const,
          code: "SYTUI_CLIPBOARD_UNAVAILABLE" as const,
          message: "test app has no terminal",
        }),
    },
    keymap: null,
    setKeymap: () => undefined,
    styleEnvironment: {},
    lastError: null,
    start: () =>
      Promise.resolve({ frameId: null, framesWritten: 0, inputEvents: 0, state: "active" }),
    step: () => Promise.resolve(stepReceipt),
    run: () => Promise.resolve(runReceipt),
    close: () => Promise.resolve(closeReport),
    invalidate: () => Promise.resolve(writeReceipt),
    suspend: () => undefined,
    repaint: () => undefined,
    withTerminal: async (work) => work(),
    setMouseReporting: () => undefined,
    whenIdle: () => Promise.resolve(),
    dispose: () => Promise.resolve(closeReport),
  };
}

/** Gives `source` a terminal that lends and returns without touching anything. */
function lendableTerminal(source: SytuiApp<null>): AppTerminalLoan {
  const loan = new AppTerminalLoan(
    { lend: () => Promise.resolve({ run: async (work) => work(), end: () => true }) },
    {
      snapshot: { state: "active" },
      holdFrames: () => Promise.resolve(),
      releaseFrames: () => undefined,
      repaintInFull: () => undefined,
      interrupt: () => false,
    },
  );
  registerAppTerminalLoan(source, loan);
  return loan;
}

describe("public error boundary", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("preserves null failure sentinels in every public receipt", async () => {
    expect(adaptPublicFailure(null)).toBeNull();

    const app = adaptPublicApp(createSourceApp());
    expect(app.lastError).toBeNull();
    expect((await app.run()).error).toBeNull();

    const step = await app.step();
    expect(step.input.error).toBeNull();
    expect(step.output?.probeError).toBeNull();
    expect((await app.invalidate())?.probeError).toBeNull();
  });

  it("preserves non-public error messages and stacks without retaining source objects", async () => {
    const source = new Error("private host failure");
    const adapted = adaptPublicFailure(source);

    expect(adapted).not.toBe(source);
    expect(isSytuiError(adapted)).toBe(true);
    expect(adapted).toMatchObject({ message: "private host failure" });
    expect(adapted.cause).toContain("Error: private host failure");
    expect(adapted.stack).toContain("Caused by:");

    const app = adaptPublicApp({
      ...createSourceApp(),
      lastError: source,
      run: () => Promise.resolve({ ...runReceipt, error: source }),
      step: () =>
        Promise.resolve({
          ...stepReceipt,
          input: { ...stepReceipt.input, error: source },
          output: { ...writeReceipt, probeError: source },
        }),
      invalidate: () => Promise.resolve({ ...writeReceipt, probeError: source }),
    });

    expect(isSytuiError(app.lastError)).toBe(true);
    expect(isSytuiError((await app.run()).error)).toBe(true);
    const step = await app.step();
    expect(isSytuiError(step.input.error)).toBe(true);
    expect(isSytuiError(step.output?.probeError)).toBe(true);
    expect(isSytuiError((await app.invalidate())?.probeError)).toBe(true);
  });

  it("does not trust caller-supplied native opacity error text", () => {
    const markerText =
      "SYTUI_NAPI_INVALID_INPUT: native frame assembly failed: " +
      "SYTUI_STYLE_UNSUPPORTED_PROPERTY: opacity below 100% cannot be represented by ANSI cells; " +
      "remedy: use opacity-100 for ANSI cells or select a renderer that composites PaintIR opacity";
    const source = new Error(markerText, {
      cause: new Error(markerText),
    });
    const adapted = adaptPublicFailure(source);

    expect(adapted).not.toBe(source);
    const publicError = requirePublicError(adapted);
    expect(publicError).toMatchObject({
      code: "SYTUI_APP_FAILURE",
      message: markerText,
    });
    expect(publicError.code).not.toBe("SYTUI_STYLE_UNSUPPORTED_PROPERTY");
    expect(publicError.cause).toContain(markerText);
    expect(JSON.stringify(publicError)).toContain(markerText);
  });

  it("adapts only a branded native cursor failure with a static write remedy", () => {
    vi.stubEnv("TERM", "wezterm");
    const nativeFailure = nativeCursorFailure(
      "SYTUI_NAPI_INVALID_INPUT: SYTUI_NATIVE_CURSOR_CAPABILITY_REQUIRED: " +
        "private route=password=do-not-forward",
    );
    expect(isOwnedNativeCursorCapabilityError(nativeFailure)).toBe(true);

    const adapted = adaptPublicFailure(nativeFailure);
    expect(adapted).not.toBe(nativeFailure);
    expect(requirePublicError(adapted)).toMatchObject({
      code: "SYTUI_APP_WRITE_FAILURE",
      message: expect.stringContaining(
        "cursor capability is unavailable for TERM=wezterm:",
      ) as unknown,
      remedy: expect.stringContaining("terminfo entry for TERM") as unknown,
      redacted: true,
    });
    expect(requirePublicError(adapted).cause).toBeUndefined();
    expect(JSON.stringify(requirePublicError(adapted))).not.toContain("SYTUI_NAPI_INVALID_INPUT");
    expect(JSON.stringify(requirePublicError(adapted))).not.toContain("password=do-not-forward");

    const mixed = adaptPublicFailure(
      new AggregateError(
        [nativeFailure, new Error("database password=aggregate-secret")],
        "private aggregate details",
      ),
    );
    const members = Array.from<unknown>(requireAggregateFailure(mixed).errors);
    expect(requirePublicError(members[0])).toMatchObject({
      code: "SYTUI_APP_WRITE_FAILURE",
      message: expect.stringContaining(
        "cursor capability is unavailable for TERM=wezterm:",
      ) as unknown,
      remedy: expect.stringContaining("terminfo entry for TERM") as unknown,
    });
    expect(requirePublicError(members[1])).toMatchObject({
      code: "SYTUI_APP_FAILURE",
      message: "<redacted>",
    });
    const sanitizedMembers = members.map((member) => ({ ...requirePublicError(member) }));
    expect(JSON.stringify(sanitizedMembers)).not.toContain("aggregate-secret");
    expect(JSON.stringify(sanitizedMembers)).not.toContain("SYTUI_NAPI_INVALID_INPUT");
  });

  it("names the Windows causes of a failed start, not terminfo", () => {
    const platform = process.platform;
    Object.defineProperty(process, "platform", { value: "win32" });
    try {
      const adapted = requirePublicError(
        adaptPublicFailure(
          nativeCursorFailure(
            "SYTUI_NAPI_INVALID_INPUT: SYTUI_NATIVE_CURSOR_CAPABILITY_REQUIRED: x",
          ),
        ),
      );
      expect(adapted.message).toContain("not a console");
      expect(adapted.message).toContain("17763");
      expect(`${adapted.message} ${adapted.remedy}`).not.toMatch(/terminfo|TERM/u);
    } finally {
      Object.defineProperty(process, "platform", { value: platform });
    }
  });

  it("does not mint cursor failures from forged text, codes, accessors, or proxies", () => {
    const markerText =
      "SYTUI_NAPI_INVALID_INPUT: SYTUI_NATIVE_CURSOR_CAPABILITY_REQUIRED: " +
      "password=forged-secret";
    const forged = Object.assign(new Error(markerText), {
      code: "SYTUI_NATIVE_CURSOR_CAPABILITY_REQUIRED",
      remedy: "forged remedy",
    });
    let getterCalls = 0;
    const accessor = Object.defineProperty({}, "message", {
      configurable: false,
      get: () => {
        getterCalls += 1;
        throw new Error(markerText);
      },
    });
    const proxy = new Proxy(
      {},
      {
        getOwnPropertyDescriptor: () => {
          throw new Error(markerText);
        },
      },
    );

    for (const [source, message, cause] of [
      [forged, "<redacted>", "<redacted>"],
      [accessor, "unexpected application failure", undefined],
      [proxy, "unexpected application failure", undefined],
    ] as const) {
      const adapted = requirePublicError(adaptPublicFailure(source));
      expect(adapted.code).toBe("SYTUI_APP_FAILURE");
      expect(adapted.message).toBe(message);
      expect(adapted.cause).toBe(cause);
      expect(JSON.stringify(adapted)).not.toContain("SYTUI_NATIVE_CURSOR_CAPABILITY_REQUIRED");
      expect(JSON.stringify(adapted)).not.toContain("forged-secret");
    }
    expect(getterCalls).toBe(0);
  });

  it("keeps aggregate members that differ only by cause", () => {
    const first = new SytuiAppError({
      code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
      message: "opacity below 100% cannot be represented by ANSI cells",
      remedy: "use opacity-100",
      cause: "first native invocation",
    });
    const second = new SytuiAppError({
      code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
      message: "opacity below 100% cannot be represented by ANSI cells",
      remedy: "use opacity-100",
      cause: "second native invocation",
    });
    const adapted = adaptPublicFailure(new AggregateError([first, second], "caller aggregate"));

    expect(adapted).toBeInstanceOf(AggregateError);
    const members = Array.from<unknown>(requireAggregateFailure(adapted).errors);
    expect(members).toHaveLength(2);
    expect(requirePublicError(members[0]).cause).toBe("first native invocation");
    expect(requirePublicError(members[1]).cause).toBe("second native invocation");
  });

  it("preserves every admitted native loader code with a static redacted summary", async () => {
    for (const code of NATIVE_LOADER_ERROR_CODES) {
      const privateDetail = `private artifact detail for ${code}: password=hunter2`;
      const source = new NativeLoaderError(code, privateDetail, "/private/native/secret.node");
      const adapted = adaptPublicFailure(source);
      const publicError = requirePublicError(adapted);

      expect(publicError.code).toBe(code);
      expect(publicError.message).not.toContain(privateDetail);
      expect(publicError.cause).not.toContain(privateDetail);
      expect(JSON.stringify(publicError)).not.toContain("/private/native/secret.node");
      expect(JSON.stringify(publicError)).not.toContain("hunter2");
      expect(publicError.redacted).toBe(true);

      const app = adaptPublicApp({
        ...createSourceApp(),
        lastError: source,
        start: () => Promise.reject(source),
        run: () => Promise.resolve({ ...runReceipt, error: source }),
        step: () =>
          Promise.resolve({
            ...stepReceipt,
            input: { ...stepReceipt.input, error: source },
            output: { ...writeReceipt, probeError: source },
          }),
        invalidate: () => Promise.resolve({ ...writeReceipt, probeError: source }),
      });

      expect(requirePublicError(app.lastError).code).toBe(code);
      await expect(app.start()).rejects.toMatchObject({ code, redacted: true });
      expect(requirePublicError((await app.run()).error).code).toBe(code);
      expect(requirePublicError((await app.step()).input.error).code).toBe(code);
      expect(requirePublicError((await app.step()).output?.probeError).code).toBe(code);
      expect(requirePublicError((await app.invalidate())?.probeError).code).toBe(code);
    }
  });

  it("refuses calls a lent terminal cannot serve without reaching the app", async () => {
    const reached: string[] = [];
    const reach = <Value>(name: string, value: Value): Promise<Value> => {
      reached.push(name);
      return Promise.resolve(value);
    };
    const source: SytuiApp<null> = {
      ...createSourceApp(),
      step: () => reach("step", stepReceipt),
      run: () => reach("run", runReceipt),
      invalidate: () => reach("invalidate", writeReceipt),
      whenIdle: () => reach("whenIdle", undefined),
    };
    const loan = lendableTerminal(source);
    const app = adaptPublicApp(source);
    const lent = { code: "SYTUI_APP_TERMINAL_LENT" };

    await loan.withTerminal(async () => {
      await expect(app.step()).rejects.toMatchObject(lent);
      await expect(app.run()).rejects.toMatchObject(lent);
      await expect(app.invalidate()).rejects.toMatchObject(lent);
      await expect(app.whenIdle()).rejects.toMatchObject(lent);
    });
    expect(reached).toEqual([]);

    await app.invalidate();
    await app.step();
    expect(reached).toEqual(["invalidate", "step"]);
  });

  it("lets a frame asked for outside the work wait for the terminal", async () => {
    const working = Promise.withResolvers<void>();
    const { promise: started, resolve: start } = Promise.withResolvers<void>();
    const source = createSourceApp();
    const loan = lendableTerminal(source);
    const lending = loan.withTerminal(async () => {
      start();
      await working.promise;
    });
    await started;

    await expect(adaptPublicApp(source).invalidate()).resolves.not.toBeNull();
    working.resolve();
    await lending;
  });

  it("adapts synchronous throws from asynchronous facade methods", async () => {
    const source = new Error("private synchronous failure");
    const app = adaptPublicApp({
      ...createSourceApp(),
      start: () => {
        throw source;
      },
      interaction: {
        ...createSourceApp().interaction,
        dispatchAsync: () => {
          throw source;
        },
      },
    });

    await expect(app.start()).rejects.toMatchObject({
      code: "SYTUI_APP_FAILURE",
      message: "private synchronous failure",
    });
    await expect(
      app.interaction.dispatchAsync({ type: "key", key: "a", modifiers: [], routeGeneration: "0" }),
    ).rejects.toMatchObject({
      code: "SYTUI_APP_FAILURE",
      message: "private synchronous failure",
    });
  });

  it("canonicalizes null promise rejections instead of throwing a null value", async () => {
    await expect(adaptPublicPromise(Promise.reject(null))).rejects.toMatchObject({
      code: "SYTUI_APP_FAILURE",
      message: "unexpected application failure",
      redacted: true,
    });
  });

  it("bounds nested aggregate failures and redacts every terminal cause", () => {
    let failure: unknown = new Error("postgresql://user:password@db.example/app");
    for (let index = 0; index < 20; index += 1) {
      failure = new AggregateError([failure], "private aggregate details", {
        cause: "Authorization: Bearer nested-secret",
      });
    }

    const adapted = adaptPublicFailure(failure);
    let current = requireAggregateFailure(adapted);
    for (let depth = 0; depth < 7; depth += 1) {
      expect(current.message).toBe("SyTUI operation failed: nested aggregate failure");
      current = requireAggregateFailure(current.errors[0]);
    }

    expect(current.message).toBe("SyTUI operation failed: nested aggregate failure");
    const terminal: unknown = current.errors[0];
    expect(isSytuiError(terminal)).toBe(true);
    expect(JSON.stringify(terminal)).not.toContain("password");
  });

  it("freezes adapted aggregate members so callers cannot reintroduce host errors", () => {
    const adapted = adaptPublicFailure(
      new AggregateError([new Error("private host failure")], "private aggregate details"),
    );
    const aggregate = requireAggregateFailure(adapted);

    expect(Object.isFrozen(aggregate)).toBe(true);
    expect(Object.isFrozen(aggregate.errors)).toBe(true);
    expect(aggregate.errors[0]).toMatchObject({
      code: "SYTUI_APP_FAILURE",
      redacted: true,
    });
  });

  it("canonicalizes malformed receipts and facade getters", async () => {
    const hostileRun: SytuiRunReceipt = {
      ...runReceipt,
      get close(): SytuiCloseReport {
        throw new Error("private receipt");
      },
    };
    const app = adaptPublicApp({
      ...createSourceApp(),
      run: () => Promise.resolve(hostileRun),
      get snapshot(): SytuiApp<null>["snapshot"] {
        throw new Error("private snapshot");
      },
    });

    await expect(app.run()).rejects.toMatchObject({
      code: "SYTUI_APP_FAILURE",
      message: "private receipt",
      redacted: true,
    });
    expect(() => app.snapshot).toThrowError(
      expect.objectContaining({ code: "SYTUI_APP_FAILURE", redacted: true }),
    );
  });

  it("projects only documented fields from public receipts", async () => {
    const leaked = "private receipt field";
    const interactionEvent = {
      command: null,
      event: { type: "eof" as const, routeGeneration: "0" },
      handled: false,
      keyboard: null,
      pointer: null,
      route: "ignored" as const,
      targetId: null,
      terminalFocused: false,
      viewport: null,
      leaked,
    };
    const app = adaptPublicApp({
      ...createSourceApp(),
      run: () =>
        Promise.resolve({
          ...runReceipt,
          close: {
            ...closeReport,
            issues: [
              {
                error: null,
                outcome: "failed" as const,
                stage: "session" as const,
                leaked,
              },
            ],
            steps: [{ outcome: "completed" as const, stage: "session" as const, leaked }],
            leaked,
          },
          error: null,
          leaked,
        }),
      step: () =>
        Promise.resolve({
          ...stepReceipt,
          input: { ...stepReceipt.input, leaked },
          output: { ...writeReceipt, leaked },
          events: [interactionEvent],
          leaked,
        }),
      invalidate: () => Promise.resolve({ ...writeReceipt, leaked }),
    });

    const run = await app.run();
    expect(Object.hasOwn(run, "leaked")).toBe(false);
    expect(Object.hasOwn(run.close, "leaked")).toBe(false);
    expect(Object.hasOwn(at(run.close.issues, 0), "leaked")).toBe(false);
    expect(Object.hasOwn(at(run.close.steps, 0), "leaked")).toBe(false);

    const step = await app.step();
    expect(Object.hasOwn(step, "leaked")).toBe(false);
    expect(Object.hasOwn(step.input, "leaked")).toBe(false);
    expect(hasOwnKey(step.output, "leaked")).toBe(false);
    expect(step.events).toHaveLength(1);
    expect(hasOwnKey(step.events.at(0), "leaked")).toBe(false);
    expect(hasOwnKey(await app.invalidate(), "leaked")).toBe(false);
  });

  it("shares one aggregate traversal budget across nested branches", () => {
    expect(countAggregateNodes(adaptPublicFailure(buildAggregateTree(4)))).toBeLessThanOrEqual(128);
  });

  it("fails closed when a receipt field contains a host object", async () => {
    const privateFailure = new Error("private receipt secret");
    const hostileRun = { ...runReceipt };
    Object.defineProperty(hostileRun, "framesWritten", { value: privateFailure });
    const hostileInput = { ...stepReceipt.input };
    Object.defineProperty(hostileInput, "events", { value: [privateFailure] });
    const hostileStep = { ...stepReceipt, input: hostileInput };
    const hostileWrite = { ...writeReceipt };
    Object.defineProperty(hostileWrite, "probeReadiness", { value: privateFailure });
    const app = adaptPublicApp({
      ...createSourceApp(),
      run: () => Promise.resolve(hostileRun),
      step: () => Promise.resolve(hostileStep),
      invalidate: () => Promise.resolve(hostileWrite),
    });

    for (const [operation, message] of [
      [() => app.run(), "invalid frames written"],
      [() => app.step(), "missing receipt field routeGeneration"],
      [() => app.invalidate(), "invalid probe readiness"],
    ] as const) {
      await expect(operation()).rejects.toMatchObject({
        code: "SYTUI_APP_FAILURE",
        message,
        redacted: true,
      });
    }
  });

  it("canonicalizes successful interaction dispatch receipts", async () => {
    const event = { type: "eof" as const, routeGeneration: "0" };
    const pointer = {
      phase: "press" as const,
      column: 4,
      row: 2,
      deltaColumn: 0,
      deltaRow: 0,
      modifiers: ["control"] as const,
    };
    const command = {
      commandId: "activate",
      actionId: null,
      inputRoute: "pointer" as const,
      targetId: null,
      arguments: {},
      gesture: "activate" as const,
      button: "primary" as const,
      pointer,
    };
    const value = {
      command,
      event,
      handled: true,
      keyboard: null,
      pointer: null,
      route: "pointer" as const,
      targetId: null,
      terminalFocused: false,
      viewport: null,
      privateField: new Error("private interaction secret"),
    };
    const app = adaptPublicApp({
      ...createSourceApp(),
      interaction: {
        ...createSourceApp().interaction,
        snapshot: { focusedNodeId: null, terminalFocused: false, viewport: null },
        dispatch: () => ({ ok: true as const, value }),
        dispatchAsync: () => Promise.resolve({ ok: true as const, value }),
        dispatchBatchAsync: () => Promise.resolve([{ ok: true as const, value }]),
      },
    });

    expect(
      Object.hasOwn(requireDispatchValue(app.interaction.dispatch(event)), "privateField"),
    ).toBe(false);
    expect(
      Object.hasOwn(
        requireDispatchValue(await app.interaction.dispatchAsync(event)),
        "privateField",
      ),
    ).toBe(false);
    expect(
      Object.hasOwn(
        requireDispatchValue(at(await app.interaction.dispatchBatchAsync([event]), 0)),
        "privateField",
      ),
    ).toBe(false);
    expect(requireDispatchValue(app.interaction.dispatch(event)).command?.pointer).toEqual(pointer);
    expect(
      requireDispatchValue(await app.interaction.dispatchAsync(event)).command?.pointer,
    ).toEqual(pointer);
    expect(
      requireDispatchValue(at(await app.interaction.dispatchBatchAsync([event]), 0)).command
        ?.pointer,
    ).toEqual(pointer);
  });

  it("emits one omission sentinel for a bounded aggregate tree", () => {
    const adapted = adaptPublicFailure(
      new AggregateError(
        Array.from({ length: 1_000 }, () => new Error("private aggregate secret")),
        "private aggregate",
      ),
    );
    const aggregate = requireAggregateFailure(adapted);
    const omissions = aggregate.errors.filter(isAggregateOmission);
    expect(omissions).toHaveLength(1);
    expect(aggregate.errors).toHaveLength(17);
  });
});

function nativeCursorFailure(marker: string): unknown {
  try {
    nativeOutputCommitCall(() => {
      throw new Error(marker);
    });
  } catch (cause: unknown) {
    return cause;
  }
  throw new Error("native output commit did not reject");
}

function requireAggregateFailure(value: unknown): AggregateError {
  if (!(value instanceof AggregateError)) throw new Error("expected an aggregate failure");
  return value;
}

function requirePublicError(value: unknown): SytuiError {
  if (!isSytuiError(value)) throw new Error("expected a public SyTUI error");
  return value;
}

function requireDispatchValue(result: SytuiInteractionDispatchResult): SytuiInteractionReceipt {
  if (!result.ok) throw new Error("expected a successful interaction result");
  return result.value;
}

function isAggregateOmission(value: unknown): boolean {
  return isSytuiError(value) && value.message.startsWith("additional aggregate failures omitted");
}

function buildAggregateTree(depth: number): AggregateError {
  const members =
    depth === 0
      ? [new Error("private host failure")]
      : Array.from({ length: 16 }, () => buildAggregateTree(depth - 1));
  return new AggregateError(members, "private aggregate details");
}

function countAggregateNodes(value: unknown): number {
  if (!(value instanceof AggregateError)) return 0;
  let count = 1;
  for (const member of Array.from<unknown>(value.errors)) count += countAggregateNodes(member);
  return count;
}

function hasOwnKey(value: object | null | undefined, key: string): boolean {
  return Object.hasOwn(value ?? {}, key);
}
