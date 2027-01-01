import { expect } from "vitest";
import { CommandRegistry } from "../../src/core/interaction-commands.ts";
import { createAccessibilitySnapshot } from "../../src/core/accessibility.ts";
import {
  EventDispatcher,
  type SyntheticInteractionEvent,
} from "../../src/core/interaction-events.ts";
import { FocusManager } from "../../src/core/interaction-focus.ts";
import { HitTester } from "../../src/core/interaction-pointer.ts";
import { type CommandInvocation } from "../../src/core/interaction-shared.ts";
import {
  InputInteractionHost,
  type InputInteractionHostOptions,
  TerminalInputDecoder,
  type InputInteractionAsyncCommandHandler,
  type InputInteractionCommandHandler,
  type InputInteractionHandlerResult,
  type InputInteractionKeyHandler,
  type InputInteractionArtifactPreparation,
  type InputMouseEvent,
  type InputEvent,
} from "../../src/host/index.ts";
import { omitUndefinedFor } from "../../src/runtime/optional.ts";

export const escape = String.fromCharCode(0x1b);

function registerButton(
  dispatcher: EventDispatcher,
  focus: FocusManager,
  commands: CommandRegistry,
  hitTester: HitTester,
): void {
  expect(
    dispatcher.registerTarget({
      nodeId: 2n,
      parentId: null,
      layer: "content",
      visible: true,
      pointerEvents: "auto",
      focusable: true,
      disabled: false,
    }).ok,
  ).toBe(true);
  expect(focus.registerScope({ id: "main", nodeIds: [2n] }).ok).toBe(true);
  expect(
    commands.register({
      id: "button.activate",
      title: "activate button",
      source: "focused-component",
      keyboardRoutes: [
        { keys: [{ key: "Enter" }] },
        { keys: [{ key: "ArrowDown" }] },
        { keys: [{ key: "Tab" }] },
        { keys: [{ key: "q" }] },
      ],
      pointerRoutes: [{ gesture: "activate", button: "primary" }],
    }).ok,
  ).toBe(true);
  expect(
    hitTester.replace([
      {
        targetId: 2n,
        ownerId: 2n,
        rect: { column: 2, row: 1, width: 4, height: 2 },
        layer: "content",
        paintOrder: 0,
        visible: true,
        pointerEvents: "auto",
      },
    ]).ok,
  ).toBe(true);
}

export function hostFixture(
  overrides: Readonly<{
    readonly onCommand?: InputInteractionCommandHandler;
    readonly onCommandAsync?: InputInteractionAsyncCommandHandler;
    readonly onKey?: InputInteractionKeyHandler;
    readonly onMouse?: (event: InputMouseEvent) => InputInteractionHandlerResult;
    readonly onMouseAsync?: (
      event: InputMouseEvent,
    ) => InputInteractionHandlerResult | Promise<InputInteractionHandlerResult>;
    readonly onPointerContinuation?: (event: InputMouseEvent) => InputInteractionHandlerResult;
    readonly onPaste?: (text: string) => InputInteractionHandlerResult;
    readonly onPasteAsync?: (
      text: string,
    ) => InputInteractionHandlerResult | Promise<InputInteractionHandlerResult>;
    readonly onText?: (text: string) => InputInteractionHandlerResult;
    readonly onTextAsync?: (
      text: string,
    ) => InputInteractionHandlerResult | Promise<InputInteractionHandlerResult>;
  }> = {},
) {
  const commands = new CommandRegistry();
  const dispatcher = new EventDispatcher();
  const focus = new FocusManager();
  const hitTester = new HitTester();
  registerButton(dispatcher, focus, commands, hitTester);
  const seen: string[] = [];
  expect(dispatcher.addListener(2n, "target", (event) => seen.push(event.kind))).toMatchObject({
    ok: true,
  });
  const host = new InputInteractionHost(
    omitUndefinedFor<InputInteractionHostOptions>({
      commands,
      dispatcher,
      focus,
      hitTester,
      onCommand: overrides.onCommand,
      onCommandAsync: overrides.onCommandAsync,
      onKey: overrides.onKey,
      onMouse: overrides.onMouse,
      onMouseAsync: overrides.onMouseAsync,
      onPointerContinuation: overrides.onPointerContinuation,
      onPaste:
        overrides.onPaste === undefined ? undefined : (event) => overrides.onPaste?.(event.text),
      onPasteAsync:
        overrides.onPasteAsync === undefined
          ? undefined
          : (event) => overrides.onPasteAsync?.(event.text),
      onText:
        overrides.onText === undefined ? undefined : (event) => overrides.onText?.(event.text),
      onTextAsync:
        overrides.onTextAsync === undefined
          ? undefined
          : (event) => overrides.onTextAsync?.(event.text),
    }),
  );
  return { commands, dispatcher, focus, host, seen };
}

