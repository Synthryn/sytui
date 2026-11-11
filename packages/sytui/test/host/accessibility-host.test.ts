import { describe, expect, it } from "vitest";

import {
  ACCESSIBILITY_BRIDGE_REVISION,
  type AccessibilityProjectionInput,
} from "../../src/core/index.ts";
import { ACCESSIBILITY_REVISION, type BridgeAction } from "../../src/spec/index.ts";
import {
  createOptionalAccessibilityHost,
  type AccessibilityNativeHostTransport,
  type OptionalAccessibilityHostResult,
} from "../../src/host/index.ts";

const state = Object.freeze({ checked: null, disabled: false, expanded: null, selected: false });
const MAX_UINT64 = 18_446_744_073_709_551_615n;
const input: AccessibilityProjectionInput = {
  sessionGeneration: 7n,
  revision: 1n,
  focusedNodeId: 1n,
  nodes: [
    {
      id: 1n,
      parentId: null,
      role: "button",
      name: "save",
      state,
      actions: ["activate", "focus"],
    },
  ],
};

function action(overrides: Readonly<Partial<BridgeAction>> = {}): BridgeAction {
  return {
    spec: { contractId: "accessibility", revision: ACCESSIBILITY_REVISION },
    sessionGeneration: "7",
    revision: "1",
    nodeId: "1",
    action: "activate",
    value: null,
    ...overrides,
  };
}

function actionForRevision(
  revision: string,
  overrides: Readonly<Partial<Omit<BridgeAction, "spec">>> = {},
): Readonly<Record<string, unknown>> {
  return {
    ...action(overrides),
    spec: { contractId: "accessibility", revision },
  };
}

function message(
  host: ReturnType<typeof requireAvailable>,
  value: unknown,
): Readonly<Record<string, unknown>> {
  const snapshot = host.bridge.snapshot;
  if (snapshot.projectionEpoch === null || snapshot.projectionIdentity === null) {
    throw new Error("projection identity is missing");
  }
  return {
    bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
    kind: "action",
    action: value,
    projectionEpoch: snapshot.projectionEpoch,
    projectionIdentity: snapshot.projectionIdentity,
  };
}

function requireAvailable(result: OptionalAccessibilityHostResult) {
  if (result.outcome === "available") return result.host;
  throw new Error(JSON.stringify(result));
}

