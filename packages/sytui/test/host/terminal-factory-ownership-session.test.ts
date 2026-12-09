import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createTerminalApp,
  createNodeTerminalApp,
  NativeLoaderError,
  type NodeTerminalAppFactoryOptions,
  type NodeTerminalOutputOwnership,
  normalizeTerminalResourceProfile,
} from "../../src/host/index.ts";

import {
  resource,
  terminalResourceProfile,
  advancedInputs,
  interaction,
  FactoryInput,
  FactoryOutput,
  FactoryJobControlSource,
  factoryOptions,
  withProcessEnvironment,
  withSshTty,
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
  it("validates raw-JS terminal ownership before unrelated throwing getters", () => {
    const ownershipError = new Error("terminal ownership getter failed");
    const rawOptions = {
      get terminalOwnership(): never {
        throw ownershipError;
      },
      get input(): never {
        throw new Error("input getter should not run");
      },
    };

    const construct = (): void => {
      Reflect.apply(createNodeTerminalApp, undefined, [rawOptions]);
    };

    expect(construct).toThrowError(ownershipError);
  });

  it("does not reread raw-JS terminal ownership after validation", () => {
    const input = new FactoryInput();
    const output = new FactoryOutput();
    const environment = {
      inputIsTTY: true,
      outputIsTTY: true,
      platform: "linux",
      rawModeAvailable: true,
      term: "xterm-256color",
    };
    let ownershipReads = 0;
    const rawOptions = {
      ...factoryOptions(input, output),
      get terminalOwnership(): "host" {
        ownershipReads += 1;
        return "host";
      },
      get environment() {
        return environment;
      },
    };

    const runtime = createNodeTerminalApp(
      rawOptions as NodeTerminalAppFactoryOptions<string, string>,
    );

    expect(ownershipReads).toBe(1);
    expect(runtime.session.snapshot.state).toBe("new");
  });

  it("rejects invalid raw-JS terminal ownership before creating terminal state", () => {
    const input = new FactoryInput();
    const output = new FactoryOutput();
    const rawOptions = {
      ...factoryOptions(input, output),
      environment: {
        inputIsTTY: true,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      terminalOwnership: "not-a-real-owner",
    };

    const construct = (): void => {
      Reflect.apply(createNodeTerminalApp, undefined, [rawOptions]);
    };
    expect(construct).toThrowError(
      expect.objectContaining({
        code: "SYTUI_APP_INVALID_STATE",
        expected: "terminal ownership of host or native",
        received: "not-a-real-owner",
      }),
    );
    expect(input.listenerCount("data")).toBe(0);
    expect(output.bytes).toEqual([]);
  });

  it("rejects job-control restoration for native terminal ownership", () => {
    const input = new FactoryInput();
    const output = new FactoryOutput();
    const signals = new FactoryJobControlSource();
    const terminalOwnership: NodeTerminalOutputOwnership = "native";
    const rawOptions = {
      ...factoryOptions(input, output),
      environment: {
        inputIsTTY: true,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      jobControl: true,
      jobControlSource: signals,
      terminalOwnership,
    };

    expect(() => createNodeTerminalApp(rawOptions)).toThrowError(
      expect.objectContaining({
        code: "SYTUI_APP_INVALID_STATE",
        expected: "jobControl supported by the selected terminal owner",
        received: "native terminal ownership does not provide suspend/resume restoration",
      }),
    );
    expect(signals.listenerCount("SIGTSTP")).toBe(0);
    expect(signals.listenerCount("SIGCONT")).toBe(0);
    expect(input.listenerCount("data")).toBe(0);
    expect(output.bytes).toEqual([]);
  });

  it("rejects non-alternate screen ownership before a native terminal can acquire it", () => {
    const input = new FactoryInput();
    const output = new FactoryOutput();
    const rawOptions = {
      ...factoryOptions(input, output),
      environment: {
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      screenMode: "main-screen" as const,
      terminalOwnership: "native" as const,
    };

    expect(() => createNodeTerminalApp(rawOptions)).toThrowError(
      expect.objectContaining({
        code: "SYTUI_APP_INVALID_STATE",
        expected: "alternate-screen or split-footer for native terminal ownership",
        received: "native terminal ownership does not support main-screen",
      }),
    );
    expect(input.listenerCount("data")).toBe(0);
    expect(output.bytes).toEqual([]);
  });

  it("suspends the session before job-control stop and repaints after continue", async () => {
    const input = new FactoryInput();
    const output = new FactoryOutput();
    const signals = new FactoryJobControlSource();
    const lifecycle: string[] = [];
    const runtime = createNodeTerminalApp({
      ...factoryOptions(input, output),
      environment: {
        inputIsTTY: true,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      jobControl: true,
      jobControlResume: () => lifecycle.push("resume"),
      jobControlStop: () => lifecycle.push("stop"),
      jobControlSuspended: () => lifecycle.push("suspended"),
      jobControlSource: signals,
    });

    await runtime.host.open();
    expect(signals.listenerCount("SIGTSTP")).toBe(1);
    expect(runtime.session.snapshot.state).toBe("active");

    signals.emit("SIGTSTP");
    expect(runtime.session.snapshot.state).toBe("suspended");
    expect(runtime.stdio?.modes.snapshot.suspended).toBe(true);
    expect(lifecycle).toEqual(["suspended", "stop"]);

    signals.emit("SIGCONT");
    expect(runtime.session.snapshot.state).toBe("active");
    expect(runtime.stdio?.modes.snapshot.suspended).toBe(false);
    expect(lifecycle).toEqual(["suspended", "stop", "resume"]);

    await expect(runtime.host.close()).resolves.toMatchObject({ outcome: "closed" });
    expect(signals.listenerCount("SIGTSTP")).toBe(0);
    expect(signals.listenerCount("SIGCONT")).toBe(0);
  });

  it("fills host-owned limits from a terminal-only resource profile", () => {
    const normalized = normalizeTerminalResourceProfile(terminalResourceProfile);
    const legacy = normalizeTerminalResourceProfile(resource());

    expect(normalized).toMatchObject({
      ...terminalResourceProfile,
      memoryBytes: 16_777_216,
      sceneNodes: 4_096,
      pendingTasks: 64,
    });
    expect(legacy).toMatchObject({
      profileId: "factory-test",
      outputBytes: 1_048_576,
      memoryBytes: 16_777_216,
      sceneNodes: 4_096,
      pendingTasks: 64,
    });
  });

  it("preserves a native loader failure through the initial native-only write", async () => {
    const runtime = advancedInputs();
    const failure = new NativeLoaderError("SYTUI_NATIVE_ARTIFACT_MISSING", "missing");
    runtime.host.enableNativeOutputAuthority();
    runtime.host.attachNativeOutputAuthority(() => Promise.reject(failure));
    runtime.host.stageNativeOutputCorrelation({ frame: "1", rootEpoch: "0" });
    const app = createTerminalApp({
      host: runtime.host,
      interaction: interaction(),
      profile: { kind: "plain" },
      resourceProfile: resource(),
      render: () => ({ nativeFrameId: "1", nativeOnly: true as const }),
    });
    await expect(app.start()).rejects.toBe(failure);
  });

  it("requests mouse and bracketed paste on an ambient SSH PTY", async () => {
    await withSshTty(async () => {
      const runtime = createNodeTerminalApp({
        ...factoryOptions(new FactoryInput(), new FactoryOutput()),
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
        remote: false,
      });

      expect(runtime.selection).toMatchObject({
        kind: "posix-tty",
        route: "ssh",
        modes: { alternateScreen: true, bracketedPaste: true, cursor: true, mouse: true },
      });
      await expect(runtime.host.open()).resolves.toMatchObject({ state: "active" });
      expect(runtime.host.snapshot.acceptedRoute).toMatchObject({
        route: { topology: [{ kind: "ssh" }] },
      });
      await runtime.host.close();
    });
  });

  it("carries route-scoped mode evidence through the high-level factory", async () => {
    const input = new FactoryInput();
    const output = new FactoryOutput();
    const runtime = createNodeTerminalApp({
      ...factoryOptions(input, output),
      environment: {
        capabilities: { mouse: true, route: "tmux" },
        inputIsTTY: true,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        route: "tmux",
        term: "screen-256color",
      },
    });

    expect(runtime.selection).toMatchObject({
      kind: "posix-tty",
      route: "tmux",
      modes: { alternateScreen: true, bracketedPaste: true, cursor: true, mouse: true },
    });
    await expect(runtime.host.open()).resolves.toMatchObject({ state: "active" });
    expect(new TextDecoder().decode(Uint8Array.from(output.bytes))).toContain(
      "\u001b[?1003h\u001b[?1006h",
    );

    const pendingRead = runtime.host.read();
    input.emit("data", "\u001b[<0;1;1M");
    await expect(pendingRead).resolves.toMatchObject({
      outcome: "events",
      events: [{ type: "mouse" }],
    });
    await expect(runtime.host.close()).resolves.toMatchObject({ outcome: "closed" });
  });

  it("propagates split-footer geometry to the session and interaction viewport", async () => {
    const input = new FactoryInput();
    const output = new FactoryOutput();
    const runtime = createNodeTerminalApp({
      ...factoryOptions(input, output),
      dimensions: { columns: 80, rows: 24 },
      environment: {
        inputIsTTY: true,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      screenMode: "split-footer",
      footerHeight: 12,
    });

    expect(runtime.screen).toEqual({
      screenMode: "split-footer",
      footerHeight: 12,
      externalOutputMode: "capture-stdout",
    });
    expect(runtime.session.snapshot.geometry).toMatchObject({
      renderWidth: 80,
      renderHeight: 12,
      renderOffset: 12,
      terminalWidth: 80,
      terminalHeight: 24,
    });
    expect(runtime.interaction.snapshot.viewport).toEqual({ columns: 80, rows: 12 });
    await expect(runtime.host.open()).resolves.toMatchObject({ state: "active" });
    await expect(runtime.host.close()).resolves.toMatchObject({ outcome: "closed" });
  });

  it("defaults explicitly supplied custom streams to remote environment isolation", () => {
    withProcessEnvironment({ term: "xterm-256color" }, () => {
      const runtime = createNodeTerminalApp({
        ...factoryOptions(new FactoryInput(), new FactoryOutput()),
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
        },
      });

      expect(runtime.selection.kind).toBe("plain");
      expect(runtime.selection.profile).toEqual({ kind: "plain" });
      runtime.app.dispose();
    });
  });

  it("allows custom streams to opt into local ambient terminal identity", () => {
    withProcessEnvironment({ term: "xterm-256color" }, () => {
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

  it("lets an explicit remote option override a local environment hint", () => {
    withProcessEnvironment({ term: "xterm-256color" }, () => {
      const runtime = createNodeTerminalApp({
        ...factoryOptions(new FactoryInput(), new FactoryOutput()),
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          remote: false,
        },
        remote: true,
      });

      expect(runtime.selection.kind).toBe("plain");
      runtime.app.dispose();
    });
  });

  it("rejects a non-boolean remote option", () => {
    const options = {
      ...factoryOptions(new FactoryInput(), new FactoryOutput()),
      environment: {},
    };
    Reflect.set(options, "remote", "true");

    expect(() => createNodeTerminalApp(options)).toThrow("remote must be a boolean");
  });

  it("rejects a non-boolean environment remote option", () => {
    const options = {
      ...factoryOptions(new FactoryInput(), new FactoryOutput()),
      environment: {},
    };
    Reflect.set(options.environment, "remote", "true");

    expect(() => createNodeTerminalApp(options)).toThrow("remote must be a boolean");
  });

  it("rejects captured output unless split-footer owns the stream", () => {
    expect(() =>
      createNodeTerminalApp({
        ...factoryOptions(new FactoryInput(), new FactoryOutput()),
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
        externalOutputMode: "capture-stdout",
        screenMode: "main-screen",
      }),
    ).toThrow('externalOutputMode "capture-stdout" requires screenMode "split-footer"');
  });

  it.each([
    {
      label: "tmux without a mouse witness in auto mode",
      route: "tmux" as const,
      capabilities: {},
      mouseCapture: "auto" as const,
      expected: true,
    },
    {
      label: "SSH without a mouse witness in capture mode",
      route: "ssh" as const,
      capabilities: {},
      mouseCapture: "capture" as const,
      expected: true,
    },
    {
      label: "tmux with a matching mouse witness in auto mode",
      route: "tmux" as const,
      capabilities: { mouse: true, route: "tmux" as const },
      mouseCapture: "auto" as const,
      expected: true,
    },
    {
      label: "SSH with a matching mouse witness in capture mode",
      route: "ssh" as const,
      capabilities: { mouse: true, route: "ssh" as const },
      mouseCapture: "capture" as const,
      expected: true,
    },
    {
      label: "tmux with a mismatched mouse witness",
      route: "tmux" as const,
      capabilities: { mouse: true, route: "ssh" as const },
      mouseCapture: "capture" as const,
      expected: true,
    },
    {
      label: "SSH in passthrough mode despite a positive witness",
      route: "ssh" as const,
      capabilities: { mouse: true, route: "ssh" as const },
      mouseCapture: "passthrough" as const,
      expected: false,
    },
  ])(
    "derives facade mouse style from the validated $label",
    ({ route: routeHint, capabilities, mouseCapture, expected }) => {
      const runtime = createNodeTerminalApp({
        ...factoryOptions(new FactoryInput(), new FactoryOutput()),
        environment: {
          capabilities,
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          route: routeHint,
          term: "xterm-256color",
          mouseCapture,
        },
        mouseCapture,
      });

      expect(runtime.selection.modes.mouse).toBe(expected);
      expect(runtime.app.styleEnvironment.mouse).toBe(expected);
      runtime.app.dispose();
    },
  );

  it("rejects a mouse style override when route negotiation denies capture", () => {
    expect(() =>
      createNodeTerminalApp({
        ...factoryOptions(new FactoryInput(), new FactoryOutput()),
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          route: "screen",
          term: "xterm-256color",
        },
        mouseCapture: "capture",
        styleEnvironment: { mouse: true },
      }),
    ).toThrowError(
      expect.objectContaining({
        code: "SYTUI_APP_INVALID_STATE",
        received: "mouse=true requires negotiated terminal mouse capture",
      }),
    );
  });

  it.each([
    {
      label: "direct route with automatic capture",
      environment: {
        inputIsTTY: true,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      mouseCapture: "auto" as const,
    },
    {
      label: "direct route with requested capture",
      environment: {
        inputIsTTY: true,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      mouseCapture: "capture" as const,
    },
    {
      label: "tmux route with matching witness",
      environment: {
        capabilities: { mouse: true, route: "tmux" as const },
        inputIsTTY: true,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        route: "tmux" as const,
        term: "xterm-256color",
      },
      mouseCapture: "auto" as const,
    },
    {
      label: "SSH route with matching witness",
      environment: {
        capabilities: { mouse: true, route: "ssh" as const },
        inputIsTTY: true,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        route: "ssh" as const,
        term: "xterm-256color",
      },
      mouseCapture: "capture" as const,
    },
    {
      label: "ConPTY route with matching witness",
      environment: {
        capabilities: { mouse: true },
        conptyBuild: { major: 10, minor: 0, build: 17_763 },
        inputIsTTY: true,
        outputIsTTY: true,
        platform: "win32",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      mouseCapture: "capture" as const,
    },
  ])(
    "rejects a false style override for host-owned capture on $label",
    ({ environment, mouseCapture }) => {
      expect(() =>
        createNodeTerminalApp({
          ...factoryOptions(new FactoryInput(), new FactoryOutput()),
          environment,
          mouseCapture,
          styleEnvironment: { mouse: false },
        }),
      ).toThrowError(
        expect.objectContaining({
          code: "SYTUI_APP_INVALID_STATE",
          received: "mouse=false cannot override negotiated terminal mouse capture",
        }),
      );
    },
  );

  it("accepts an explicit false style override when passthrough owns the route", () => {
    const runtime = createNodeTerminalApp({
      ...factoryOptions(new FactoryInput(), new FactoryOutput()),
      environment: {
        inputIsTTY: true,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      mouseCapture: "passthrough",
      styleEnvironment: { mouse: false },
    });

    expect(runtime.selection.modes.mouse).toBe(false);
    expect(runtime.app.styleEnvironment.mouse).toBe(false);
    runtime.app.dispose();
  });

  it("restores terminal selection passthrough without acquiring mouse mode", async () => {
    const input = new FactoryInput();
    const output = new FactoryOutput();
    const runtime = createNodeTerminalApp({
      ...factoryOptions(input, output),
      environment: {
        inputIsTTY: true,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      mouseCapture: "passthrough",
    });

    await expect(runtime.host.open()).resolves.toMatchObject({ state: "active" });
    expect(runtime.selection.modes.mouse).toBe(false);
    expect(runtime.session.snapshot.mode.leases).not.toContainEqual(
      expect.objectContaining({ mode: "mouse" }),
    );
    const openedBytes = new TextDecoder().decode(Uint8Array.from(output.bytes));
    expect(openedBytes).not.toContain("\u001b[?1003h");
    expect(openedBytes).not.toContain("\u001b[?1006h");

    await expect(runtime.host.close()).resolves.toMatchObject({ outcome: "closed" });
    const closedBytes = new TextDecoder().decode(Uint8Array.from(output.bytes));
    expect(closedBytes).not.toContain("\u001b[?1003l");
    expect(closedBytes).not.toContain("\u001b[?1006l");
  });

  it("emits mouse restoration bytes only for a negotiated capture lease", async () => {
    const input = new FactoryInput();
    const output = new FactoryOutput();
    const runtime = createNodeTerminalApp({
      ...factoryOptions(input, output),
      environment: {
        inputIsTTY: true,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      mouseCapture: "capture",
    });

    await expect(runtime.host.open()).resolves.toMatchObject({ state: "active" });
    expect(runtime.selection.modes.mouse).toBe(true);
    const openedBytes = new TextDecoder().decode(Uint8Array.from(output.bytes));
    expect(openedBytes).toContain("\u001b[?1003h\u001b[?1006h");

    await expect(runtime.host.close()).resolves.toMatchObject({ outcome: "closed" });
    const closedBytes = new TextDecoder().decode(Uint8Array.from(output.bytes));
    expect(closedBytes).toContain("\u001b[?1006l\u001b[?1003l");
  });

  it("collects TTY facts from the default stdio streams", () => {
    withProcessEnvironment({ term: "xterm-256color" }, () => {
      const runtime = createNodeTerminalApp({
        ...factoryOptions(new FactoryInput(), new FactoryOutput()),
        environment: {
          platform: "linux",
          rawModeAvailable: true,
        },
        remote: false,
      });

      expect(runtime.selection.kind).toBe("posix-tty");
      expect(runtime.selection.modes).toEqual({
        alternateScreen: true,
        bracketedPaste: true,
        cursor: true,
        mouse: true,
      });
      runtime.app.dispose();
    });

    withProcessEnvironment({ term: "xterm-256color" }, () => {
      const output = new FactoryOutput();
      output.isTTY = false;
      const runtime = createNodeTerminalApp({
        ...factoryOptions(new FactoryInput(), output),
        environment: {
          platform: "linux",
          rawModeAvailable: true,
        },
        remote: false,
      });

      expect(runtime.selection.kind).toBe("plain");
      expect(runtime.selection.modes).toEqual({
        alternateScreen: false,
        bracketedPaste: false,
        cursor: false,
        mouse: false,
      });
      runtime.app.dispose();
    });
  });
});