export function modalMouseFixture(
  overrides: Readonly<{
    readonly onCommand?: InputInteractionCommandHandler;
    readonly onCommandAsync?: InputInteractionAsyncCommandHandler;
  }> = {},
) {
  const commands = new CommandRegistry();
  const dispatcher = new EventDispatcher();
  const focus = new FocusManager();
  const hitTester = new HitTester();
  expect(
    dispatcher.registerTarget({
      nodeId: 1n,
      parentId: null,
      layer: "content",
      visible: true,
      pointerEvents: "auto",
      focusable: true,
      disabled: false,
    }),
  ).toEqual({ ok: true, value: true });
  expect(
    dispatcher.registerTarget({
      nodeId: 10n,
      parentId: null,
      layer: "modal",
      visible: true,
      pointerEvents: "auto",
      focusable: true,
      disabled: false,
    }),
  ).toEqual({ ok: true, value: true });
  expect(
    dispatcher.registerTarget({
      nodeId: 20n,
      parentId: 10n,
      layer: "modal",
      visible: true,
      pointerEvents: "auto",
      focusable: false,
      disabled: false,
    }),
  ).toEqual({ ok: true, value: true });
  expect(
    focus.replaceScopes([
      { id: "root", nodeIds: [1n] },
      { id: "dialog", nodeIds: [10n], modal: true, parentId: "root" },
    ]),
  ).toEqual({
    ok: true,
    value: true,
  });
  expect(focus.pushModal("dialog")).toMatchObject({ ok: true });
  expect(
    commands.register({
      id: "dialog.submit",
      title: "submit dialog",
      source: "focused-component",
      targetId: 10n,
      pointerRoutes: [{ gesture: "activate", button: "primary" }],
    }),
  ).toMatchObject({ ok: true });
  expect(
    commands.register({
      id: "background.help",
      title: "background help",
      source: "application",
      keyboardRoutes: [{ keys: [{ key: "?" }] }],
    }),
  ).toMatchObject({ ok: true });
  expect(
    commands.register({
      id: "dialog.close",
      title: "close dialog",
      source: "modal-scope",
      targetId: 20n,
      pointerRoutes: [
        { gesture: "activate", button: "primary" },
        { gesture: "context", button: "secondary" },
      ],
    }),
  ).toMatchObject({ ok: true });
  expect(
    hitTester.replace([
      {
        targetId: 10n,
        ownerId: 10n,
        rect: { column: 0, row: 0, width: 3, height: 2 },
        layer: "modal",
        paintOrder: 1,
        visible: true,
        pointerEvents: "auto",
      },
      {
        targetId: 20n,
        ownerId: 20n,
        rect: { column: 3, row: 0, width: 5, height: 2 },
        layer: "modal",
        paintOrder: 0,
        visible: true,
        pointerEvents: "auto",
      },
      {
        targetId: 1n,
        ownerId: 1n,
        rect: { column: 8, row: 0, width: 4, height: 2 },
        layer: "content",
        paintOrder: 0,
        visible: true,
        pointerEvents: "auto",
      },
    ]),
  ).toEqual({ ok: true, value: true });
  const gestures: string[] = [];
  for (const nodeId of [10n, 20n]) {
    expect(
      dispatcher.addListener(nodeId, "target", (event) => {
        if (event.input.kind === "pointer") {
          gestures.push(`${event.input.gesture}:${event.input.button}`);
        }
      }),
    ).toMatchObject({ ok: true });
  }
  const invocations: CommandInvocation[] = [];
  const host = new InputInteractionHost(
    omitUndefinedFor<InputInteractionHostOptions>({
      commands,
      dispatcher,
      focus,
      hitTester,
      onCommand:
        overrides.onCommand ??
        (overrides.onCommandAsync === undefined
          ? (invocation) => {
              invocations.push(invocation);
            }
          : undefined),
      onCommandAsync:
        overrides.onCommandAsync === undefined
          ? undefined
          : async (invocation) => {
              invocations.push(invocation);
              await overrides.onCommandAsync?.(invocation);
            },
    }),
  );
  return { focus, gestures, host, invocations };
}

