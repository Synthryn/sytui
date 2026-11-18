import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { CommandRegistry } from "../src/core/interaction-commands.ts";
import { createAccessibilitySnapshot } from "../src/core/accessibility.ts";
import { EventDispatcher } from "../src/core/interaction-events.ts";
import { FocusManager } from "../src/core/interaction-focus.ts";
import { HitTester } from "../src/core/interaction-pointer.ts";
import {
  InputInteractionHost,
  createNativeInteractionRouteBridge,
  type InputInteractionArtifactSnapshot,
  type NativeInputAdmission,
  type NativeInputRecord,
  type NativeInteractionRouteBridge,
  type SemanticEvent,
} from "../src/host/index.ts";
import {
  routeNativeInput,
  routeNativeInputRecords,
  type NativeInputRouteState,
} from "../src/native-facade-input.ts";

interface RouteFixture {
  readonly bridge: NativeInteractionRouteBridge;
  readonly state: NativeInputRouteState;
}

const revision = { major: 0, minor: 1 } as const;

function createFixture(
  keys: string[],
  resizes: Array<readonly [number, number]>,
  consumeInterrupts: boolean,
): RouteFixture {
  const interaction = new InputInteractionHost({
    commands: new CommandRegistry(),
    dispatcher: new EventDispatcher(),
    focus: new FocusManager(),
    hitTester: new HitTester(),
    onKey: (event) => {
      keys.push(event.key);
    },
    onResize: (event) => {
      resizes.push([event.columns, event.rows]);
    },
  });
  const replaced = interaction.replaceArtifacts(artifacts());
  if (!replaced.ok) throw new Error(replaced.error.code);
  const bridge = createNativeInteractionRouteBridge({
    interaction,
    sessionGeneration: "1",
    routeGeneration: "native-1",
  });
  const published = bridge.publish(evidence());
  if (!published.ok) throw new Error(published.error.code);
  return {
    bridge,
    state: {
      routeBridge: bridge,
      pending: null,
      inputAdmissions: [],
      consumeInterrupts,
      suppressNativeResize: undefined,
      setPending: () => undefined,
    },
  };
}

function artifacts(): InputInteractionArtifactSnapshot {
  const accessibility = createAccessibilitySnapshot({
    focusedNodeId: null,
    fullResync: true,
    nodes: [],
    revision: 1n,
    sessionGeneration: 1n,
  });
  if (!accessibility.ok) throw new Error(accessibility.error.code);
  return {
    accessibility: accessibility.value,
    bindings: [],
    focusOrder: [1n],
    focusScopes: [{ id: "root", nodeIds: [1n] }],
    hitRegions: [
      {
        targetId: 1n,
        ownerId: 1n,
        rect: { column: 0, row: 0, width: 4, height: 2 },
        layer: "content",
        paintOrder: 0,
        visible: true,
        pointerEvents: "auto",
      },
    ],
    parents: [{ childId: 1n, parentId: null }],
    sceneRevision: "1",
    sessionGeneration: "1",
    targets: [
      {
        nodeId: 1n,
        parentId: null,
        layer: "content",
        visible: true,
        pointerEvents: "auto",
        focusable: true,
        disabled: false,
      },
    ],
  };
}

function evidence() {
  return {
    sessionGeneration: "1",
    sceneRevision: "1",
    commit: {
      acknowledged: true as const,
      transaction: "1",
      sessionGeneration: "1",
      sceneRevision: "1",
      rootEpoch: "1",
      viewport: { columns: 80, rows: 24 },
    },
    targets: [{ session: 1n, node: 1n, generation: 1n }],
  };
}

function admission(
  sequence: string,
  overrides: Partial<NativeInputAdmission> = {},
): NativeInputAdmission {
  return {
    sequence,
    admissionId: `admission-${sequence}`,
    transaction: "1",
    sceneRevision: "1",
    rootEpoch: "1",
    ...overrides,
  };
}

function recordKey(
  sequence: string,
  key: string,
  modifiers: readonly ("shift" | "alt" | "ctrl" | "meta")[] = [],
): NativeInputRecord {
  return {
    sequence,
    routeGeneration: "native-source",
    event: {
      type: "key",
      key,
      modifiers,
      eventType: "press",
      routeGeneration: "native-source",
    },
    target: null,
  };
}

function recordResize(sequence: string): NativeInputRecord {
  return {
    sequence,
    routeGeneration: "native-source",
    event: { type: "resize", columns: 100, rows: 30, routeGeneration: "native-source" },
    target: null,
  };
}

function semanticKey(
  sequence: bigint,
  key: string,
  modifiers: readonly ("shift" | "alt" | "control" | "meta")[] = [],
): Extract<SemanticEvent, { readonly kind: "key" }> {
  return {
    kind: "key",
    sequence,
    target: null,
    token: null,
    key,
    text: null,
    modifiers,
    modifierBits: 0,
    phase: "press",
  };
}

function semanticResize(sequence: bigint): Extract<SemanticEvent, { readonly kind: "resize" }> {
  return { kind: "resize", sequence, columns: 100, rows: 30 };
}

async function routeRecords(
  fixture: RouteFixture,
  records: readonly NativeInputRecord[],
): Promise<void> {
  await routeNativeInputRecords(
    fixture.state,
    records,
    records.map((record) => admission(record.sequence)),
  );
}

async function routeEvents(
  fixture: RouteFixture,
  events: readonly SemanticEvent[],
  admissions = events.map((event) => admission(event.sequence.toString(10))),
): Promise<void> {
  await routeNativeInput(fixture.state, { revision, events }, admissions);
}

