import { EventEmitter } from "node:events";

import { describe, expect, it } from "vitest";

import type { StyleEnvironment } from "../../src/core/style-types.ts";
import type { CellFrame } from "../../src/spec/index.ts";
import { createNodeTerminalApp, type NodeTerminalEnvironment } from "../../src/host/index.ts";
import { registerLoadedNativeSession, type NativeSessionHandle } from "../../src/host/native.ts";

const resourceProfile = {
  profileId: "color-capability-test",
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
const HASH = "a".repeat(64);

function frame(): CellFrame {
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
        id: "0",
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
    cells: [{ kind: "head", spanId: "0" }],
    frameHash: HASH,
  };
}

class TestInput extends EventEmitter {
  readonly isTTY = true;
  readonly columns = 80;
  readonly rows = 24;
  isRaw = false;

  pause(): this {
    return this;
  }

  resume(): this {
    return this;
  }

  setRawMode(enabled: boolean): this {
    this.isRaw = enabled;
    return this;
  }
}

class TestOutput extends EventEmitter {
  readonly isTTY = true;
  readonly columns = 80;
  readonly rows = 24;

  write(): boolean {
    return true;
  }
}

function createColorApp(environment: NodeTerminalEnvironment, styleEnvironment?: StyleEnvironment) {
  return createNodeTerminalApp({
    input: new TestInput(),
    output: new TestOutput(),
    environment,
    ...(styleEnvironment === undefined ? {} : { styleEnvironment }),
    renderRoot: () => frame(),
    resourceProfile,
    source: {
      getSnapshot: () => "root",
      render: () => "root",
      subscribe: () => () => undefined,
    },
  });
}

const physicalObservation = {
  route: "posix",
  columns: 80,
  rows: 24,
  colorDepth: "truecolor",
  inputIsTerminal: true,
  outputIsTerminal: true,
  headless: false,
  hostRoute: null,
  hostRouteGeneration: null,
  hostRouteEpoch: null,
  nativeSessionGeneration: "1",
  nativeRouteGeneration: "direct",
  resizeGeneration: "0",
  graphicsReuploadGeneration: "0",
  renderBackend: "cell",
  graphicsProof: "open",
  graphicsLossReason: null,
} as const;
const callerForgedSshObservation = {
  ...physicalObservation,
  hostRoute: "ssh",
  hostRouteGeneration: "host-generation-a",
  hostRouteEpoch: "host-epoch-a",
} as const;
const sshWitness = {
  route: "sytui-node-terminal",
  routeGeneration: "1",
  epoch: "0",
} as const;
const provedSshObservation = {
  ...physicalObservation,
  hostRoute: sshWitness.route,
  hostRouteGeneration: sshWitness.routeGeneration,
  hostRouteEpoch: sshWitness.epoch,
  nativeRouteGeneration: "native-graphics-1",
} as const;

function provedSshSession(
  observation = provedSshObservation,
  graphics: ReturnType<NonNullable<NativeSessionHandle["nativeVectorGraphicsEvidence"]>> = {
    ...sshWitness,
    nativeSessionGeneration: observation.nativeSessionGeneration,
    nativeRouteGeneration: observation.nativeRouteGeneration,
    resizeGeneration: observation.resizeGeneration,
  },
): Pick<NativeSessionHandle, "terminalObservation" | "nativeVectorGraphicsEvidence"> {
  const session = {
    terminalObservation: () => observation,
    nativeVectorGraphicsEvidence: () => graphics,
  };
  registerLoadedNativeSession(session);
  return session;
}

const environment = (dimensions: { columns: number; rows: number }): NodeTerminalEnvironment => ({
  inputIsTTY: true,
  noColor: false,
  outputIsTTY: true,
  platform: "linux",
  rawModeAvailable: true,
  remote: false,
  dimensions,
  term: "xterm-256color",
  nativeObservation: physicalObservation,
});

