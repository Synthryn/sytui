import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  CONPTY_ADAPTER,
  createFacadeInteractionHost,
  createNodeTerminalApp,
  type TerminalFrameRenderContext,
} from "../../src/host/index.ts";

import {
  advancedInputs,
  advancedOptions,
  FactoryInput,
  FactoryOutput,
  factoryOptions,
  requireAddedResizeListener,
  withSshTty,
  requireStdioHandle,
  transaction,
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
  it("keeps a proxied redirected stream on the plain route", () => {
    const input = new FactoryInput();
    const target = new FactoryOutput();
    target.isTTY = false;
    const output = new Proxy(target, {
      get: (value, property, receiver): unknown =>
        Reflect.get(value, property, receiver) as unknown,
    });
    const runtime = createNodeTerminalApp({
      ...factoryOptions(input, output),
      environment: {
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: false,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
    });

    expect(runtime.selection).toMatchObject({
      kind: "plain",
      rawMode: false,
      modes: { alternateScreen: false, bracketedPaste: false, cursor: false, mouse: false },
    });
    runtime.app.dispose();
  });

  it.skipIf(process.platform === "win32")(
    "owns controlling-terminal resize through a proxied stdout and TTY stdin",
    async () => {
      const input = new FactoryInput();
      const target = new FactoryOutput();
      target.isTTY = false;
      const output = new Proxy(target, {
        get: (value, property, receiver): unknown =>
          Reflect.get(value, property, receiver) as unknown,
      });
      const listenersBefore = process.listeners("SIGWINCH");
      const runtime = createNodeTerminalApp({
        ...factoryOptions(input, output),
        environment: {
          inputIsTTY: true,
          noColor: false,
          outputIsTTY: false,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
      });

      try {
        await expect(runtime.app.start()).resolves.toMatchObject({ state: "active" });
        const listenersAfter = process.listeners("SIGWINCH");
        expect(listenersAfter).toHaveLength(listenersBefore.length + 1);
        const resizeListener = requireAddedResizeListener(listenersBefore);

        const resizeRead = runtime.host.read();
        input.columns = 123;
        input.rows = 37;
        resizeListener();
        await expect(resizeRead).resolves.toMatchObject({
          events: [{ type: "resize", columns: 123, rows: 37, routeGeneration: "1" }],
          outcome: "events",
        });
      } finally {
        await runtime.app.close();
      }

      expect(process.listeners("SIGWINCH")).toEqual(listenersBefore);
    },
  );

  it("keeps a supported ConPTY route aligned with its adapter", async () => {
    const runtime = createNodeTerminalApp({
      ...factoryOptions(new FactoryInput(), new FactoryOutput()),
      environment: {
        conptyBuild: { major: 10, minor: 0, build: 17_763 },
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: true,
        platform: "win32",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
    });

    expect(runtime.selection.kind).toBe("conpty");
    expect(runtime.adapter).toBe(CONPTY_ADAPTER);
    await expect(runtime.host.open()).resolves.toMatchObject({ state: "active" });
    expect(runtime.host.snapshot.acceptedRoute?.kind).toBe("conpty");
    await expect(runtime.host.close()).resolves.toMatchObject({ outcome: "closed" });
  });

  it("seeds the interaction viewport from validated output dimensions", () => {
    const output = new FactoryOutput();
    output.columns = 132;
    output.rows = 44;
    const runtime = createNodeTerminalApp({
      ...factoryOptions(new FactoryInput(), output),
      environment: {
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
    });

    expect(runtime.interaction.snapshot.viewport).toEqual({ columns: 132, rows: 44 });
    runtime.app.dispose();
  });

  it("seeds synchronized output evidence only from explicit direct capability evidence", () => {
    const runtime = createNodeTerminalApp({
      ...factoryOptions(new FactoryInput(), new FactoryOutput()),
      environment: {
        capabilities: { route: "direct", synchronizedOutput: true },
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
    });

    expect(runtime.capabilities.get("sync-output")).toMatchObject({
      source: "environment",
      state: "observed",
    });
    runtime.app.dispose();
  });

  it.each(["ssh", "tmux", "zellij", "screen"] as const)(
    "seeds synchronized output evidence for an explicit %s capability route",
    (routeHint) => {
      const runtime = createNodeTerminalApp({
        ...factoryOptions(new FactoryInput(), new FactoryOutput()),
        environment: {
          capabilities: { route: routeHint, synchronizedOutput: true },
          inputIsTTY: true,
          noColor: false,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          route: routeHint,
          term: "xterm-256color",
        },
      });

      expect(runtime.capabilities.get("sync-output")).toMatchObject({
        source: "environment",
        state: "observed",
      });
      runtime.app.dispose();
    },
  );

  it("does not seed synchronized output evidence from an unscoped direct capability", () => {
    const runtime = createNodeTerminalApp({
      ...factoryOptions(new FactoryInput(), new FactoryOutput()),
      environment: {
        capabilities: { synchronizedOutput: true },
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
    });

    expect(runtime.capabilities.get("sync-output")).toMatchObject({
      source: "fallback",
      state: "unknown",
    });
    runtime.app.dispose();
  });

  it.each(["ansi", "vt100", "linux", "xterm", "unknown"])(
    "does not infer synchronized output from TERM=%s",
    (term) => {
      const runtime = createNodeTerminalApp({
        ...factoryOptions(new FactoryInput(), new FactoryOutput()),
        environment: {
          inputIsTTY: true,
          noColor: false,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term,
        },
      });

      expect(runtime.capabilities.get("sync-output")).toMatchObject({
        source: "fallback",
        state: "unknown",
      });
      runtime.app.dispose();
    },
  );

  it.each(["ssh", "tmux", "zellij", "screen"] as const)(
    "keeps synchronized output unknown on the %s route without a route witness",
    (routeHint) => {
      const runtime = createNodeTerminalApp({
        ...factoryOptions(new FactoryInput(), new FactoryOutput()),
        environment: {
          capabilities: { synchronizedOutput: true },
          inputIsTTY: true,
          noColor: false,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          route: routeHint,
          term: "xterm-256color",
        },
      });

      expect(runtime.capabilities.get("sync-output")).toMatchObject({
        source: "fallback",
        state: "unknown",
      });
      runtime.app.dispose();
    },
  );

  it("refreshes live TTY dimensions before composing the first frame", async () => {
    const input = new FactoryInput();
    const output = new FactoryOutput();
    let renders = 0;
    let viewport: Readonly<{ readonly columns: number; readonly rows: number }> | undefined;
    const base = factoryOptions(input, output);
    const runtime = createNodeTerminalApp({
      ...base,
      environment: {
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      source: {
        ...base.source,
        render: (_state: string, context?: TerminalFrameRenderContext): string => {
          renders += 1;
          viewport = context?.viewport;
          return "root";
        },
      },
    });

    output.columns = 40;
    output.rows = 16;
    try {
      await runtime.app.start();
      expect(viewport).toEqual({ columns: 40, rows: 16 });
      expect(runtime.interaction.snapshot.viewport).toEqual({ columns: 40, rows: 16 });
      expect(renders).toBe(1);

      output.columns = 50;
      output.rows = 20;
      output.emit("resize");
      expect(requireStdioHandle(runtime).refreshDimensions()).toBe(false);
      const resizeRead = requireStdioHandle(runtime).read();
      await expect(resizeRead).resolves.toEqual({
        outcome: "resize",
        columns: 50,
        rows: 20,
      });
      expect(renders).toBe(1);
    } finally {
      await runtime.app.close();
    }
  });

  it("refreshes live TTY dimensions before a native-owned first frame", async () => {
    const input = new FactoryInput();
    const output = new FactoryOutput();
    let viewport: Readonly<{ readonly columns: number; readonly rows: number }> | undefined;
    const base = factoryOptions(input, output);
    const runtime = createNodeTerminalApp({
      ...base,
      environment: {
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      source: {
        ...base.source,
        render: (_state: string, context?: TerminalFrameRenderContext): string => {
          viewport = context?.viewport;
          return "root";
        },
      },
      terminalOwnership: "native",
    });

    output.columns = 120;
    output.rows = 40;
    try {
      await runtime.app.start();
      expect(viewport).toEqual({ columns: 120, rows: 40 });
      expect(runtime.interaction.snapshot.viewport).toEqual({ columns: 120, rows: 40 });
    } finally {
      await runtime.app.close();
    }
  });

  it("syncs a resize observed while opening before composing the first frame", async () => {
    const input = new FactoryInput();
    const output = new FactoryOutput();
    input.onResume = () => {
      output.columns = 40;
      output.rows = 16;
      output.emit("resize");
    };
    let renders = 0;
    let viewport: Readonly<{ readonly columns: number; readonly rows: number }> | undefined;
    const base = factoryOptions(input, output);
    const runtime = createNodeTerminalApp({
      ...base,
      environment: {
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      source: {
        ...base.source,
        render: (_state: string, context?: TerminalFrameRenderContext): string => {
          renders += 1;
          viewport = context?.viewport;
          return "root";
        },
      },
    });

    try {
      await runtime.app.start();
      expect(viewport).toEqual({ columns: 40, rows: 16 });
      expect(runtime.interaction.snapshot.viewport).toEqual({ columns: 40, rows: 16 });
      expect(renders).toBe(1);
    } finally {
      await runtime.app.close();
    }
  });

  it("drops stale opening resize evidence when dimensions change silently", async () => {
    const input = new FactoryInput();
    const output = new FactoryOutput();
    input.onResume = () => {
      output.columns = 40;
      output.rows = 16;
      output.emit("resize");
      output.columns = 50;
      output.rows = 20;
    };
    let renders = 0;
    let viewport: Readonly<{ readonly columns: number; readonly rows: number }> | undefined;
    const base = factoryOptions(input, output);
    const runtime = createNodeTerminalApp({
      ...base,
      environment: {
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      source: {
        ...base.source,
        render: (_state: string, context?: TerminalFrameRenderContext): string => {
          renders += 1;
          viewport = context?.viewport;
          return "root";
        },
      },
    });

    try {
      await runtime.app.start();
      expect(viewport).toEqual({ columns: 50, rows: 20 });
      expect(renders).toBe(1);
      const nextResize = requireStdioHandle(runtime).read();
      output.columns = 60;
      output.rows = 24;
      output.emit("resize");
      await expect(nextResize).resolves.toEqual({
        outcome: "resize",
        columns: 60,
        rows: 24,
      });
    } finally {
      await runtime.app.close();
    }
  });

  it("closes the host when the initial viewport dispatch fails", async () => {
    const input = new FactoryInput();
    const output = new FactoryOutput();
    const closedInteraction = createFacadeInteractionHost();
    void closedInteraction.close();
    const runtime = createNodeTerminalApp({
      ...factoryOptions(input, output),
      environment: {
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      interaction: closedInteraction,
    });

    output.columns = 40;
    output.rows = 16;
    await expect(runtime.app.start()).rejects.toMatchObject({ code: "SYTUI_APP_INVALID_STATE" });
    expect(runtime.host.snapshot.state).toBe("closed");
  });

  it("refreshes dimensions from TTY stdin behind a proxied SSH stdout", async () => {
    await withSshTty(async () => {
      const input = new FactoryInput();
      const target = new FactoryOutput();
      target.isTTY = false;
      const output = new Proxy(target, {
        get: (value, property, receiver): unknown =>
          Reflect.get(value, property, receiver) as unknown,
      });
      let viewport: Readonly<{ readonly columns: number; readonly rows: number }> | undefined;
      const base = factoryOptions(input, output);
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
        source: {
          ...base.source,
          render: (_state: string, context?: TerminalFrameRenderContext): string => {
            viewport = context?.viewport;
            return "root";
          },
        },
      });

      input.columns = 40;
      input.rows = 16;
      try {
        await runtime.app.start();
        expect(viewport).toEqual({ columns: 40, rows: 16 });
      } finally {
        await runtime.app.close();
      }
    });
  });

  it.each([
    {
      options: {
        dimensions: { columns: 96, rows: 28 },
        environment: {
          inputIsTTY: true,
          noColor: false,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
      },
    },
    {
      options: {
        environment: {
          dimensions: { columns: 96, rows: 28 },
          inputIsTTY: true,
          noColor: false,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
      },
    },
  ] as const)(
    "preserves an explicit trusted viewport through the first frame",
    async ({ options }) => {
      const target = new FactoryOutput();
      target.columns = 132;
      target.rows = 44;
      const output = new Proxy(target, {
        get: (value, property, receiver): unknown =>
          Reflect.get(value, property, receiver) as unknown,
      });
      const base = factoryOptions(new FactoryInput(), output);
      let firstViewport: Readonly<{ readonly columns: number; readonly rows: number }> | undefined;
      const runtime = createNodeTerminalApp({
        ...base,
        ...options,
        source: {
          ...base.source,
          render: (_state: string, context?: TerminalFrameRenderContext): string => {
            firstViewport = context?.viewport;
            return "root";
          },
        },
      });

      expect(runtime.interaction.snapshot.viewport).toEqual({ columns: 96, rows: 28 });
      expect(runtime.stdio?.handle).toMatchObject({ dimensions: { columns: 96, rows: 28 } });
      try {
        await runtime.app.start();
        expect(firstViewport).toEqual({ columns: 96, rows: 28 });
      } finally {
        await runtime.app.close();
      }
    },
  );

  it("opens, reads, writes, and closes with injected stdio streams", async () => {
    const input = new FactoryInput();
    const output = new FactoryOutput();
    const runtime = createNodeTerminalApp({
      ...factoryOptions(input, output),
      environment: {
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
    });

    expect(runtime.selection.kind).toBe("posix-tty");
    await expect(runtime.host.open()).resolves.toMatchObject({ state: "active" });
    expect(runtime.stdio?.modes).toBe(runtime.session.modes);
    expect(runtime.host.snapshot.session.mode.leases.map(({ mode }) => mode)).toEqual([
      "alternate-screen",
      "cursor",
      "mouse",
      "bracketed-paste",
      "raw",
    ]);
    const modeBytesBeforeSuspend = output.bytes.length;
    await expect(runtime.session.suspend()).resolves.toMatchObject({ errors: [] });
    expect(input.isRaw).toBe(false);
    await expect(runtime.session.resume()).resolves.toMatchObject({ errors: [] });
    expect(input.isRaw).toBe(true);
    expect(output.bytes.length).toBeGreaterThan(modeBytesBeforeSuspend);
    const pendingRead = runtime.host.read();
    input.emit("data", "a");
    await expect(pendingRead).resolves.toMatchObject({
      outcome: "events",
      events: [{ type: "text", text: "a" }],
    });
    await expect(runtime.host.write(transaction(runtime))).resolves.toMatchObject({
      session: { outcome: "completed" },
    });
    await expect(runtime.host.close()).resolves.toMatchObject({ outcome: "closed" });
    expect(runtime.host.snapshot.session.mode.leases).toEqual([]);
    expect(input.isRaw).toBe(false);
    expect(output.bytes.length).toBeGreaterThan(0);
  });

  it("does not claim a raw mode lease when raw input is explicitly disabled", async () => {
    const input = new FactoryInput();
    const runtime = createNodeTerminalApp({
      ...factoryOptions(input, new FactoryOutput()),
      environment: {
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      rawMode: false,
    });

    await expect(runtime.host.open()).resolves.toMatchObject({ state: "active" });
    expect(runtime.stdio?.modes).toBe(runtime.session.modes);
    expect(runtime.host.snapshot.session.mode.leases.map(({ mode }) => mode)).toEqual([
      "alternate-screen",
      "cursor",
      "mouse",
      "bracketed-paste",
    ]);
    expect(input.isRaw).toBe(false);
    await expect(runtime.host.close()).resolves.toMatchObject({ outcome: "closed" });
  });

  it("keeps malformed raw-mode overrides from claiming a session lease", async () => {
    const input = new FactoryInput();
    const options = {
      ...factoryOptions(input, new FactoryOutput()),
      environment: {
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
    };
    Reflect.set(options, "rawMode", "false");

    const runtime = createNodeTerminalApp(options);

    await expect(runtime.host.open()).resolves.toMatchObject({ state: "active" });
    expect(runtime.stdio?.modes).toBe(runtime.session.modes);
    expect(runtime.host.snapshot.session.mode.leases.map(({ mode }) => mode)).toEqual([
      "alternate-screen",
      "cursor",
      "mouse",
      "bracketed-paste",
    ]);
    expect(runtime.host.snapshot.session.mode.leases).not.toContainEqual(
      expect.objectContaining({ mode: "raw" }),
    );
    expect(input.isRaw).toBe(false);
    await expect(runtime.host.close()).resolves.toMatchObject({ outcome: "closed" });
  });

  it("opens, writes, and closes an ownership-bound advanced assembly", async () => {
    const injected = advancedInputs();
    const runtime = createNodeTerminalApp(advancedOptions(injected.assembly));

    expect(runtime.session.writer).toBe(injected.assembly.writer);
    expect(runtime.probes.ledger).toBe(injected.assembly.capabilities);
    await expect(runtime.host.open()).resolves.toMatchObject({ state: "active" });
    await expect(runtime.host.write(transaction(runtime))).resolves.toMatchObject({
      session: { outcome: "completed" },
    });
    await expect(runtime.host.close()).resolves.toMatchObject({ outcome: "closed" });
  });
});