describe("native facade input ordering", () => {
  it("preserves record order around consumed Ctrl-C without invoking its handler", async () => {
    const keys: string[] = [];
    const resizes: Array<readonly [number, number]> = [];
    const fixture = createFixture(keys, resizes, true);
    const records = [recordKey("1", "a"), recordKey("2", "c", ["ctrl"]), recordKey("3", "b")];

    await routeRecords(fixture, records);

    expect(keys).toEqual(["a", "b"]);
    expect(resizes).toEqual([]);
  });

  it("preserves record order around consumed resize without invoking its handler", async () => {
    const keys: string[] = [];
    const resizes: Array<readonly [number, number]> = [];
    const fixture = createFixture(keys, resizes, false);
    const records = [recordKey("1", "a"), recordResize("2"), recordKey("3", "b")];

    await routeRecords(fixture, records);

    expect(keys).toEqual(["a", "b"]);
    expect(resizes).toEqual([]);
  });

  it("keeps malformed and stale consumed records fail-closed and delivers the prefix once", async () => {
    const keys: string[] = [];
    const fixture = createFixture(keys, [], true);
    const keyA = recordKey("1", "a");
    const keyB = recordKey("2", "b");
    const keyC = recordKey("3", "d");
    const ctrlC = (sequence: string): NativeInputRecord => recordKey(sequence, "c", ["ctrl"]);

    await routeRecords(fixture, [keyA]);
    await routeNativeInputRecords(fixture.state, [ctrlC("malformed")], [admission("malformed")]);
    await routeRecords(fixture, [keyB]);
    await routeRecords(fixture, [ctrlC("2")]);
    await routeRecords(fixture, [keyC]);

    expect(keys).toEqual(["a", "b", "d"]);
  });

  it("preserves semantic order around consumed Ctrl-C without invoking its handler", async () => {
    const keys: string[] = [];
    const resizes: Array<readonly [number, number]> = [];
    const fixture = createFixture(keys, resizes, true);
    const events = [semanticKey(1n, "a"), semanticKey(2n, "c", ["control"]), semanticKey(3n, "b")];

    await routeEvents(fixture, events);

    expect(keys).toEqual(["a", "b"]);
    expect(resizes).toEqual([]);
  });

  it("preserves semantic order around consumed resize without invoking its handler", async () => {
    const keys: string[] = [];
    const resizes: Array<readonly [number, number]> = [];
    const fixture = createFixture(keys, resizes, false);
    const events = [semanticKey(1n, "a"), semanticResize(2n), semanticKey(3n, "b")];

    await routeEvents(fixture, events);

    expect(keys).toEqual(["a", "b"]);
    expect(resizes).toEqual([]);
  });

  it("keeps malformed and stale consumed events fail-closed and delivers the prefix once", async () => {
    const keys: string[] = [];
    const fixture = createFixture(keys, [], true);
    const ctrlC = (sequence: bigint): Extract<SemanticEvent, { readonly kind: "key" }> =>
      semanticKey(sequence, "c", ["control"]);

    await routeEvents(fixture, [semanticKey(1n, "a")]);
    await routeEvents(fixture, [ctrlC(2n)], [admission("2", { transaction: "malformed" })]);
    await routeEvents(fixture, [semanticKey(2n, "b")]);
    await routeEvents(fixture, [ctrlC(2n)]);
    await routeEvents(fixture, [semanticKey(3n, "d")]);

    expect(keys).toEqual(["a", "b", "d"]);
  });

  it("logs rejected routes to the SYTUI_LOG file instead of dropping them", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sytui-route-log-"));
    const file = join(dir, "log.jsonl");
    vi.stubEnv("SYTUI_LOG", `warn,file=${file}`);
    const stderr = vi.spyOn(process.stderr, "write");
    const stdout = vi.spyOn(process.stdout, "write");
    try {
      const fixture = createFixture([], [], true);
      await routeNativeInputRecords(
        fixture.state,
        [recordKey("malformed", "c", ["ctrl"])],
        [admission("malformed")],
      );
      await routeEvents(
        fixture,
        [semanticKey(9n, "c", ["control"])],
        [admission("9", { transaction: "malformed" })],
      );
      const records = readFileSync(file, "utf8")
        .trim()
        .split("\n")
        .map((line): unknown => JSON.parse(line));
      expect(records).toHaveLength(2);
      for (const record of records) {
        expect(record).toMatchObject({
          level: "warn",
          event: "sytui.native.route-rejected",
          code: "interaction-target-invalid",
          input: "key",
        });
        expect(JSON.stringify(record)).toContain('"operation":"interaction.native.route');
      }
      expect(stderr).not.toHaveBeenCalled();
      expect(stdout).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps a rejected terminal reply out of the warnings", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sytui-route-log-"));
    const file = join(dir, "log.jsonl");
    vi.stubEnv("SYTUI_LOG", `debug,file=${file}`);
    try {
      const fixture = createFixture([], [], true);
      const reply: NativeInputRecord = {
        sequence: "malformed",
        routeGeneration: "native-source",
        event: {
          type: "reply",
          kind: "csi",
          command: "c",
          payload: "?62",
          routeGeneration: "native-source",
        },
        target: null,
      };
      await routeNativeInputRecords(fixture.state, [reply], [admission("malformed")]);
      const records = readFileSync(file, "utf8")
        .trim()
        .split("\n")
        .map((line): unknown => JSON.parse(line));
      expect(records).toEqual([
        expect.objectContaining({
          level: "debug",
          event: "sytui.native.route-rejected",
          input: "reply",
        }),
      ]);
    } finally {
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