export function nestedModalMouseFixture() {
  const commands = new CommandRegistry();
  const dispatcher = new EventDispatcher();
  const focus = new FocusManager();
  const hitTester = new HitTester();
  const targets = [
    { nodeId: 1n, parentId: null, layer: "content" as const, focusable: true },
    { nodeId: 10n, parentId: null, layer: "modal" as const, focusable: true },
    { nodeId: 11n, parentId: 10n, layer: "modal" as const, focusable: false },
    { nodeId: 20n, parentId: 10n, layer: "modal" as const, focusable: true },
    { nodeId: 21n, parentId: 20n, layer: "modal" as const, focusable: false },
  ];
  for (const target of targets) {
    expect(
      dispatcher.registerTarget({
        ...target,
        visible: true,
        pointerEvents: "auto",
        disabled: false,
      }),
    ).toEqual({ ok: true, value: true });
  }
  expect(
    focus.replaceScopes([
      { id: "root", nodeIds: [1n] },
      { id: "lower", nodeIds: [10n], modal: true, parentId: "root" },
      { id: "upper", nodeIds: [20n], modal: true, parentId: "lower" },
    ]),
  ).toEqual({ ok: true, value: true });
  expect(focus.pushModal("lower")).toEqual({ ok: true, value: 1n });
  expect(focus.focus(10n)).toEqual({ ok: true, value: 10n });
  expect(focus.pushModal("upper")).toEqual({ ok: true, value: 10n });
  expect(focus.focus(20n)).toEqual({ ok: true, value: 20n });

  for (const [commandId, targetId] of [
    ["lower.backdrop", 11n],
    ["upper.submit", 20n],
    ["upper.backdrop", 21n],
  ] as const) {
    expect(
      commands.register({
        id: commandId,
        title: commandId,
        source: "modal-scope",
        targetId,
        pointerRoutes: [
          { gesture: "activate", button: "primary" },
          { gesture: "context", button: "secondary" },
        ],
      }),
    ).toMatchObject({ ok: true });
  }
  expect(
    hitTester.replace([
      {
        targetId: 10n,
        ownerId: 10n,
        rect: { column: 0, row: 0, width: 3, height: 2 },
        layer: "modal",
        paintOrder: 0,
        visible: true,
        pointerEvents: "auto",
      },
      {
        targetId: 11n,
        ownerId: 11n,
        rect: { column: 3, row: 0, width: 3, height: 2 },
        layer: "modal",
        paintOrder: 1,
        visible: true,
        pointerEvents: "auto",
      },
      {
        targetId: 20n,
        ownerId: 20n,
        rect: { column: 6, row: 0, width: 3, height: 2 },
        layer: "modal",
        paintOrder: 2,
        visible: true,
        pointerEvents: "auto",
      },
      {
        targetId: 21n,
        ownerId: 21n,
        rect: { column: 9, row: 0, width: 3, height: 2 },
        layer: "modal",
        paintOrder: 3,
        visible: true,
        pointerEvents: "auto",
      },
      {
        targetId: 1n,
        ownerId: 1n,
        rect: { column: 12, row: 0, width: 3, height: 2 },
        layer: "content",
        paintOrder: 0,
        visible: true,
        pointerEvents: "auto",
      },
    ]),
  ).toEqual({ ok: true, value: true });

  const listenerCounts = new Map<bigint, number>(targets.map(({ nodeId }) => [nodeId, 0]));
  for (const { nodeId } of targets) {
    expect(
      dispatcher.addListener(nodeId, "target", () => {
        const count = listenerCounts.get(nodeId);
        if (count === undefined) throw new Error(`missing listener count for ${nodeId}`);
        listenerCounts.set(nodeId, count + 1);
      }),
    ).toMatchObject({ ok: true });
  }
  const invocations: CommandInvocation[] = [];
  const host = new InputInteractionHost({
    commands,
    dispatcher,
    focus,
    hitTester,
    onCommand: (invocation) => {
      invocations.push(invocation);
    },
  });
  return { focus, host, invocations, listenerCounts };
}

export function parse(input: string): readonly InputEvent[] {
  return new TerminalInputDecoder().feed(input, { atMs: 1 });
}

export function firstEvent(events: readonly InputEvent[]): InputEvent {
  const event = events.at(0);
  if (event === undefined) throw new Error("input fixture did not produce an event");
  return event;
}

export function mouseClick(button: "primary" | "secondary", column: number): readonly InputEvent[] {
  const code = button === "primary" ? 0 : 2;
  return parse(`${escape}[<${code};${column};1M${escape}[<${code};${column};1m`);
}

export function mouseWheel(delta: -1 | 0 | 1, column = 3, row = 2): InputMouseEvent {
  return Object.freeze({
    type: "mouse" as const,
    action: "wheel" as const,
    button: "none" as const,
    column,
    row,
    delta,
    modifiers: Object.freeze([]),
    routeGeneration: "0",
  });
}

