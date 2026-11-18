import { describe, expect, it } from "vitest";
import { CommandRegistry } from "../../src/core/interaction-commands.ts";
import { EventDispatcher } from "../../src/core/interaction-events.ts";
import { FocusManager } from "../../src/core/interaction-focus.ts";
import { HitTester } from "../../src/core/interaction-pointer.ts";
import { type CommandInvocation } from "../../src/core/interaction-shared.ts";
import {
  InputInteractionHost,
  TerminalInputDecoder,
  type InputInteractionArtifactSnapshot,
} from "../../src/host/index.ts";

import {
  escape,
  hostFixture,
  parse,
  firstEvent,
  required,
  accessibilityFixture,
  preparedArtifact,
} from "./interaction-host-support.ts";

describe("SyTUI input interaction host", () => {
  it("does not dispatch stale mouse regions for disabled targets", () => {
    const commands = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    const focus = new FocusManager();
    const hitTester = new HitTester();
    expect(
      dispatcher.registerTarget({
        nodeId: 2n,
        parentId: null,
        layer: "content",
        visible: true,
        pointerEvents: "auto",
        focusable: true,
        disabled: true,
      }),
    ).toEqual({ ok: true, value: true });
    expect(focus.registerScope({ id: "main", nodeIds: [2n] })).toEqual({
      ok: true,
      value: true,
    });
    expect(
      commands.register({
        id: "button.activate",
        title: "activate button",
        source: "focused-component",
        targetId: 2n,
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      }),
    ).toMatchObject({ ok: true });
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
      ]),
    ).toEqual({ ok: true, value: true });
    const seen: string[] = [];
    expect(dispatcher.addListener(2n, "target", (event) => seen.push(event.kind)).ok).toBe(true);
    const host = new InputInteractionHost({ commands, dispatcher, focus, hitTester });

    const results = host.dispatchBatch(parse(`${escape}[<0;3;2M${escape}[<0;3;2m`));
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({
      ok: true,
      value: { route: "pointer", handled: false, targetId: null },
    });
    expect(results[1]).toMatchObject({
      ok: true,
      value: { route: "pointer", handled: false, targetId: null, command: null },
    });
    expect(seen).toEqual([]);
  });

  it("does not focus an enabled owner through a disabled child target", () => {
    const commands = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    const focus = new FocusManager();
    const hitTester = new HitTester();
    expect(
      dispatcher.registerTarget({
        nodeId: 2n,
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
        nodeId: 3n,
        parentId: 2n,
        layer: "content",
        visible: true,
        pointerEvents: "auto",
        focusable: false,
        disabled: true,
      }),
    ).toEqual({ ok: true, value: true });
    expect(focus.registerScope({ id: "main", nodeIds: [2n] })).toEqual({
      ok: true,
      value: true,
    });
    expect(
      commands.register({
        id: "button.activate",
        title: "activate button",
        source: "focused-component",
        targetId: 2n,
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      }),
    ).toMatchObject({ ok: true });
    expect(
      hitTester.replace([
        {
          targetId: 3n,
          ownerId: 2n,
          rect: { column: 2, row: 1, width: 4, height: 2 },
          layer: "content",
          paintOrder: 0,
          visible: true,
          pointerEvents: "auto",
        },
      ]),
    ).toEqual({ ok: true, value: true });
    const host = new InputInteractionHost({ commands, dispatcher, focus, hitTester });

    expect(host.dispatch(firstEvent(parse(`${escape}[<0;3;2M`)))).toMatchObject({
      ok: true,
      value: { route: "pointer", handled: false, targetId: null, pointer: { targetId: null } },
    });
    expect(focus.state.focusedNodeId).toBeNull();
  });

  it("activates a nested text target through its button owner", () => {
    const commands = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    const focus = new FocusManager();
    const hitTester = new HitTester();
    expect(
      dispatcher.registerTarget({
        nodeId: 2n,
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
        nodeId: 3n,
        parentId: 2n,
        layer: "content",
        visible: true,
        pointerEvents: "auto",
        focusable: false,
        disabled: false,
      }),
    ).toEqual({ ok: true, value: true });
    expect(focus.registerScope({ id: "main", nodeIds: [2n] })).toEqual({
      ok: true,
      value: true,
    });
    expect(
      commands.register({
        id: "button.activate",
        title: "activate button",
        source: "focused-component",
        targetId: 2n,
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      }),
    ).toEqual({ ok: true, value: { commandId: "button.activate", bindingCount: 1 } });
    expect(
      hitTester.replace([
        {
          targetId: 3n,
          ownerId: 2n,
          rect: { column: 2, row: 1, width: 4, height: 2 },
          layer: "content",
          paintOrder: 0,
          visible: true,
          pointerEvents: "auto",
        },
      ]),
    ).toEqual({ ok: true, value: true });

    const bubbledTargets: bigint[] = [];
    const targetEvents: bigint[] = [];
    expect(
      dispatcher.addListener(2n, "bubble", (event) => bubbledTargets.push(event.targetId)),
    ).toMatchObject({ ok: true });
    expect(
      dispatcher.addListener(3n, "target", (event) => targetEvents.push(event.targetId)),
    ).toMatchObject({ ok: true });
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
    expect(
      host.replaceArtifacts({
        accessibility: accessibilityFixture(),
        bindings: [
          {
            id: "button.activate",
            pointerRoutes: [{ gesture: "activate", button: "primary" }],
            source: "focused-component",
            targetId: 2n,
            title: "activate button",
          },
        ],
        focusOrder: [2n],
        focusScopes: [{ id: "main", nodeIds: [2n] }],
        hitRegions: [
          {
            targetId: 3n,
            ownerId: 2n,
            rect: { column: 2, row: 1, width: 4, height: 2 },
            layer: "content",
            paintOrder: 0,
            visible: true,
            pointerEvents: "auto",
          },
        ],
        parents: [
          { childId: 2n, parentId: null },
          { childId: 3n, parentId: 2n },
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
            parentId: 2n,
            layer: "content",
            visible: true,
            pointerEvents: "auto",
            focusable: false,
            disabled: false,
          },
        ],
      }),
    ).toEqual({ ok: true, value: true });

    const results = host.dispatchBatch(parse(`${escape}[<0;3;2M${escape}[<0;3;2m`));
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({
      ok: true,
      value: { targetId: 3n, pointer: { ownerId: 2n, activated: false } },
    });
    expect(results[1]).toMatchObject({
      ok: true,
      value: {
        targetId: 3n,
        handled: true,
        command: { commandId: "button.activate", inputRoute: "pointer", targetId: 2n },
        pointer: { ownerId: 2n, activated: true },
      },
    });
    expect(focus.state.focusedNodeId).toBe(2n);
    expect(invocations.map((invocation) => invocation.targetId)).toEqual([2n]);
    expect(targetEvents).toEqual([3n, 3n]);
    expect(bubbledTargets).toEqual([3n, 3n]);
  });

  it("keeps pointer capture and cancellation available to the host owner", () => {
    const { host } = hostFixture();
    const press = firstEvent(parse(`${escape}[<0;3;2M`));
    expect(host.dispatch(press)).toMatchObject({ ok: true, value: { targetId: 2n } });
    expect(host.capturePointer(2n)).toEqual({ ok: true, value: true });
    const move = firstEvent(parse(`${escape}[<32;9;2M`));
    expect(host.dispatch(move)).toMatchObject({
      ok: true,
      value: { targetId: 2n, pointer: { captured: true } },
    });
    expect(host.cancelPointer()).toMatchObject({
      ok: true,
      value: { targetId: 2n, cancelled: true, event: { event: { kind: "pointer" } } },
    });
  });

  it("replaces hit artifacts without losing press state or focus", () => {
    const { focus, host } = hostFixture();
    expect(host.dispatch(firstEvent(parse(`${escape}[<0;3;2M`)))).toMatchObject({
      ok: true,
      value: { targetId: 2n },
    });
    expect(
      host.replaceArtifacts({
        hitRegions: [
          {
            targetId: 2n,
            ownerId: 2n,
            rect: { column: 8, row: 1, width: 4, height: 2 },
            layer: "content",
            paintOrder: 1,
            visible: true,
            pointerEvents: "auto",
          },
        ],
      }),
    ).toEqual({ ok: true, value: true });
    expect(host.dispatch(firstEvent(parse(`${escape}[<0;9;2m`)))).toMatchObject({
      ok: true,
      value: { targetId: 2n, pointer: { activated: true } },
    });
    expect(focus.state.focusedNodeId).toBe(2n);
  });

  it("keeps text, resize, and terminal focus deterministic without swallowing errors", () => {
    const text: string[] = [];
    const { host } = hostFixture({
      onText: (value) => {
        text.push(value);
      },
    });
    const parser = new TerminalInputDecoder();
    const textEvent = firstEvent(parser.feed("hello", { atMs: 1 }));
    expect(host.dispatch(textEvent)).toMatchObject({
      ok: true,
      value: { route: "text", handled: true },
    });
    expect(text).toEqual(["hello"]);
    expect(host.dispatch({ type: "focus", focused: false, routeGeneration: "0" })).toMatchObject({
      ok: true,
      value: { route: "focus", handled: true, terminalFocused: false },
    });
    expect(
      host.dispatch({ type: "resize", columns: 80, rows: 24, routeGeneration: "0" }),
    ).toMatchObject({
      ok: true,
      value: { route: "resize", viewport: { columns: 80, rows: 24 } },
    });
    expect(host.snapshot).toMatchObject({
      focusedNodeId: null,
      terminalFocused: false,
      viewport: { columns: 80, rows: 24 },
      compositeKey: {
        allowOverlapping: true,
        contractCount: 0,
        conflicts: [],
        pending: [],
        pendingDeadline: null,
        pendingDisplay: null,
        pendingSince: null,
        timeoutMs: 1_000,
      },
    });
  });

  it("keeps non-printable text out of keyboard shortcut routing", () => {
    const text: string[] = [];
    const { host } = hostFixture({
      onText: (value) => {
        text.push(value);
      },
    });
    expect(host.dispatch({ type: "text", text: "\u007f", routeGeneration: "0" })).toMatchObject({
      ok: true,
      value: { route: "text", handled: true, command: null, keyboard: null },
    });
    expect(text).toEqual(["\u007f"]);
  });

  it("preflights artifacts against live limits and a non-default focus root", () => {
    const commands = new CommandRegistry({ maxBindings: 1, maxCommands: 1 });
    const dispatcher = new EventDispatcher({ maxTargets: 1 });
    const focus = new FocusManager({ maxScopes: 1, rootScopeId: "app-root" });
    const hitTester = new HitTester({ maxRegions: 1 });
    const host = new InputInteractionHost({
      commands,
      dispatcher,
      focus,
      hitTester,
    });
    const valid: InputInteractionArtifactSnapshot = {
      accessibility: accessibilityFixture(),
      bindings: [
        {
          id: "one",
          keyboardRoutes: [{ keys: [{ key: "a" }] }],
          source: "application",
          targetId: 1n,
          title: "one",
        },
      ],
      focusOrder: [1n],
      focusScopes: [{ id: "app-root", nodeIds: [1n] }],
      hitRegions: [
        {
          layer: "content",
          ownerId: 1n,
          paintOrder: 0,
          pointerEvents: "auto",
          rect: { column: 0, row: 0, width: 1, height: 1 },
          targetId: 1n,
          visible: true,
        },
      ],
      parents: [{ childId: 1n, parentId: null }],
      sceneRevision: "1",
      sessionGeneration: "1",
      targets: [
        {
          disabled: false,
          focusable: true,
          layer: "content",
          nodeId: 1n,
          parentId: null,
          pointerEvents: "auto",
          visible: true,
        },
      ],
    };
    expect(host.prepareArtifacts(valid)).toMatchObject({ ok: true });
    const first = preparedArtifact(host.prepareArtifacts(valid));
    const second = preparedArtifact(
      host.prepareArtifacts({
        ...valid,
        accessibility: { ...valid.accessibility, revision: "2" },
        sceneRevision: "2",
      }),
    );
    expect(host.commitArtifacts(second)).toEqual({ ok: true, value: true });
    expect(host.commitArtifacts(first)).toMatchObject({
      ok: false,
      error: { operation: "interaction.artifacts.commit" },
    });
    const delayedInput = {
      ...valid,
      bindings: [...valid.bindings],
      focusOrder: [...valid.focusOrder],
      focusScopes: [...valid.focusScopes],
      hitRegions: [...valid.hitRegions],
      parents: [...valid.parents],
      targets: [...valid.targets],
    };
    const delayed = preparedArtifact(host.prepareArtifacts(delayedInput));
    Object.assign(required(delayedInput.bindings.at(0)), { title: "mutated after prepare" });
    delayedInput.bindings.push({
      id: "late",
      keyboardRoutes: [{ keys: [{ key: "b" }] }],
      source: "application",
      targetId: 1n,
      title: "late",
    });
    expect(host.commitArtifacts(delayed)).toEqual({ ok: true, value: true });
    expect(host.artifacts).toMatchObject({
      bindings: [{ id: "one", title: "one" }],
    });
    expect(Object.isFrozen(host.artifacts)).toBe(true);
    expect(Object.isFrozen(host.artifacts?.bindings)).toBe(true);
    expect(Object.isFrozen(host.artifacts?.bindings.at(0))).toBe(true);
    expect(
      host.prepareArtifacts({
        ...valid,
        bindings: [
          ...valid.bindings,
          {
            id: "two",
            keyboardRoutes: [{ keys: [{ key: "b" }] }],
            source: "application",
            targetId: 1n,
            title: "two",
          },
        ],
      }),
    ).toMatchObject({ ok: false, error: { code: "interaction-limit-exceeded" } });
  });

  it("rejects reversed hit ownership during complete artifact admission", () => {
    const host = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
    });
    const invalid: InputInteractionArtifactSnapshot = {
      accessibility: accessibilityFixture(),
      bindings: [],
      focusOrder: [],
      focusScopes: [
        { id: "root", nodeIds: [] },
        { id: "lower", nodeIds: [10n], modal: true, parentId: "root" },
        { id: "upper", nodeIds: [20n], modal: true, parentId: "lower" },
      ],
      hitRegions: [
        {
          targetId: 11n,
          ownerId: 20n,
          rect: { column: 0, row: 0, width: 3, height: 2 },
          layer: "modal",
          paintOrder: 0,
          visible: true,
          pointerEvents: "auto",
        },
      ],
      parents: [
        { childId: 10n, parentId: null },
        { childId: 11n, parentId: 10n },
        { childId: 20n, parentId: 10n },
      ],
      sceneRevision: "1",
      sessionGeneration: "1",
      targets: [
        {
          nodeId: 10n,
          parentId: null,
          layer: "modal",
          visible: true,
          pointerEvents: "auto",
          focusable: true,
          disabled: false,
        },
        {
          nodeId: 11n,
          parentId: 10n,
          layer: "modal",
          visible: true,
          pointerEvents: "auto",
          focusable: false,
          disabled: false,
        },
        {
          nodeId: 20n,
          parentId: 10n,
          layer: "modal",
          visible: true,
          pointerEvents: "auto",
          focusable: true,
          disabled: false,
        },
      ],
    };
    expect(host.prepareArtifacts(invalid)).toMatchObject({
      ok: false,
      error: {
        code: "interaction-hit-test-invalid",
        operation: "interaction.artifacts.hit-regions",
      },
    });
  });
});
