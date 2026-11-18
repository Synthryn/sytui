import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type StyleEnvironment } from "../../src/core/style-types.ts";
import type { RouteEvidence } from "../../src/spec/index.ts";
import {
  CapabilityLedger,
  CONPTY_ADAPTER,
  createTerminalApp,
  createNodeTerminalApp,
  POSIX_TTY_ADAPTER,
  SerializedWriter,
  type NodeTerminalAppAdvancedAssembly,
  TerminalAppFacade,
  type TerminalAppFactoryOptions,
  type TerminalFrameRenderContext,
} from "../../src/host/index.ts";

import {
  HASH,
  route,
  resource,
  advancedInputs,
  inputs,
  advancedOptions,
  withUnsupportedPosixProfile,
  alternateProbe,
  emptySink,
  interaction,
  FactoryInput,
  NoRawInput,
  ThrowingTTYInput,
  FactoryOutput,
  factoryOptions,
  withProcessEnvironment,
  frame,
  ambientTerminalEnvironment,
} from "./terminal-factory-support.ts";

describe("terminal app factory", () => {
  beforeEach(() => {
    for (const key of Object.keys(ambientTerminalEnvironment))
      Reflect.deleteProperty(process.env, key);
  });
  afterEach(() => {
    for (const [key, value] of Object.entries(ambientTerminalEnvironment)) {
      if (value === undefined) Reflect.deleteProperty(process.env, key);
      else process.env[key] = value;
    }
  });
  it("accepts a conservative ConPTY advanced selection", () => {
    const injected = advancedInputs();
    const conptyRoute: RouteEvidence = {
      ...route(),
      topology: [
        {
          kind: "conpty",
          name: "declared-pseudoconsole",
          version: "0.1",
          configurationHash: HASH,
        },
      ],
    };
    const assembly: NodeTerminalAppAdvancedAssembly = {
      ...injected.assembly,
      adapter: CONPTY_ADAPTER,
      profile: { kind: "ansi" },
      routeConfiguration: {
        kind: "conpty",
        adapterVersion: "0.1",
        configurationRevision: "0.1",
        route: conptyRoute,
        profile: { kind: "conpty-ansi-vt", revision: "0.1" },
        build: { major: 10, minor: 0, build: 17_763 },
        teardown: { kind: "close-pseudoconsole-handle", revision: "0.1" },
      },
      selection: {
        kind: "conpty",
        adapter: CONPTY_ADAPTER,
        profile: { kind: "ansi" },
        rawMode: true,
        modes: { alternateScreen: false, bracketedPaste: false, cursor: true, mouse: false },
      },
    };

    const runtime = createNodeTerminalApp(advancedOptions(assembly));
    expect(runtime.selection).toMatchObject({
      kind: "conpty",
      profile: { kind: "ansi" },
      modes: { alternateScreen: false, bracketedPaste: false, cursor: true, mouse: false },
    });
    runtime.app.dispose();
  });

  it("rejects an advanced writer that is not owned by its session", () => {
    const injected = advancedInputs();
    const assembly = { ...injected.assembly, writer: new SerializedWriter(emptySink()) };

    expect(() => createNodeTerminalApp(advancedOptions(assembly))).toThrowError(
      expect.objectContaining({ code: "SYTUI_APP_INVALID_STATE" }),
    );
  });

  it("rejects an advanced probe broker that uses another capability ledger", () => {
    const injected = advancedInputs();
    const alternateCapabilities = new CapabilityLedger({
      route: route().routeId,
      routeGeneration: route().routeGeneration,
    });
    const assembly = {
      ...injected.assembly,
      probes: alternateProbe(alternateCapabilities),
    };

    expect(() => createNodeTerminalApp(advancedOptions(assembly))).toThrowError(
      expect.objectContaining({ code: "SYTUI_APP_INVALID_STATE" }),
    );
  });

  it("rejects an advanced route profile that disagrees with its selection", () => {
    const injected = advancedInputs();
    const assembly = {
      ...injected.assembly,
      selection: {
        ...injected.assembly.selection,
        profile: { kind: "terminfo" as const, name: "screen-256color" },
      },
    };

    expect(() => createNodeTerminalApp(advancedOptions(assembly))).toThrowError(
      expect.objectContaining({ code: "SYTUI_APP_INVALID_STATE" }),
    );
  });

  it("rejects an advanced selection that replaces its adapter identity", () => {
    const injected = advancedInputs();
    const assembly = {
      ...injected.assembly,
      selection: {
        ...injected.assembly.selection,
        adapter: { ...POSIX_TTY_ADAPTER },
      },
    };

    expect(() => createNodeTerminalApp(advancedOptions(assembly))).toThrowError(
      expect.objectContaining({ code: "SYTUI_APP_INVALID_STATE" }),
    );
  });

  it("rejects an advanced assembly with an invalid handle before mounting it", () => {
    const injected = advancedInputs();
    const assembly = {
      ...injected.assembly,
    };
    Reflect.set(assembly, "handle", null);

    expect(() => createNodeTerminalApp(advancedOptions(assembly))).toThrowError(
      expect.objectContaining({ code: "SYTUI_APP_INVALID_STATE" }),
    );
  });

  it("rejects advanced assembly mixed with factory-owned environment", () => {
    const injected = advancedInputs();

    expect(() =>
      createNodeTerminalApp({
        ...advancedOptions(injected.assembly),
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
      }),
    ).toThrowError(expect.objectContaining({ code: "SYTUI_APP_INVALID_STATE" }));
    void injected.host.close();
  });

  it("rejects standalone low-level overrides instead of mixing assemblies", () => {
    const injected = inputs();
    const mixed = {
      ...factoryOptions(new FactoryInput(), new FactoryOutput()),
      host: injected.host,
    };
    expect(() => createNodeTerminalApp(mixed)).toThrowError(
      expect.objectContaining({
        code: "SYTUI_APP_INVALID_STATE",
      }),
    );
    void injected.host.close();
  });

  it("keeps dumb and non-TTY environments control-free while NO_COLOR stays interactive", () => {
    const cases = [
      {
        environment: { term: "dumb" },
        expectedKind: "plain",
        expectedModes: {
          alternateScreen: false,
          bracketedPaste: false,
          cursor: false,
          mouse: false,
        },
        expectedProfile: { kind: "plain" },
        expectedRawMode: false,
        outputIsTTY: true,
      },
      {
        environment: { noColor: "1", term: "xterm-256color" },
        expectedKind: "posix-tty",
        expectedModes: {
          alternateScreen: true,
          bracketedPaste: true,
          cursor: true,
          mouse: true,
        },
        expectedProfile: { kind: "terminfo", noColor: true },
        expectedRawMode: true,
        outputIsTTY: true,
      },
      {
        environment: { term: "xterm-256color" },
        expectedKind: "plain",
        expectedModes: {
          alternateScreen: false,
          bracketedPaste: false,
          cursor: false,
          mouse: false,
        },
        expectedProfile: { kind: "plain" },
        expectedRawMode: false,
        outputIsTTY: false,
      },
    ] as const;

    for (const testCase of cases) {
      withProcessEnvironment(testCase.environment, () => {
        const runtime = createNodeTerminalApp({
          ...factoryOptions(new FactoryInput(), new FactoryOutput()),
          environment: {
            inputIsTTY: true,
            outputIsTTY: testCase.outputIsTTY,
            platform: "linux",
            rawModeAvailable: true,
          },
          remote: false,
        });

        expect(runtime.selection.kind).toBe(testCase.expectedKind);
        expect(runtime.selection.rawMode).toBe(testCase.expectedRawMode);
        expect(runtime.selection.modes).toEqual(testCase.expectedModes);
        expect(runtime.selection.profile).toMatchObject(testCase.expectedProfile);
        runtime.app.dispose();
      });
    }
  });

  it("does not infer an interactive input route from a TTY output", () => {
    const input = new FactoryInput();
    Object.defineProperty(input, "isTTY", { configurable: true, value: undefined });
    const runtime = createNodeTerminalApp({
      ...factoryOptions(input, new FactoryOutput()),
      environment: {
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
    });

    expect(runtime.selection.kind).toBe("plain");
    expect(runtime.selection.rawMode).toBe(false);
    runtime.app.dispose();
  });

  it("does not claim raw mode when an injected TTY lacks a raw-mode setter", () => {
    const runtime = createNodeTerminalApp({
      ...factoryOptions(new NoRawInput(), new FactoryOutput()),
      environment: {
        inputIsTTY: true,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
    });

    expect(runtime.selection).toMatchObject({
      kind: "plain",
      rawMode: false,
      modes: {
        alternateScreen: false,
        bracketedPaste: false,
        cursor: false,
        mouse: false,
      },
      profile: { kind: "plain" },
    });
    runtime.app.dispose();
  });

  it("falls back to a plain route when TTY probing throws", () => {
    const runtime = createNodeTerminalApp({
      ...factoryOptions(new ThrowingTTYInput(), new FactoryOutput()),
      environment: {
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
    });

    expect(runtime.selection).toMatchObject({
      kind: "plain",
      rawMode: false,
      profile: { kind: "plain" },
    });
    runtime.app.dispose();
  });

  it("fails closed for malformed environment TTY hints", () => {
    const options = {
      ...factoryOptions(new FactoryInput(), new FactoryOutput()),
      environment: {
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
    };
    Reflect.set(options.environment, "inputIsTTY", null);

    const runtime = createNodeTerminalApp(options);

    expect(runtime.selection).toMatchObject({ kind: "plain", rawMode: false });
    runtime.app.dispose();
  });

  it("lets explicit environment values override ambient TERM and NO_COLOR", () => {
    withProcessEnvironment({ noColor: "1", term: "dumb" }, () => {
      const runtime = createNodeTerminalApp({
        ...factoryOptions(new FactoryInput(), new FactoryOutput()),
        environment: {
          inputIsTTY: true,
          noColor: false,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "screen-256color",
        },
      });

      expect(runtime.selection.kind).toBe("posix-tty");
      expect(runtime.selection.profile).toEqual({
        kind: "terminfo",
        name: "screen-256color",
      });
      runtime.app.dispose();
    });
  });

  it("treats an empty ambient NO_COLOR value as unset", () => {
    withProcessEnvironment({ noColor: "", term: "xterm-256color" }, () => {
      const runtime = createNodeTerminalApp({
        ...factoryOptions(new FactoryInput(), new FactoryOutput()),
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
        },
        remote: false,
      });

      expect(runtime.selection.kind).toBe("posix-tty");
      expect(runtime.selection.profile).toEqual({
        kind: "terminfo",
        name: "xterm-256color",
      });
      runtime.app.dispose();
    });
  });

  it("forwards merged host style defaults to direct Node app sources", async () => {
    let seen: Readonly<StyleEnvironment> | undefined;
    const input = new FactoryInput();
    const output = new FactoryOutput();
    const base = factoryOptions(input, output);
    const runtime = createNodeTerminalApp({
      ...base,
      environment: {
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "screen-256color",
      },
      styleEnvironment: { colorScheme: "light", reducedMotion: true },
      source: {
        ...base.source,
        render: (_state: string, context?: TerminalFrameRenderContext): string => {
          seen = context?.styleEnvironment;
          return "root";
        },
      },
    });

    await runtime.app.start();

    expect(seen).toEqual({
      ascii: false,
      colorDepth: "ansi256",
      colorScheme: "light",
      mouse: false,
      noColor: false,
      reducedMotion: true,
    });
    expect(runtime.app.styleEnvironment).toBe(seen);
    await runtime.app.close();
  });

  it("does not downgrade a TTY when COLORTERM is present", () => {
    const runtime = createNodeTerminalApp({
      ...factoryOptions(new FactoryInput(), new FactoryOutput()),
      environment: {
        colorTerm: "truecolor",
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
    });

    expect(runtime.selection).toMatchObject({
      kind: "posix-tty",
      profile: { kind: "terminfo", name: "xterm-256color" },
      rawMode: true,
    });
    runtime.app.dispose();
  });

  it.each([
    {
      label: "redirected output",
      environment: {
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: false,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
    },
    {
      label: "a no-color terminal",
      environment: {
        inputIsTTY: true,
        noColor: true,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
    },
    {
      label: "TERM=dumb",
      environment: {
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "dumb",
      },
    },
  ])("defaults semantic glyphs to ASCII for $label", ({ environment }) => {
    const runtime = createNodeTerminalApp({
      ...factoryOptions(new FactoryInput(), new FactoryOutput()),
      environment,
    });

    expect(runtime.app.styleEnvironment).toMatchObject({ ascii: true });
    runtime.app.dispose();
  });

  it("keeps source-authored Unicode independent from the conservative ASCII policy", async () => {
    const authored = "authored ▸";
    let rendered: string | undefined;
    const base = factoryOptions(new FactoryInput(), new FactoryOutput());
    const runtime = createNodeTerminalApp({
      ...base,
      environment: {
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: false,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      renderRoot: (root: string) => {
        rendered = root;
        return frame();
      },
      source: {
        ...base.source,
        render: () => authored,
      },
    });

    await runtime.app.start();

    expect(runtime.app.styleEnvironment).toMatchObject({ ascii: true, noColor: true });
    expect(rendered).toBe(authored);
    await runtime.app.close();
  });

  it("rejects style overrides that claim capabilities absent from the Node route", () => {
    expect(() =>
      createNodeTerminalApp({
        ...factoryOptions(new FactoryInput(), new FactoryOutput()),
        environment: {
          inputIsTTY: true,
          outputIsTTY: false,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
        styleEnvironment: { mouse: true },
      }),
    ).toThrowError(expect.objectContaining({ code: "SYTUI_APP_INVALID_STATE" }));
  });

  it.each([
    {
      label: "redirected output",
      environment: {
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: false,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
    },
    {
      label: "a no-color terminal",
      environment: {
        inputIsTTY: true,
        noColor: true,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
    },
    {
      label: "TERM=dumb",
      environment: {
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "dumb",
      },
    },
  ])("rejects ASCII opt-outs for $label", ({ environment }) => {
    expect(() =>
      createNodeTerminalApp({
        ...factoryOptions(new FactoryInput(), new FactoryOutput()),
        environment,
        styleEnvironment: { ascii: false },
      }),
    ).toThrowError(expect.objectContaining({ code: "SYTUI_APP_INVALID_STATE" }));
  });

  it("keeps a plain fallback from accepting an interactive encoder profile", () => {
    expect(() =>
      createNodeTerminalApp({
        ...factoryOptions(new FactoryInput(), new FactoryOutput()),
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "dumb",
        },
        profile: { kind: "ansi" },
      }),
    ).toThrowError(expect.objectContaining({ code: "SYTUI_APP_INVALID_STATE" }));
  });

  it("does not let a NO_COLOR route re-enable color", () => {
    expect(() =>
      createNodeTerminalApp({
        ...factoryOptions(new FactoryInput(), new FactoryOutput()),
        environment: {
          inputIsTTY: true,
          noColor: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
        profile: { kind: "ansi" },
      }),
    ).toThrowError(expect.objectContaining({ code: "SYTUI_APP_INVALID_STATE" }));
  });

  it("rejects advanced POSIX modes that the declared terminal profile cannot prove", () => {
    const injected = advancedInputs();
    const assembly = withUnsupportedPosixProfile(injected.assembly);

    expect(() => createNodeTerminalApp(advancedOptions(assembly))).toThrowError(
      expect.objectContaining({ code: "SYTUI_APP_INVALID_STATE" }),
    );
    void injected.host.close();
  });

  it("wraps a validated source and injected lifecycle inputs", () => {
    const injected = inputs();
    const options: TerminalAppFactoryOptions<string, string> = {
      host: injected.host,
      interaction: interaction(),
      profile: { kind: "plain" },
      resourceProfile: resource(),
      session: injected.session,
      source: {
        getSnapshot: () => "root",
        render: (state) => state,
        subscribe: () => () => undefined,
      },
      renderRoot: () => frame(),
    };

    const app = createTerminalApp(options);

    expect(app).toBeInstanceOf(TerminalAppFacade);
    app.dispose();
  });

  it("refuses a host that has already opened", async () => {
    const injected = inputs();
    await injected.host.open();
    const options = {
      host: injected.host,
      interaction: interaction(),
      profile: { kind: "plain" as const },
      resourceProfile: resource(),
      session: injected.session,
      source: {
        getSnapshot: () => "root",
        render: (state: string) => state,
        subscribe: () => () => undefined,
      },
      renderRoot: () => frame(),
    } satisfies TerminalAppFactoryOptions<string, string>;

    expect(() => createTerminalApp(options)).toThrowError(
      expect.objectContaining({ code: "SYTUI_APP_INVALID_STATE" }),
    );
    await injected.host.close();
  });
});