describe("effective color capability", () => {
  it("lets an explicit colour setting outrank NO_COLOR", () => {
    const runtime = createColorApp(
      {
        colorTerm: "truecolor",
        inputIsTTY: true,
        noColor: true,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
        remote: false,
      },
      { colorDepth: "truecolor", noColor: false },
    );
    expect(runtime.app.styleEnvironment).toMatchObject({ colorDepth: "truecolor", noColor: false });
    runtime.app.dispose();
  });

  it("does not use a mismatched route capability witness", () => {
    const runtime = createColorApp({
      capabilities: { colorDepth: "truecolor", route: "direct" },
      inputIsTTY: true,
      outputIsTTY: true,
      platform: "linux",
      rawModeAvailable: true,
      route: "ssh",
      term: "unknown",
    });

    expect(runtime.app.styleEnvironment.colorDepth).toBe("monochrome");
    runtime.app.dispose();
  });

  it("does not treat a caller-matched SSH color hint as physical proof", () => {
    const runtime = createColorApp({
      capabilities: { colorDepth: "truecolor", route: "ssh" },
      inputIsTTY: true,
      outputIsTTY: true,
      platform: "linux",
      rawModeAvailable: true,
      route: "ssh",
      term: "xterm-256color",
    });

    expect(runtime.app.styleEnvironment.colorDepth).toBe("ansi256");
    runtime.app.dispose();
  });

  it("accepts truecolor from a current physical native observation", () => {
    const runtime = createColorApp({
      inputIsTTY: true,
      noColor: false,
      outputIsTTY: true,
      platform: "linux",
      rawModeAvailable: true,
      remote: false,
      term: "xterm-256color",
      nativeObservation: physicalObservation,
    });

    expect(runtime.app.styleEnvironment).toMatchObject({
      ascii: false,
      colorDepth: "truecolor",
      noColor: false,
    });
    runtime.app.dispose();
  });

  it("keeps caller-supplied SSH route stamps conservative", () => {
    const runtime = createColorApp({
      inputIsTTY: true,
      noColor: false,
      outputIsTTY: true,
      platform: "linux",
      rawModeAvailable: true,
      remote: false,
      route: "ssh",
      term: "xterm-256color",
      nativeObservation: callerForgedSshObservation,
    });

    expect(runtime.app.styleEnvironment).toMatchObject({
      ascii: true,
      colorDepth: "monochrome",
      noColor: true,
    });
    runtime.app.dispose();
  });

  it("rejects caller-provided physical observations with invalid generation stamps", () => {
    for (const nativeObservation of [
      { ...physicalObservation, nativeSessionGeneration: "08" },
      { ...physicalObservation, resizeGeneration: "18446744073709551616" },
      { ...physicalObservation, hostRoute: "ssh" },
    ]) {
      const runtime = createColorApp({
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        remote: false,
        route: "direct",
        term: "xterm-256color",
        nativeObservation,
      });

      expect(runtime.app.styleEnvironment).toMatchObject({
        ascii: true,
        colorDepth: "monochrome",
        noColor: true,
      });
      runtime.app.dispose();
    }
  });

  it("keeps a native observation conservative when its viewport is stale", () => {
    const runtime = createColorApp({
      inputIsTTY: true,
      noColor: false,
      outputIsTTY: true,
      platform: "linux",
      rawModeAvailable: true,
      remote: false,
      dimensions: { columns: 80, rows: 25 },
      term: "xterm-256color",
      nativeObservation: physicalObservation,
    });

    expect(runtime.app.styleEnvironment).toMatchObject({
      ascii: true,
      colorDepth: "monochrome",
      noColor: true,
    });
    runtime.app.dispose();
  });

  describe("configured viewport against the live terminal size", () => {
    it("trusts the observation when the viewport equals the live size", () => {
      const runtime = createColorApp(environment({ columns: 80, rows: 24 }));
      expect(runtime.app.styleEnvironment.colorDepth).toBe("truecolor");
      runtime.app.dispose();
    });

    it("refuses it when the viewport differs", () => {
      const runtime = createColorApp(environment({ columns: 90, rows: 30 }));
      expect(runtime.app.styleEnvironment.colorDepth).toBe("monochrome");
      runtime.app.dispose();
    });

    it("trusts it again once a resize makes the live size match", () => {
      const runtime = createColorApp(environment({ columns: 100, rows: 31 }));
      expect(runtime.app.styleEnvironment.colorDepth).toBe("monochrome");
      runtime.app.setNativeObservation({ ...physicalObservation, columns: 100, rows: 31 });
      expect(runtime.app.styleEnvironment.colorDepth).toBe("truecolor");
      runtime.app.dispose();
    });
  });

  it("follows the terminal's light or dark background, unless the app fixed a scheme", () => {
    const light = { ...physicalObservation, colorScheme: "light" } as const;
    const host = { ...environment({ columns: 80, rows: 24 }), nativeObservation: light };
    const following = createColorApp(host);
    expect(following.app.styleEnvironment.colorScheme).toBe("light");
    following.app.setNativeObservation({ ...physicalObservation, colorScheme: "dark" });
    expect(following.app.styleEnvironment.colorScheme).toBe("dark");
    following.app.dispose();

    const fixed = createColorApp(host, { colorScheme: "dark" });
    expect(fixed.app.styleEnvironment.colorScheme).toBe("dark");
    fixed.app.setNativeObservation(light);
    expect(fixed.app.styleEnvironment.colorScheme).toBe("dark");
    fixed.app.dispose();
  });

  it("keeps a caller-supplied physical observation conservative over Kitty SSH", () => {
    const runtime = createColorApp({
      capabilities: { route: "ssh" },
      inputIsTTY: true,
      nativeObservation: physicalObservation,
      noColor: false,
      outputIsTTY: true,
      platform: "linux",
      rawModeAvailable: true,
      remote: false,
      route: "ssh",
      term: "xterm-kitty",
    });

    expect(runtime.app.styleEnvironment.colorDepth).toBe("monochrome");
    expect(runtime.app.styleEnvironment.noColor).toBe(true);
    runtime.app.dispose();
  });

  it("accepts coeval physical truecolor and graphics proof from one loaded session", () => {
    const runtime = createColorApp({
      inputIsTTY: true,
      outputIsTTY: true,
      platform: "linux",
      rawModeAvailable: true,
      remote: false,
      noColor: false,
      route: "ssh",
      term: "xterm-kitty",
      dimensions: { columns: 80, rows: 24 },
    });
    const session = provedSshSession();

    runtime.app.setNativeObservation(provedSshObservation, { session, ...sshWitness });

    expect(runtime.app.styleEnvironment).toMatchObject({
      ascii: false,
      colorDepth: "truecolor",
      noColor: false,
    });
    runtime.app.dispose();
  });

  it.each([
    {
      label: "peer route",
      session: () =>
        provedSshSession(provedSshObservation, {
          ...sshWitness,
          route: "peer",
          nativeSessionGeneration: "1",
          nativeRouteGeneration: "native-graphics-1",
          resizeGeneration: "0",
        }),
    },
    {
      label: "stale resize",
      session: () =>
        provedSshSession(provedSshObservation, {
          ...sshWitness,
          nativeSessionGeneration: "1",
          nativeRouteGeneration: "native-graphics-1",
          resizeGeneration: "1",
        }),
    },
  ])("rejects $label for an SSH color observation", ({ session }) => {
    const runtime = createColorApp({
      inputIsTTY: true,
      outputIsTTY: true,
      platform: "linux",
      rawModeAvailable: true,
      remote: false,
      noColor: false,
      route: "ssh",
      term: "xterm-kitty",
    });
    runtime.app.setNativeObservation(provedSshObservation, { session: session(), ...sshWitness });
    expect(runtime.app.styleEnvironment.colorDepth).toBe("monochrome");
    runtime.app.dispose();
  });

  it("keeps TERM=unknown monochrome over SSH even with a proved observation", () => {
    const runtime = createColorApp({
      inputIsTTY: true,
      outputIsTTY: true,
      platform: "linux",
      rawModeAvailable: true,
      remote: false,
      noColor: false,
      route: "ssh",
      term: "unknown",
    });
    runtime.app.setNativeObservation(provedSshObservation, {
      session: provedSshSession(),
      ...sshWitness,
    });
    expect(runtime.app.styleEnvironment.colorDepth).toBe("monochrome");
    runtime.app.dispose();
  });

  it("keeps NO_COLOR absolute even with same-session SSH proof", () => {
    const runtime = createColorApp({
      inputIsTTY: true,
      outputIsTTY: true,
      platform: "linux",
      rawModeAvailable: true,
      remote: false,
      noColor: true,
      route: "ssh",
      term: "xterm-kitty",
    });
    runtime.app.setNativeObservation(provedSshObservation, {
      session: provedSshSession(),
      ...sshWitness,
    });
    expect(runtime.app.styleEnvironment).toMatchObject({ colorDepth: "monochrome", noColor: true });
    runtime.app.dispose();
  });

  it("rejects a peer-route witness for a physical SSH observation", () => {
    const runtime = createColorApp({
      capabilities: { route: "direct" },
      inputIsTTY: true,
      nativeObservation: physicalObservation,
      noColor: false,
      outputIsTTY: true,
      platform: "linux",
      rawModeAvailable: true,
      remote: false,
      route: "ssh",
      term: "xterm-kitty",
    });

    expect(runtime.app.styleEnvironment.colorDepth).toBe("monochrome");
    runtime.app.dispose();
  });

  it("rejects a stale viewport even with a correlated SSH route witness", () => {
    const runtime = createColorApp({
      capabilities: { route: "ssh" },
      dimensions: { columns: 80, rows: 25 },
      inputIsTTY: true,
      nativeObservation: physicalObservation,
      noColor: false,
      outputIsTTY: true,
      platform: "linux",
      rawModeAvailable: true,
      remote: false,
      route: "ssh",
      term: "xterm-kitty",
    });

    expect(runtime.app.styleEnvironment.colorDepth).toBe("monochrome");
    runtime.app.dispose();
  });

  it("finalizes source style context before the first frame", async () => {
    let seen: StyleEnvironment | undefined;
    const runtime = createNodeTerminalApp({
      input: new TestInput(),
      output: new TestOutput(),
      environment: {
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        remote: false,
        term: "xterm-256color",
        nativeObservation: {
          route: "headless",
          columns: 0,
          rows: 0,
          colorDepth: null,
          inputIsTerminal: false,
          outputIsTerminal: false,
          headless: true,
          hostRoute: null,
          hostRouteGeneration: null,
          hostRouteEpoch: null,
          nativeSessionGeneration: "0",
          nativeRouteGeneration: "unknown",
          resizeGeneration: "0",
          graphicsReuploadGeneration: "0",
          renderBackend: "cell",
          graphicsProof: "open",
          graphicsLossReason: null,
        },
      },
      renderRoot: () => frame(),
      resourceProfile,
      source: {
        getSnapshot: () => "root",
        render: (_state, context) => {
          seen = context?.styleEnvironment;
          return "root";
        },
        subscribe: () => () => undefined,
      },
    });

    expect(runtime.app.styleEnvironment.colorDepth).toBe("monochrome");
    runtime.app.setNativeObservation({ ...physicalObservation, colorDepth: "ansi16" });
    await runtime.app.start();

    expect(seen).toMatchObject({ colorDepth: "ansi16", noColor: false });
    await runtime.app.close();
  });
});