describe("optional native accessibility host seam", () => {
  it("degrades cleanly when no cooperating host is configured", () => {
    const result = createOptionalAccessibilityHost({ sessionGeneration: 7n });

    expect(result).toMatchObject({
      outcome: "unavailable",
      reason: "not-configured",
      error: { code: "SYTUI_ACCESSIBILITY_HOST_UNAVAILABLE" },
    });
  });

  it("refuses an incompatible injected bridge revision without claiming OS support", () => {
    const result = createOptionalAccessibilityHost({
      sessionGeneration: 7n,
      transport: {
        bridgeRevision: "0.2",
        accessibilityContractRevision: "0.4",
        send: () => undefined,
      },
    });

    expect(result).toMatchObject({
      outcome: "unavailable",
      reason: "bridge-revision-unsupported",
      error: {
        code: "SYTUI_ACCESSIBILITY_HOST_CONTRACT_UNSUPPORTED",
        remedy: `advertise bridge ${ACCESSIBILITY_BRIDGE_REVISION} and accessibility contract ${ACCESSIBILITY_REVISION}, 0.7, 0.6, 0.5, 0.4, 0.3, or 0.2, or remove unsupported semantic roles`,
      },
    });
  });

  it("publishes projections and forwards only fresh accepted actions", async () => {
    const sent: unknown[] = [];
    const actions: BridgeAction[] = [];
    let closed = false;
    const transport: AccessibilityNativeHostTransport = {
      bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
      accessibilityContractRevision: "0.4",
      send: (value) => {
        sent.push(value);
      },
      close: () => {
        closed = true;
      },
    };
    const available = createOptionalAccessibilityHost({
      sessionGeneration: 7n,
      transport,
      actionSink: (value) => {
        actions.push(value);
      },
    });

    const host = requireAvailable(available);
    const published = await host.publish(input);
    const accepted = await host.receive(message(host, actionForRevision("0.4")));
    const stale = await host.receive(
      message(host, actionForRevision("0.4", { sessionGeneration: "6" })),
    );
    await host.close();

    expect(published).toMatchObject({ ok: true, value: { snapshot: { revision: "1" } } });
    expect(accepted).toMatchObject({ ok: true, value: { kind: "action-accepted" } });
    expect(stale).toMatchObject({ ok: false, error: { code: "SYTUI_STALE_GENERATION" } });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ snapshot: { spec: { revision: "0.4" } } });
    expect(actions).toMatchObject([
      { spec: { contractId: "accessibility", revision: ACCESSIBILITY_REVISION } },
    ]);
    expect(closed).toBe(true);
  });

  it("downgrades 0.2 snapshots and refuses roles outside its vocabulary", async () => {
    const sent: unknown[] = [];
    const legacyHost = requireAvailable(
      createOptionalAccessibilityHost({
        sessionGeneration: 7n,
        transport: {
          bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
          send: (value) => {
            sent.push(value);
          },
        },
      }),
    );

    const published = await legacyHost.publish(input);
    expect(published).toMatchObject({ ok: true, value: { snapshot: { revision: "1" } } });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
      snapshot: { spec: { contractId: "accessibility", revision: "0.2" } },
    });

    const checkboxResult = await legacyHost.publish({
      ...input,
      revision: 2n,
      nodes: [
        {
          id: 1n,
          parentId: null,
          role: "checkbox",
          name: "use cache",
          state: Object.freeze({ ...state, checked: false }),
        },
      ],
    });
    expect(checkboxResult).toMatchObject({
      ok: false,
      error: { code: "SYTUI_ACCESSIBILITY_HOST_CONTRACT_UNSUPPORTED" },
    });
    expect(sent).toHaveLength(1);
    await legacyHost.close();
  });

  it("downgrades 0.3 snapshots and refuses roles added in 0.4", async () => {
    const sent: unknown[] = [];
    const legacyHost = requireAvailable(
      createOptionalAccessibilityHost({
        sessionGeneration: 7n,
        transport: {
          bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
          accessibilityContractRevision: "0.3",
          send: (value) => {
            sent.push(value);
          },
        },
      }),
    );

    expect(await legacyHost.publish(input)).toMatchObject({ ok: true });
    expect(sent[0]).toMatchObject({ snapshot: { spec: { revision: "0.3" } } });

    const radioResult = await legacyHost.publish({
      ...input,
      revision: 2n,
      nodes: [
        {
          id: 1n,
          parentId: null,
          role: "radio",
          name: "automatic",
          state,
        },
      ],
    });
    expect(radioResult).toMatchObject({
      ok: false,
      error: {
        code: "SYTUI_ACCESSIBILITY_HOST_CONTRACT_UNSUPPORTED",
        remedy: `advertise bridge ${ACCESSIBILITY_BRIDGE_REVISION} and accessibility contract ${ACCESSIBILITY_REVISION}, 0.7, 0.6, 0.5, 0.4, 0.3, or 0.2, or remove unsupported semantic roles`,
      },
    });
    expect(sent).toHaveLength(1);
    await legacyHost.close();
  });

  it.each(["0.4", "0.5"] as const)("refuses new roles when downgrading to %s", async (revision) => {
    const sent: unknown[] = [];
    const host = requireAvailable(
      createOptionalAccessibilityHost({
        sessionGeneration: 7n,
        transport: {
          bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
          accessibilityContractRevision: revision,
          send: (value) => {
            sent.push(value);
          },
        },
      }),
    );
    expect(await host.publish(input)).toMatchObject({ ok: true });
    expect(sent[0]).toMatchObject({ snapshot: { spec: { revision } } });
    for (const role of [
      "slider",
      "spinbutton",
      "group",
      "radiogroup",
      "tooltip",
      "meter",
      "searchbox",
      "gridcell",
    ] as const) {
      expect(
        await host.publish({
          ...input,
          nodes: input.nodes.map((node) => ({
            ...node,
            role,
            state,
            actions: [],
          })),
        }),
      ).toMatchObject({
        ok: false,
        error: { code: "SYTUI_ACCESSIBILITY_HOST_CONTRACT_UNSUPPORTED" },
      });
    }
    expect(sent).toHaveLength(1);
    await host.close();
  });

  it("downgrades 0.8 snapshots to 0.7: keeps the 0.7 state, refuses the 0.8 roles and state", async () => {
    const sent: unknown[] = [];
    const host = requireAvailable(
      createOptionalAccessibilityHost({
        sessionGeneration: 7n,
        transport: {
          bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
          accessibilityContractRevision: "0.7",
          send: (value) => {
            sent.push(value);
          },
        },
      }),
    );
    const publish = (revision: bigint, role: "button" | "navigation", extra: object) =>
      host.publish({
        ...input,
        revision,
        nodes: input.nodes.map((node) => ({ ...node, role, state: { ...state, ...extra } })),
      });

    expect(
      await publish(1n, "button", { checked: "mixed", pressed: true, invalid: true }),
    ).toMatchObject({
      ok: true,
    });
    expect(sent[0]).toMatchObject({ snapshot: { spec: { revision: "0.7" } } });

    expect(await publish(2n, "navigation", {})).toMatchObject({
      ok: false,
      error: { code: "SYTUI_ACCESSIBILITY_HOST_CONTRACT_UNSUPPORTED" },
    });
    for (const extra of [
      { level: 1 },
      { posInSet: 1 },
      { setSize: 2 },
      { current: "page" },
      { modal: true },
      { multiselectable: true },
      { orientation: "vertical" },
      { sort: "ascending" },
      { activeDescendant: "1" },
    ]) {
      expect(await publish(3n, "button", extra)).toMatchObject({
        ok: false,
        error: { code: "SYTUI_ACCESSIBILITY_HOST_CONTRACT_UNSUPPORTED" },
      });
    }
    expect(sent).toHaveLength(1);
    await host.close();
  });

  it("emits and accepts the exact negotiated current 0.8 revision", async () => {
    const sent: unknown[] = [];
    const actions: BridgeAction[] = [];
    const host = requireAvailable(
      createOptionalAccessibilityHost({
        sessionGeneration: 7n,
        transport: {
          bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
          accessibilityContractRevision: ACCESSIBILITY_REVISION,
          send: (value) => {
            sent.push(value);
          },
        },
        actionSink: (value) => {
          actions.push(value);
        },
      }),
    );

    const published = await host.publish(input);
    const accepted = await host.receive(message(host, action()));

    expect(published).toMatchObject({
      ok: true,
      value: { snapshot: { spec: { revision: "0.8" } } },
    });
    expect(sent[0]).toMatchObject({ snapshot: { spec: { revision: ACCESSIBILITY_REVISION } } });
    expect(accepted).toMatchObject({ ok: true, value: { kind: "action-accepted" } });
    expect(actions).toMatchObject([
      { spec: { contractId: "accessibility", revision: ACCESSIBILITY_REVISION } },
    ]);
    await host.close();
  });

  it("refuses an unsupported selected contract revision without defaulting", () => {
    const transport: AccessibilityNativeHostTransport = {
      bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
      accessibilityContractRevision: ACCESSIBILITY_REVISION,
      send: () => undefined,
    };
    Object.defineProperty(transport, "accessibilityContractRevision", {
      configurable: true,
      enumerable: true,
      value: "0.9",
    });

    const result = createOptionalAccessibilityHost({ sessionGeneration: 7n, transport });

    expect(result).toMatchObject({
      outcome: "unavailable",
      reason: "bridge-revision-unsupported",
      error: {
        code: "SYTUI_ACCESSIBILITY_HOST_CONTRACT_UNSUPPORTED",
        remedy: `advertise bridge ${ACCESSIBILITY_BRIDGE_REVISION} and accessibility contract ${ACCESSIBILITY_REVISION}, 0.7, 0.6, 0.5, 0.4, 0.3, or 0.2, or remove unsupported semantic roles`,
      },
    });
  });

  it("adapts the bounded 0.4 wire shape and rejects unsupported or oversized actions", async () => {
    const sent: unknown[] = [];
    const actions: BridgeAction[] = [];
    const maximum = MAX_UINT64.toString();
    const maxInput: AccessibilityProjectionInput = {
      sessionGeneration: MAX_UINT64,
      revision: MAX_UINT64,
      focusedNodeId: MAX_UINT64,
      nodes: [
        {
          id: MAX_UINT64,
          parentId: null,
          role: "button",
          name: "save",
          state,
          actions: ["activate", "focus"],
        },
      ],
    };
    const host = requireAvailable(
      createOptionalAccessibilityHost({
        sessionGeneration: MAX_UINT64,
        transport: {
          bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
          accessibilityContractRevision: "0.4",
          send: (value) => {
            sent.push(value);
          },
        },
        actionSink: (value) => {
          actions.push(value);
        },
      }),
    );

    const published = await host.publish(maxInput);
    const accepted = await host.receive(
      message(
        host,
        actionForRevision("0.4", {
          sessionGeneration: maximum,
          revision: maximum,
          nodeId: maximum,
        }),
      ),
    );
    const oversized = await host.receive(
      message(
        host,
        actionForRevision("0.4", {
          sessionGeneration: "18446744073709551616",
          revision: maximum,
          nodeId: maximum,
        }),
      ),
    );
    const unsupported = await host.receive(message(host, actionForRevision("0.9")));

    expect(published).toMatchObject({ ok: true });
    expect(sent[0]).toMatchObject({
      snapshot: {
        spec: { contractId: "accessibility", revision: "0.4" },
        sessionGeneration: maximum,
        revision: maximum,
        focusedNodeId: maximum,
        nodes: [
          {
            id: maximum,
            parentId: null,
            role: "button",
            name: "save",
            description: null,
            value: null,
            state,
            relationships: [],
            actions: ["activate", "focus"],
            textRange: null,
            bounds: null,
            redacted: false,
          },
        ],
        textualProjection: [{ nodeId: maximum, order: 0, text: "save" }],
        liveUpdates: [],
        fullResync: true,
      },
    });
    expect(accepted).toMatchObject({ ok: true, value: { kind: "action-accepted" } });
    expect(actions).toMatchObject([
      {
        spec: { contractId: "accessibility", revision: ACCESSIBILITY_REVISION },
        sessionGeneration: maximum,
        revision: maximum,
        nodeId: maximum,
      },
    ]);
    expect(oversized).toMatchObject({
      ok: false,
      error: { code: "SYTUI_ID_OUT_OF_RANGE", contractRevision: ACCESSIBILITY_REVISION },
    });
    expect(unsupported).toMatchObject({
      ok: false,
      error: {
        code: "SYTUI_CONTRACT_REVISION_UNSUPPORTED",
        class: "contract-mismatch",
        remedy: "send accessibility contract 0.8 or a supported legacy revision",
      },
    });
    await host.close();
  });

  it("terminalizes blocked sends and actions when the host closes", async () => {
    let resolveSend: (() => void) | undefined;
    const sendPromise = new Promise<void>((resolve) => {
      resolveSend = resolve;
    });
    const sendHost = requireAvailable(
      createOptionalAccessibilityHost({
        sessionGeneration: 7n,
        transport: {
          bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
          accessibilityContractRevision: "0.3",
          send: () => sendPromise,
        },
      }),
    );
    const pendingSend = sendHost.publish(input);
    await Promise.resolve();
    await sendHost.close();
    expect(await pendingSend).toMatchObject({
      ok: false,
      error: { code: "SYTUI_ACCESSIBILITY_HOST_CLOSED" },
    });
    resolveSend?.();

    let resolveAction: (() => void) | undefined;
    const actionPromise = new Promise<void>((resolve) => {
      resolveAction = resolve;
    });
    const actionHost = requireAvailable(
      createOptionalAccessibilityHost({
        sessionGeneration: 7n,
        transport: {
          bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
          accessibilityContractRevision: "0.3",
          send: () => undefined,
        },
        actionSink: () => actionPromise,
      }),
    );
    await actionHost.publish(input);
    const pendingAction = actionHost.receive(message(actionHost, action()));
    await Promise.resolve();
    await actionHost.close();
    expect(await pendingAction).toMatchObject({
      ok: false,
      error: { code: "SYTUI_ACCESSIBILITY_HOST_CLOSED" },
    });
    resolveAction?.();
    expect(await pendingAction).toMatchObject({
      ok: false,
      error: { code: "SYTUI_ACCESSIBILITY_HOST_CLOSED" },
    });
  });

  it("bounds and quarantines a blocked send queue", async () => {
    const blocked = new Promise<void>(() => undefined);
    const host = requireAvailable(
      createOptionalAccessibilityHost({
        sessionGeneration: 7n,
        transport: {
          bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
          accessibilityContractRevision: "0.3",
          send: () => blocked,
        },
      }),
    );
    const pending = Array.from({ length: 80 }, () => host.publish(input));

    expect(await pending[64]).toMatchObject({
      ok: false,
      error: { code: "SYTUI_ACCESSIBILITY_HOST_TRANSPORT_FAILURE" },
    });
    await host.close();
    const settled = await Promise.all(pending);
    expect(settled.every((result) => !result.ok)).toBe(true);
  });

  it("returns typed unavailability without invoking hostile transport getters", () => {
    const transport: AccessibilityNativeHostTransport = {
      bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
      accessibilityContractRevision: "0.3",
      send: () => undefined,
    };
    Object.defineProperty(transport, "bridgeRevision", {
      configurable: true,
      enumerable: true,
      get: () => {
        throw new Error("transport revision getter should not run");
      },
    });

    const result = createOptionalAccessibilityHost({ sessionGeneration: 7n, transport });

    expect(result).toMatchObject({
      outcome: "unavailable",
      reason: "transport-invalid",
      error: {
        code: "SYTUI_ACCESSIBILITY_HOST_UNAVAILABLE",
        cause: { redacted: true },
      },
    });
  });
});
