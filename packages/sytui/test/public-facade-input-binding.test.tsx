import { createElement, type ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { TextInputController } from "../src/controllers/index.ts";
import { TerminalInputDecoder, type InputInteractionReceipt } from "../src/host/index.ts";
import { Button } from "../src/index.ts";
import {
  appOptions,
  DeferredOutput,
  ESC,
  pointerEventAt,
  required,
  requireHitRegion,
  requireInteractionArtifacts,
  TestInput,
  TestOutput,
  waitForInput,
} from "./public-facade-fixtures.ts";
import { createSourceApp } from "../src/host-app.ts";
import { createTestFrameSource, type TestFrameSource } from "./support/host-source.ts";

type Values = readonly string[];

interface Around {
  readonly lead?: ReactNode;
  readonly trail?: ReactNode;
}

/** One focusable `input` per value, between an optional lead and trail element. */
function inputs(values: Values, around: Around): ReactNode {
  return createElement(
    "view",
    { className: "flex-col" },
    around.lead,
    ...values.map((value, index) => createElement("input", { key: index, value })),
    around.trail,
  );
}

/** A source that renders the controllers' values and repaints whenever one of them changes. */
function boundSource(
  controllers: readonly TextInputController[],
  around: Around,
): TestFrameSource<Values> {
  const values = (): Values => controllers.map((controller) => controller.snapshot.value);
  const source = createTestFrameSource({
    initialState: values(),
    render: (state) => inputs(state, around),
  });
  for (const controller of controllers) controller.subscribe(() => source.setState(values()));
  return source;
}

/**
 * The source for `controllers` and the native nodes of its focus order (lead, inputs, trail), read
 * from a throwaway app that replays the same tree: node ids are allocated in tree order from a
 * fresh session, so they match the real app's. Probe inputs carry a value because an empty
 * input does not take initial focus.
 */
async function bound(controllers: readonly TextInputController[], around: Around = {}) {
  const probe = createSourceApp({
    ...appOptions(new TestInput(), new TestOutput()),
    source: boundSource(
      controllers.map(() => new TextInputController({ value: "probe" })),
      around,
    ),
  });
  const ids: bigint[] = [];
  try {
    await probe.start();
    await probe.whenIdle();
    const count =
      controllers.length +
      (around.lead === undefined ? 0 : 1) +
      (around.trail === undefined ? 0 : 1);
    for (let index = 0; index < count; index += 1) {
      const focused = probe.interaction.snapshot.focusedNodeId;
      if (focused === null) throw new Error("the probe lost focus");
      ids.push(focused);
      await probe.interaction.dispatchAsync(key("tab"));
    }
  } finally {
    await probe.close();
  }
  return { ids, source: boundSource(controllers, around) };
}

function key(name: string, modifiers: readonly ("ctrl" | "shift" | "alt")[] = []) {
  return { key: name, modifiers, routeGeneration: "1", type: "key" as const };
}

function text(value: string, type: "text" | "paste" = "text") {
  return { routeGeneration: "1", text: value, type };
}

function valueOf(
  pickFirst: boolean,
  first: TextInputController,
  second: TextInputController,
): string {
  return (pickFirst ? first : second).snapshot.value;
}

function maybeInput(open: boolean, value: string): ReactNode {
  return open ? createElement("input", { value }) : null;
}

function focusedNode(nodeId: bigint | null): bigint {
  if (nodeId === null) throw new Error("nothing is focused");
  return nodeId;
}

function id(ids: readonly bigint[], index: number): bigint {
  return required(ids[index]);
}

describe("public facade explicit input bindings", () => {
  it("bridges public input controllers for focus, editing, paste, and focus boundaries", async () => {
    const controller = new TextInputController({ maxLength: 2 });
    const { ids, source } = await bound([controller], {
      trail: createElement(Button, null, "submit"),
    });
    const app = createSourceApp({
      ...appOptions(new TestInput(), new TestOutput()),
      inputBinding: { nodeId: id(ids, 0), controller },
      source,
    });

    await app.start();
    expect(controller.snapshot.focused).toBe(true);

    await expect(app.interaction.dispatchAsync(text("a"))).resolves.toMatchObject({
      ok: true,
      value: { handled: true },
    });
    await expect(app.interaction.dispatchAsync(text("b", "paste"))).resolves.toMatchObject({
      ok: true,
      value: { handled: true },
    });
    await app.whenIdle();
    expect(controller.snapshot.value).toBe("ab");

    for (const name of ["left", "right", "home", "end", "backspace", "delete"]) {
      await expect(app.interaction.dispatchAsync(key(name))).resolves.toMatchObject({
        ok: true,
        value: { handled: true },
      });
    }
    expect(controller.snapshot.value).toBe("a");

    await expect(app.interaction.dispatchAsync(key("tab"))).resolves.toMatchObject({
      ok: true,
      value: { handled: true },
    });
    await app.whenIdle();
    await app.invalidate();
    expect(app.interaction.snapshot.focusedNodeId).toBe(id(ids, 1));
    expect(controller.snapshot.focused).toBe(false);
    await expect(app.interaction.dispatchAsync(key("backspace"))).resolves.toMatchObject({
      ok: true,
      value: { handled: false },
    });
    await expect(app.interaction.dispatchAsync(text("z", "paste"))).resolves.toMatchObject({
      ok: true,
      value: { handled: false },
    });
    expect(controller.snapshot.value).toBe("a");
    await app.close();
  });

  it("routes multiple public controllers only to their focused numeric Input IDs", async () => {
    const first = new TextInputController();
    const second = new TextInputController();
    const { ids, source } = await bound([first, second]);
    const app = createSourceApp({
      ...appOptions(new TestInput(), new TestOutput()),
      inputBindings: [
        { nodeId: id(ids, 0), controller: first },
        { nodeId: id(ids, 1), controller: second },
      ],
      source,
    });

    await app.start();
    expect(first.snapshot.focused).toBe(true);
    expect(second.snapshot.focused).toBe(false);
    await expect(app.interaction.dispatchAsync(text("a"))).resolves.toMatchObject({
      ok: true,
      value: { handled: true },
    });

    await expect(app.interaction.dispatchAsync(key("tab"))).resolves.toMatchObject({
      ok: true,
      value: { handled: true },
    });
    await app.invalidate();
    expect(first.snapshot.focused).toBe(false);
    expect(second.snapshot.focused).toBe(true);
    await expect(app.interaction.dispatchAsync(text("b"))).resolves.toMatchObject({
      ok: true,
      value: { handled: true },
    });

    const firstRegion = requireHitRegion(
      requireInteractionArtifacts(app.interaction.artifacts).hitRegions,
      id(ids, 0),
    );
    const pointer = pointerEventAt(firstRegion);
    await expect(
      app.interaction.dispatchAsync({ ...pointer, action: "press" }),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      app.interaction.dispatchAsync({ ...pointer, action: "release" }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    await app.invalidate();
    expect(first.snapshot.focused).toBe(true);
    expect(second.snapshot.focused).toBe(false);
    await expect(app.interaction.dispatchAsync(text("c", "paste"))).resolves.toMatchObject({
      ok: true,
      value: { handled: true },
    });

    expect(first.snapshot.value).toBe("ca");
    expect(second.snapshot.value).toBe("b");
    await app.close();
  });

  it("routes Kitty associated text through the parser and public input facade", async () => {
    const controller = new TextInputController();
    const { ids, source } = await bound([controller]);
    const app = createSourceApp({
      ...appOptions(new TestInput(), new TestOutput()),
      inputBinding: { nodeId: id(ids, 0), controller },
      source,
    });

    await app.start();

    const parser = new TerminalInputDecoder({ routeGeneration: "1" });
    const parseKey = (sequence: string, atMs: number): InputInteractionReceipt["event"] => {
      return required(parser.feed(sequence, { atMs })[0]);
    };

    const composed = parseKey(`${ESC}[97;1:2;101:769u`, 1);
    expect(composed).toMatchObject({ type: "key", eventType: "repeat", text: "e\u0301" });
    await expect(app.interaction.dispatchAsync(composed)).resolves.toMatchObject({
      ok: true,
      value: {
        route: "text",
        handled: true,
        event: { type: "key", eventType: "repeat", text: "e\u0301" },
      },
    });

    const azerty = parseKey(`${ESC}[38:49:49;4;49u`, 2);
    expect(azerty).toMatchObject({
      type: "key",
      key: "&",
      shiftedKey: "1",
      baseLayoutKey: "1",
      text: "1",
    });
    await expect(app.interaction.dispatchAsync(azerty)).resolves.toMatchObject({
      ok: true,
      value: {
        route: "text",
        handled: true,
        event: { type: "key", key: "&", shiftedKey: "1", baseLayoutKey: "1", text: "1" },
      },
    });

    const release = parseKey(`${ESC}[97;1:3;65:33u`, 3);
    expect(release).toMatchObject({ type: "key", eventType: "release", text: "A!" });
    await expect(app.interaction.dispatchAsync(release)).resolves.toMatchObject({
      ok: true,
      value: { route: "ignored", handled: false, event: release },
    });

    const ctrlC = required(parser.feed("\u0003", { atMs: 4 })[0]);
    expect(ctrlC).toMatchObject({ type: "key", key: "c", modifiers: ["ctrl"] });
    await expect(app.interaction.dispatchAsync(ctrlC)).resolves.toMatchObject({
      ok: true,
      value: { route: "keyboard", handled: false, event: ctrlC },
    });

    await app.whenIdle();
    expect(controller.snapshot.value).toBe("e\u03011");
    await app.close();
  });

  it.each([
    ["key", key("left"), "onKeyAsync", ["ab", "cd"], ["ab", "cd"], [1, 2]],
    ["text", text("a"), "onTextAsync", ["", ""], ["a", ""], [1, 0]],
    ["paste", text("p", "paste"), "onPasteAsync", ["", ""], ["p", ""], [1, 0]],
  ] as const)(
    "pins async %s input to the binding focused before an existing handler awaits",
    async (_name, event, option, initial, values, cursors) => {
      const first = new TextInputController({ value: initial[0] });
      const second = new TextInputController({ value: initial[1] });
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const { ids, source } = await bound([first, second]);
      const app = createSourceApp({
        ...appOptions(new TestInput(), new TestOutput()),
        inputBindings: [
          { nodeId: id(ids, 0), controller: first },
          { nodeId: id(ids, 1), controller: second },
        ],
        interactionOptions: {
          [option]: async () => {
            entered.resolve();
            await release.promise;
            return false;
          },
        },
        source,
      });

      await app.start();
      const pending = app.interaction.dispatchAsync(event);
      await entered.promise;
      const queued = app.interaction.dispatchAsync(key("tab"));
      release.resolve();

      await expect(pending).resolves.toMatchObject({ ok: true, value: { handled: true } });
      await expect(queued).resolves.toMatchObject({ ok: true, value: { handled: true } });
      expect([first.snapshot.cursor, second.snapshot.cursor]).toEqual(cursors);
      expect([first.snapshot.value, second.snapshot.value]).toEqual(values);
      await app.close();
    },
  );

  it("does not mark an input focused when another focusable leads the scope", async () => {
    const controller = new TextInputController();
    const { ids, source } = await bound([controller], {
      lead: createElement(Button, null, "action"),
    });
    const app = createSourceApp({
      ...appOptions(new TestInput(), new TestOutput()),
      inputBinding: { nodeId: id(ids, 1), controller },
      source,
    });

    await app.start();
    expect(controller.snapshot.focused).toBe(false);
    await expect(app.interaction.dispatchAsync(key("tab"))).resolves.toMatchObject({
      ok: true,
      value: { handled: true },
    });
    await app.invalidate();
    expect(controller.snapshot.focused).toBe(true);
    await app.close();
  });

  it("routes supported editor keys and leaves unknown keys unhandled", async () => {
    const controller = new TextInputController();
    const { ids, source } = await bound([controller]);
    const app = createSourceApp({
      ...appOptions(new TestInput(), new TestOutput()),
      inputBinding: { nodeId: id(ids, 0), controller },
      source,
    });

    await app.start();
    expect(app.interaction.dispatch(key("up"))).toMatchObject({
      ok: true,
      value: { handled: true },
    });
    await expect(app.interaction.dispatchAsync(key("c", ["ctrl"]))).resolves.toMatchObject({
      ok: true,
      value: { handled: false },
    });
    await expect(app.interaction.dispatchAsync(key("f1"))).resolves.toMatchObject({
      ok: true,
      value: { handled: false },
    });
    expect(controller.snapshot.value).toBe("");
    await app.close();
  });

  it("reconciles a conditionally mounted input binding across close and open", async () => {
    interface Shown {
      readonly open: boolean;
    }
    const make = (controller: TextInputController) => {
      const source = createTestFrameSource<Shown>({
        initialState: { open: false },
        render: ({ open }) =>
          createElement("view", null, maybeInput(open, controller.snapshot.value)),
      });
      controller.subscribe(() => source.setState({ ...source.getSnapshot() }));
      return source;
    };
    // Replay open once in a throwaway app: the input's node id is the next one allocated.
    const probeSource = make(new TextInputController({ value: "probe" }));
    const probe = createSourceApp({
      ...appOptions(new TestInput(), new TestOutput()),
      source: probeSource,
    });
    await probe.start();
    probeSource.setState({ open: true });
    await probe.whenIdle();
    const nodeId = focusedNode(probe.interaction.snapshot.focusedNodeId);
    await probe.close();

    const controller = new TextInputController();
    const source = make(controller);
    const app = createSourceApp({
      ...appOptions(new TestInput(), new TestOutput()),
      inputBinding: { nodeId, controller },
      source,
    });

    await app.start();
    expect(controller.snapshot.focused).toBe(false);
    source.setState({ open: true });
    await app.whenIdle();
    await app.invalidate();
    expect(controller.snapshot.focused).toBe(true);
    await expect(app.interaction.dispatchAsync(text("x"))).resolves.toMatchObject({
      ok: true,
      value: { handled: true },
    });
    expect(controller.snapshot.value).toBe("x");

    source.setState({ open: false });
    await app.whenIdle();
    await app.invalidate();
    expect(app.interaction.artifacts?.accessibility.nodes.map((node) => node.id)).toEqual([]);
    expect(app.interaction.snapshot.focusedNodeId).toBe(null);
    expect(controller.snapshot.focused).toBe(false);
    expect(controller.snapshot.value).toBe("x");
    await app.close();
  });

  it("keeps committed input metadata during a deferred repaint", async () => {
    type Active = "first" | "second";
    const make = (first: TextInputController, second: TextInputController) => {
      const source = createTestFrameSource<Active>({
        initialState: "first",
        render: (active) =>
          createElement(
            "view",
            { className: "flex-col" },
            createElement("text", null, active),
            createElement("input", {
              key: active,
              value: valueOf(active === "first", first, second),
            }),
          ),
      });
      const repaint = (): void => source.invalidate("controller");
      first.subscribe(repaint);
      second.subscribe(repaint);
      return source;
    };
    // Replay the switch once: the second input is the next node allocated after the first.
    const probeSource = make(
      new TextInputController({ value: "probe" }),
      new TextInputController({ value: "probe" }),
    );
    const probe = createSourceApp({
      ...appOptions(new TestInput(), new TestOutput()),
      source: probeSource,
    });
    await probe.start();
    const firstId = focusedNode(probe.interaction.snapshot.focusedNodeId);
    probeSource.setState("second");
    await probe.whenIdle();
    const secondId = focusedNode(probe.interaction.snapshot.focusedNodeId);
    await probe.close();

    const first = new TextInputController();
    const second = new TextInputController();
    const output = new DeferredOutput();
    const source = make(first, second);
    const app = createSourceApp({
      ...appOptions(new TestInput(), output),
      inputBindings: [
        { nodeId: firstId, controller: first },
        { nodeId: secondId, controller: second },
      ],
      source,
    });

    await app.start();
    expect(first.snapshot.focused).toBe(true);
    output.block();
    source.setState("second");
    const repaint = app.invalidate();
    await output.writeStarted.promise;

    await expect(app.interaction.dispatchAsync(text("x"))).resolves.toMatchObject({
      ok: true,
      value: { handled: true },
    });
    expect(first.snapshot.value).toBe("x");
    expect(second.snapshot.value).toBe("");
    expect(app.interaction.artifacts?.accessibility.nodes.map((node) => node.id)).toContain(
      String(firstId),
    );

    output.release();
    await repaint;
    await app.whenIdle();
    expect(second.snapshot.focused).toBe(true);
    expect(first.snapshot.focused).toBe(false);
    await app.close();
  });

  it("wraps an existing async key handler without bypassing controller editing", async () => {
    const controller = new TextInputController({ value: "ab" });
    let consume = false;
    const { ids, source } = await bound([controller]);
    const app = createSourceApp({
      ...appOptions(new TestInput(), new TestOutput()),
      inputBinding: { nodeId: id(ids, 0), controller },
      interactionOptions: { onKeyAsync: () => consume },
      source,
    });

    await app.start();
    await expect(app.interaction.dispatchAsync(key("left"))).resolves.toMatchObject({
      ok: true,
      value: { handled: true },
    });
    expect(controller.snapshot.cursor).toBe(1);

    consume = true;
    await expect(app.interaction.dispatchAsync(key("right"))).resolves.toMatchObject({
      ok: true,
      value: { handled: true },
    });
    expect(controller.snapshot.cursor).toBe(1);
    await app.close();
  });

  it("handles an over-limit paste without changing the bound input", async () => {
    const controller = new TextInputController({ maxLength: 1 });
    const { ids, source } = await bound([controller]);
    const app = createSourceApp({
      ...appOptions(new TestInput(), new TestOutput()),
      inputBinding: { nodeId: id(ids, 0), controller },
      source,
    });

    await app.start();
    await expect(app.interaction.dispatchAsync(text("ab", "paste"))).resolves.toMatchObject({
      ok: true,
      value: { handled: true },
    });
    expect(controller.snapshot.value).toBe("");
    await expect(app.interaction.dispatchAsync(text("a", "paste"))).resolves.toMatchObject({
      ok: true,
      value: { handled: true },
    });
    expect(controller.snapshot.value).toBe("a");
    await app.close();
  });

  it("normalizes parser editing keys through the public input binding", async () => {
    const input = new TestInput();
    const controller = new TextInputController({ value: "ab" });
    const { ids, source } = await bound([controller]);
    const app = createSourceApp({
      ...appOptions(input, new TestOutput()),
      inputBinding: { nodeId: id(ids, 0), controller },
      source,
    });

    await app.start();
    const running = app.run();
    await waitForInput(input);
    input.emit(
      "data",
      Uint8Array.from([
        0x1b, 0x5b, 0x44, 0x08, 0x1b, 0x5b, 0x43, 0x1b, 0x5b, 0x48, 0x1b, 0x5b, 0x46, 0x1b, 0x5b,
        0x33, 0x7e,
      ]),
    );
    input.emit("data", Uint8Array.from([0x03]));
    await expect(running).resolves.toMatchObject({ outcome: "closed", signal: "interrupt" });
    expect(controller.snapshot.value).toBe("b");
    expect(app.lastError).toBeNull();
    await app.close();
  });
});