export function recordWheelTrace(trace: string[], event: SyntheticInteractionEvent): void {
  if (event.kind === "wheel" && event.input.kind === "wheel") {
    trace.push(`wheel:${event.input.deltaRow}`);
  } else if (event.kind === "keyboard") {
    trace.push("keyboard");
  }
}

export function recordWheelDelta(deltas: number[], event: SyntheticInteractionEvent): void {
  if (event.kind === "wheel" && event.input.kind === "wheel") deltas.push(event.input.deltaRow);
}

export function receiptEventType(result: ReturnType<InputInteractionHost["dispatch"]>): string {
  return result.ok ? result.value.event.type : "error";
}

export function required<Value>(value: Value | undefined): Value {
  if (value === undefined) throw new Error("test fixture did not provide a value");
  return value;
}

export function accessibilityFixture() {
  const result = createAccessibilitySnapshot({
    focusedNodeId: null,
    fullResync: true,
    nodes: [],
    revision: 1n,
    sessionGeneration: 1n,
  });
  if (!result.ok) throw new Error(`unexpected accessibility error: ${result.error.code}`);
  return result.value;
}

export function textInputHostFixture(
  onKey: (event: Extract<InputEvent, { type: "key" }>) => InputInteractionHandlerResult,
  onText: (event: Extract<InputEvent, { type: "text" }>) => InputInteractionHandlerResult,
  asynchronous: boolean,
) {
  const commands = new CommandRegistry();
  const dispatcher = new EventDispatcher();
  const focus = new FocusManager();
  const hitTester = new HitTester();
  for (const target of [
    { nodeId: 2n, focusable: true },
    { nodeId: 3n, focusable: true },
  ]) {
    expect(
      dispatcher.registerTarget({
        nodeId: target.nodeId,
        parentId: null,
        layer: "content",
        visible: true,
        pointerEvents: "auto",
        focusable: target.focusable,
        disabled: false,
      }),
    ).toEqual({ ok: true, value: true });
  }
  expect(focus.registerScope({ id: "main", nodeIds: [2n, 3n] })).toEqual({
    ok: true,
    value: true,
  });
  const accessibility = createAccessibilitySnapshot({
    focusedNodeId: 2n,
    fullResync: true,
    nodes: [
      {
        id: 2n,
        parentId: null,
        role: "textbox",
        name: "prompt",
        state: { checked: null, disabled: false, expanded: null, selected: false },
      },
      {
        id: 3n,
        parentId: null,
        role: "button",
        name: "other",
        state: { checked: null, disabled: false, expanded: null, selected: false },
      },
    ],
    revision: 1n,
    sessionGeneration: 1n,
  });
  if (!accessibility.ok) throw new Error(accessibility.error.code);
  const host = new InputInteractionHost(
    omitUndefinedFor<InputInteractionHostOptions>({
      commands,
      dispatcher,
      focus,
      hitTester,
      onKey: asynchronous ? undefined : onKey,
      onKeyAsync: asynchronous ? (event) => Promise.resolve(onKey(event)) : undefined,
      onText: asynchronous ? undefined : onText,
      onTextAsync: asynchronous ? (event) => Promise.resolve(onText(event)) : undefined,
    }),
  );
  expect(
    host.replaceArtifacts({
      accessibility: accessibility.value,
      bindings: [],
      focusOrder: [2n, 3n],
      focusScopes: [{ id: "main", nodeIds: [2n, 3n] }],
      hitRegions: [],
      parents: [
        { childId: 2n, parentId: null },
        { childId: 3n, parentId: null },
      ],
      sceneRevision: "1",
      sessionGeneration: "1",
      targets: [
        {
          nodeId: 2n,
          parentId: null,
          layer: "content",
          visible: true,
          pointerEvents: "auto",
          focusable: true,
          disabled: false,
        },
        {
          nodeId: 3n,
          parentId: null,
          layer: "content",
          visible: true,
          pointerEvents: "auto",
          focusable: true,
          disabled: false,
        },
      ],
    }),
  ).toEqual({ ok: true, value: true });
  expect(focus.focus(2n)).toEqual({ ok: true, value: 2n });
  return { focus, host };
}

export function preparedArtifact(
  result: ReturnType<InputInteractionHost["prepareArtifacts"]>,
): InputInteractionArtifactPreparation {
  if (!result.ok) throw new Error(result.error.received[0] ?? result.error.code);
  return result.value;
}
