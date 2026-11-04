import { EventEmitter } from "node:events";

import { describe, expect, it } from "vitest";
import { DialogController, TextInputController } from "@sytui/controllers";
import type { AccessibilityNode } from "@sytui/spec";
import { Combobox, Editor, FormField, Input, SecretInput } from "@sytui/ui";
import { Button, CommandPalette } from "../../sytui-ui/src/index.ts";
import { inputControllerMetadataFor, retainInputControllerMetadata, View } from "@sytui/jsx";
import { collectSceneNodeIds, resolveViewportTree } from "@sytui/jsx/_internal/semantic-projection";

import {
  attachInput,
  createControllerSource,
  createInputAttachment,
  createInputRef,
  type SytuiInputStream,
  type SytuiOutputStream,
} from "../src/index.ts";
import {
  createInputAttachmentManager,
  createInputAwareSource,
  type SytuiInputAttachmentController,
} from "../src/input-attachment.ts";
import type { UIElement } from "../src/public-types.ts";
import { createSourceApp } from "../src/host-app.ts";
import { createTestFrameSource } from "./support/frame-producer.ts";
import type { FrameSource } from "../src/frame-producer.ts";

class TestInput extends EventEmitter implements SytuiInputStream {
  readonly isTTY = true;
  readonly columns = 20;
  readonly rows = 4;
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

class TestOutput extends EventEmitter implements SytuiOutputStream {
  readonly isTTY = true;
  readonly columns = 20;
  readonly rows = 4;

  write(_bytes: Uint8Array): boolean {
    return true;
  }
}

class PrivateStateSource implements FrameSource<null> {
  #whenIdleCalls = 0;

  get idleCalls(): number {
    return this.#whenIdleCalls;
  }

  getSnapshot(): null {
    return null;
  }

  render(): UIElement {
    return inputElement();
  }

  subscribe(): () => void {
    return () => undefined;
  }

  whenIdle(): Promise<void> {
    this.#whenIdleCalls += 1;
    return Promise.resolve();
  }

  dispose(): void {}
}

function inputElement(): UIElement {
  return Object.freeze({
    kind: "input" as const,
    key: null,
    props: Object.freeze({}),
    children: Object.freeze([]),
  });
}

function requireBigInt(value: unknown): bigint {
  if (typeof value !== "bigint") throw new Error("attachment preview did not allocate an ID");
  return value;
}

function sceneNodeId(element: UIElement): bigint {
  const id = collectSceneNodeIds(element).values().next().value;
  if (id === undefined) throw new Error("input element has no scene ID");
  return BigInt(id);
}

function namedAccessibilityNode(
  nodes: readonly AccessibilityNode[] | undefined,
  role: string,
  name: string,
): AccessibilityNode | undefined {
  return nodes?.find((node) => node.role === role && node.name === name);
}

function inputTree(children: readonly UIElement[]): UIElement {
  return Object.freeze({
    kind: "view" as const,
    key: null,
    props: Object.freeze({}),
    children: Object.freeze(children),
  });
}

function requireInputChild(element: UIElement): UIElement {
  const child = element.children.find((candidate) => candidate.kind === "input");
  if (child === undefined) throw new Error("FormField did not retain its input control");
  return child;
}

function reconstructElement(element: UIElement): UIElement {
  return Object.freeze({
    ...element,
    props: Object.freeze({ ...element.props }),
    children: Object.freeze(element.children.map(reconstructElement)),
  });
}

function hostileAttachmentController(unsubscribe: () => void): SytuiInputAttachmentController {
  return {
    snapshot: Object.freeze({ focused: false, value: "", cursor: 0 }),
    dispatch: () => ({ ok: true, value: null }),
    subscribe: () => unsubscribe,
  };
}

function transientCleanup(
  failure: Error,
  onAttempt: () => void,
  onSuccess: () => void = (): void => undefined,
): () => void {
  let pending = true;
  return () => {
    onAttempt();
    if (pending) {
      pending = false;
      throw failure;
    }
    onSuccess();
  };
}

describe("facade input attachments", () => {
  it("routes native typing through an explicitly identified palette query", async () => {
    const queryController = new TextInputController();
    const dialogController = new DialogController({ invokerId: "palette-invoker", open: true });
    const source = createControllerSource({
      controllers: { dialog: dialogController, query: queryController },
      source: createTestFrameSource({
        initialState: null,
        render: () =>
          View({
            children: [
              Button({ id: "palette-invoker", label: "open command palette" }),
              CommandPalette({
                id: "command-palette",
                items: [
                  { id: "settings", label: "Open settings" },
                  { id: "profiles", label: "Profiles" },
                  { id: "deploy", label: "Deploy application" },
                ],
                open: true,
                queryController,
                dialogController,
                invokerId: "palette-invoker",
              }),
            ],
          }),
      }),
    });
    const app = createSourceApp({
      source,
      advanced: {
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
        input: new TestInput(),
        output: new TestOutput(),
      },
    });
    const queryNodeId = sceneNodeId(Input({ id: "command-palette:query" }));

    try {
      await app.start();
      const querySceneId = queryNodeId.toString(10);
      const resultsNodeId = sceneNodeId(Input({ id: "command-palette:results" })).toString(10);
      const initialAccessibility = app.interaction.artifacts?.accessibility;
      const initialQuery = namedAccessibilityNode(
        initialAccessibility?.nodes,
        "textbox",
        "command search",
      );
      expect(initialQuery?.id).toBe(querySceneId);
      expect(initialQuery?.relationships).toContain(resultsNodeId);
      expect(initialAccessibility?.focusedNodeId).toBe(querySceneId);

      const receipt = await app.interaction.dispatchAsync({
        routeGeneration: "1",
        text: "Profiles",
        type: "text",
      });
      expect(receipt).toMatchObject({ ok: true, value: { handled: true } });
      await app.whenIdle();

      expect(queryController.snapshot.value).toBe("Profiles");
      const updatedAccessibility = app.interaction.artifacts?.accessibility;
      expect(
        updatedAccessibility?.nodes
          .filter((node) => node.role === "listitem")
          .map((node) => node.name),
      ).toEqual(["Profiles"]);
      expect(
        namedAccessibilityNode(updatedAccessibility?.nodes, "textbox", "command search")?.id,
      ).toBe(querySceneId);
    } finally {
      await app.close();
    }
  });

  it("keeps one keyed query binding across rerenders and retires replaced or removed controllers", () => {
    const first = new TextInputController();
    const second = new TextInputController();
    const manager = createInputAttachmentManager([]);
    try {
      manager.discover(
        CommandPalette({ id: "palette", columns: 20, open: true, queryController: first }),
      );
      const queryId = sceneNodeId(Input({ id: "palette:query" }));
      expect(manager.bindings()).toEqual([{ nodeId: queryId, controller: first }]);
      manager.discover(
        CommandPalette({ id: "palette", columns: 20, open: true, queryController: first }),
      );
      expect(manager.bindings()).toEqual([{ nodeId: queryId, controller: first }]);
      manager.discover(
        CommandPalette({ id: "palette", columns: 20, open: true, queryController: second }),
      );
      expect(manager.bindings()).toEqual([{ nodeId: queryId, controller: second }]);
      manager.discover(inputTree([]));
      expect(manager.bindings()).toEqual([]);
    } finally {
      manager.dispose();
    }
  });

  it("binds a controlled Input under its author-supplied scene ID", () => {
    const controller = new TextInputController();
    const manager = createInputAttachmentManager([]);
    try {
      manager.discover(inputTree([Input({ id: "field", label: "Field", controller })]));
      expect(manager.bindings()).toEqual([
        { nodeId: sceneNodeId(Input({ id: "field" })), controller },
      ]);
    } finally {
      manager.dispose();
    }
  });

  it("rejects a controller shared by two keyed palette queries without publishing bindings", () => {
    const queryController = new TextInputController();
    const manager = createInputAttachmentManager([]);
    try {
      expect(() =>
        manager.discover(
          inputTree([
            CommandPalette({ id: "first", columns: 20, open: true, queryController }),
            CommandPalette({ id: "second", columns: 20, open: true, queryController }),
          ]),
        ),
      ).toThrow("an input attachment can only be used once in one rendered tree");
      expect(manager.bindings()).toEqual([]);
    } finally {
      manager.dispose();
    }
  });

  it("synchronizes authored read-only state on keyed retained inputs", () => {
    const controller = new TextInputController({ value: "A" });
    const input = retainInputControllerMetadata(
      Input({ id: "keyed-readonly", label: "name", readOnly: true }),
      controller,
    );
    const manager = createInputAttachmentManager([]);

    try {
      manager.discover(input);
      expect(manager.bindings()).toHaveLength(1);
      expect(controller.snapshot.readOnly).toBe(true);
      expect(
        controller.dispatch({ kind: "command", commandId: "input.insert", text: "x" }),
      ).toMatchObject({ ok: true, value: { changed: false } });
      expect(controller.snapshot.value).toBe("A");
    } finally {
      manager.dispose();
    }
  });

  it("fails closed for keyed retained read-only inputs without a setter", () => {
    const controller = hostileAttachmentController(() => undefined);
    const input = retainInputControllerMetadata(
      Input({ id: "keyed-readonly", label: "name", readOnly: true }),
      controller,
    );
    const manager = createInputAttachmentManager([]);

    expect(() => manager.discover(input)).toThrow(
      "read-only input attachments require a read-only controller",
    );
    expect(manager.bindings()).toEqual([]);
    manager.dispose();
  });

  it("retains the attachment controller when the input already has metadata", () => {
    const inputController = new TextInputController();
    const attachmentController = new TextInputController();
    const attached = createInputRef(attachmentController).attach(
      Input({ controller: inputController, label: "input" }),
    );

    expect(inputControllerMetadataFor(attached)).toMatchObject({
      controller: attachmentController,
    });
  });

  it("retains attached FormField controller identity through public interactions", async () => {
    const controller = new TextInputController();
    const ref = createInputRef(controller);
    const attached = ref.attach(<Input controller={controller} label="name" />);
    const field = FormField({
      label: "name",
      children: attached,
    });
    const enhancedInput = requireInputChild(field);

    expect(enhancedInput).not.toBe(attached);
    expect(inputControllerMetadataFor(attached)?.controller).toBe(controller);

    const manager = createInputAttachmentManager([]);

    manager.discover(field);
    expect(manager.bindings()).toHaveLength(1);
    expect(manager.bindings()[0]?.controller).toBe(controller);
    expect(typeof manager.bindings()[0]?.nodeId).toBe("bigint");
    manager.dispose();

    let renders = 0;
    const app = createSourceApp({
      source: {
        getSnapshot: (): null => null,
        render: (): UIElement => {
          renders += 1;
          return field;
        },
        subscribe: (): (() => void) => (): void => undefined,
        dispose: (): void => undefined,
      },
      advanced: {
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
        input: new TestInput(),
        output: new TestOutput(),
      },
    });

    await app.start();
    expect(controller.snapshot.focused).toBe(true);
    const rendersBeforeEdit = renders;
    await expect(
      app.interaction.dispatchAsync({ routeGeneration: "1", text: "a", type: "text" }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    await app.whenIdle();
    expect(controller.snapshot.value).toBe("a");
    expect(renders).toBeGreaterThan(rendersBeforeEdit);
    await app.close();
  });

  it("propagates authored read-only state to an attached controller", () => {
    const controller = new TextInputController({ value: "A😀B" });
    expect(controller.setSelection(1, "A😀".length)).toMatchObject({ ok: true });
    const ref = createInputRef(controller);
    const attached = ref.attach(<Input controller={controller} label="name" readOnly />);
    expect(attached.props.readOnly).toBe(true);
    const manager = createInputAttachmentManager([]);
    manager.discover(attached);

    expect(controller.snapshot.readOnly).toBe(true);
    const before = controller.snapshot;
    expect(
      controller.dispatch({ kind: "command", commandId: "input.insert", text: "x" }),
    ).toMatchObject({ ok: true, value: { changed: false } });
    expect(controller.snapshot).toBe(before);
    expect(controller.snapshot).toMatchObject({ value: "A😀B", selectedText: "😀" });
    expect(controller.copy()).toEqual({ ok: true, value: "😀" });
    manager.dispose();
  });

  it("accepts an already read-only structural controller without editing it", () => {
    const controller: SytuiInputAttachmentController = {
      snapshot: Object.freeze({ focused: false, value: "A", cursor: 1, readOnly: true }),
      dispatch: () => ({ ok: true, value: null }),
      subscribe: () => (): void => undefined,
    };
    const attached = createInputRef(controller).attach(<Input label="name" readOnly />);
    const manager = createInputAttachmentManager([]);

    expect(attached.props.readOnly).toBe(true);
    expect(() => manager.discover(attached)).not.toThrow();
    expect(manager.bindings()).toHaveLength(1);
    manager.dispose();
  });

  it("does not trust an inherited snapshot read-only witness without a setter", () => {
    const snapshot = { focused: false, value: "A", cursor: 1 };
    Object.setPrototypeOf(snapshot, { readOnly: true });
    const controller = {
      snapshot,
      dispatch: () => ({ ok: true as const, value: null }),
      subscribe: () => (): void => undefined,
    } satisfies SytuiInputAttachmentController;

    expect(() => createInputRef(controller).attach(<Input label="name" readOnly />)).toThrow(
      "read-only input attachments require a read-only controller",
    );
  });

  it("does not trust an accessor snapshot read-only witness without a setter", () => {
    const snapshot = { focused: false, value: "A", cursor: 1 };
    Object.defineProperty(snapshot, "readOnly", { configurable: true, get: () => true });
    const controller = {
      snapshot,
      dispatch: () => ({ ok: true as const, value: null }),
      subscribe: () => (): void => undefined,
    } satisfies SytuiInputAttachmentController;

    expect(() => createInputRef(controller).attach(<Input label="name" readOnly />)).toThrow(
      "read-only input attachments require a read-only controller",
    );
  });

  it("does not trust a proxy snapshot read-only witness without a setter", () => {
    const snapshot = new Proxy(
      { focused: false, value: "A", cursor: 1 },
      {
        get: (
          target: { focused: boolean; value: string; cursor: number },
          property: PropertyKey,
          receiver: object,
        ): unknown => Reflect.get({ ...target, readOnly: true }, property, receiver) as unknown,
      },
    );
    const controller = {
      snapshot,
      dispatch: () => ({ ok: true as const, value: null }),
      subscribe: () => (): void => undefined,
    } satisfies SytuiInputAttachmentController;

    expect(() => createInputRef(controller).attach(<Input label="name" readOnly />)).toThrow(
      "read-only input attachments require a read-only controller",
    );
  });

  it("fails closed when a read-only attachment cannot update its controller", () => {
    const controller = hostileAttachmentController(() => undefined);

    expect(() => createInputRef(controller).attach(<Input label="name" readOnly />)).toThrow(
      "read-only input attachments require a read-only controller",
    );
  });

  it("fails closed when a read-only controller does not publish its update", () => {
    const controller = {
      ...hostileAttachmentController(() => undefined),
      setReadOnly: () => ({ ok: true as const, value: null }),
    };

    expect(() => createInputRef(controller).attach(<Input label="name" readOnly />)).toThrow(
      "read-only input attachment controller did not apply read-only state",
    );
  });

  it("owns IDs, focus, controller invalidation, and cleanup for two inputs", async () => {
    const first = new TextInputController();
    const second = new TextInputController();
    const firstRef = createInputAttachment(first);
    const secondRef = createInputRef(second);
    let renders = 0;
    const source: FrameSource<null> = {
      getSnapshot: (): null => null,
      render: (): ReturnType<typeof Input> => {
        renders += 1;
        return (
          <view>
            {firstRef.attach(
              <Input
                controller={first}
                style={{ layout: { height: { kind: "cells", value: 1 } } }}
              />,
            )}
            {attachInput(
              secondRef,
              <Input
                controller={second}
                style={{ layout: { height: { kind: "cells", value: 1 } } }}
              />,
            )}
          </view>
        );
      },
      subscribe: (): (() => void) => (): void => undefined,
      dispose: (): void => undefined,
    };
    const app = createSourceApp({
      source,
      advanced: {
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
        input: new TestInput(),
        output: new TestOutput(),
      },
    });

    await app.start();
    expect(first.snapshot.focused).toBe(true);
    expect(second.snapshot.focused).toBe(false);
    expect(
      app.interaction.artifacts?.accessibility.nodes.filter((node) => node.role === "textbox"),
    ).toHaveLength(2);
    const rendersAfterStart = renders;

    await expect(
      app.interaction.dispatchAsync({ routeGeneration: "1", text: "a", type: "text" }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    await app.whenIdle();
    expect(first.snapshot.value).toBe("a");
    expect(renders).toBeGreaterThan(rendersAfterStart);

    await expect(
      app.interaction.dispatchAsync({
        key: "tab",
        modifiers: [],
        routeGeneration: "1",
        type: "key",
      }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    await app.invalidate();
    expect(first.snapshot.focused).toBe(false);
    expect(second.snapshot.focused).toBe(true);

    await expect(
      app.interaction.dispatchAsync({ routeGeneration: "1", text: "b", type: "text" }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    await app.whenIdle();
    expect(second.snapshot.value).toBe("b");

    const rendersBeforeClose = renders;
    await app.close();
    expect(first.dispatch({ kind: "command", commandId: "input.insert", text: "z" }).ok).toBe(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(renders).toBe(rendersBeforeClose);
  });

  it("infers multiline input handling from an attached Editor", async () => {
    const controller = new TextInputController();
    const ref = createInputAttachment(controller);
    const source: FrameSource<null> = {
      getSnapshot: (): null => null,
      render: (): ReturnType<typeof Editor> => ref.attach(<Editor controller={controller} />),
      subscribe: (): (() => void) => (): void => undefined,
      dispose: (): void => undefined,
    };
    const app = createSourceApp({
      source,
      advanced: {
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
        input: new TestInput(),
        output: new TestOutput(),
      },
    });

    await app.start();
    await expect(
      app.interaction.dispatchAsync({
        key: "enter",
        modifiers: [],
        routeGeneration: "1",
        type: "key",
      }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    expect(controller.snapshot.value).toBe("\n");
    await app.close();
  });

  it("attaches a SecretInput composite to its one native input", async () => {
    const secret = "controller-secret";
    const controller = new TextInputController({ value: secret });
    const ref = createInputRef(controller);
    const source: FrameSource<null> = {
      getSnapshot: (): null => null,
      render: (): ReturnType<typeof SecretInput> =>
        ref.attach(<SecretInput controller={controller} label="token" />),
      subscribe: (): (() => void) => (): void => undefined,
      dispose: (): void => undefined,
    };
    const app = createSourceApp({
      source,
      advanced: {
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
        input: new TestInput(),
        output: new TestOutput(),
      },
    });

    await app.start();
    expect(controller.snapshot.focused).toBe(true);
    expect(app.interaction.artifacts?.bindings).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "input.focus" })]),
    );
    expect(JSON.stringify(app.interaction.artifacts?.accessibility)).not.toContain(secret);

    await expect(
      app.interaction.dispatchAsync({
        key: "Enter",
        modifiers: [],
        routeGeneration: "1",
        type: "key",
      }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    await app.close();
  });

  it("auto-attaches a combobox query controller when its composite ID is authored", async () => {
    const controller = new TextInputController({ value: "re" });
    const source: FrameSource<null> = {
      getSnapshot: (): null => null,
      render: (): ReturnType<typeof Combobox> =>
        Combobox({
          id: "command",
          items: [
            { id: "open", label: "Open" },
            { id: "rename", label: "Rename" },
          ],
          autocomplete: "inline",
          open: true,
          queryController: controller,
        }),
      subscribe: (): (() => void) => (): void => undefined,
      dispose: (): void => undefined,
    };
    const app = createSourceApp({
      source,
      advanced: {
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
        input: new TestInput(),
        output: new TestOutput(),
      },
    });

    await app.start();
    const inputNode = app.interaction.artifacts?.accessibility.nodes.find(
      (node) => node.role === "textbox",
    );
    expect(inputNode?.id).toMatch(/^\d+$/);
    expect(controller.snapshot.focused).toBe(true);

    await expect(
      app.interaction.dispatchAsync({ routeGeneration: "1", text: "!", type: "text" }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    await app.whenIdle();
    expect(controller.snapshot.value).toBe("re!");
    await app.close();
  });

  it("discovers a responsive combobox from the live tree at each viewport width", () => {
    const controller = new TextInputController({ value: "re" });
    const root = Combobox({
      id: "command",
      items: [
        { id: "open", label: "Open" },
        { id: "rename", label: "Rename" },
      ],
      autocomplete: "inline",
      open: true,
      queryController: controller,
    });
    const manager = createInputAttachmentManager([]);

    const narrow = manager.discover(
      resolveViewportTree(root, { viewport: { columns: 20, rows: 4 } }),
    );
    const narrowBinding = manager.bindings()[0];
    const wide = manager.discover(
      resolveViewportTree(root, { viewport: { columns: 80, rows: 4 } }),
    );
    const wideBinding = manager.bindings()[0];

    expect(narrowBinding?.controller).toBe(controller);
    expect(wideBinding?.controller).toBe(controller);
    expect(wideBinding?.nodeId).toBe(narrowBinding?.nodeId);
    expect(inputControllerMetadataFor(narrow.children[0])?.controller).toBe(controller);
    expect(inputControllerMetadataFor(wide.children[0])?.controller).toBe(controller);
    manager.dispose();
  });

  it("skips an authored ID that collides with the next generated attachment ID", async () => {
    const preview = createInputRef(new TextInputController());
    const previewId = requireBigInt(preview.attach(inputElement()).props.id);
    const controller = new TextInputController({ value: "re" });
    const renderCombobox = (): UIElement =>
      Combobox({
        id: previewId + 1n,
        items: [{ id: "rename", label: "Rename" }],
        autocomplete: "inline",
        open: true,
        queryController: controller,
      });
    const manager = createInputAttachmentManager([]);

    manager.discover(renderCombobox());
    const attachedNodeId = manager.bindings()[0]?.nodeId;
    expect(attachedNodeId).not.toBe(previewId + 1n);
    manager.discover(renderCombobox());
    expect(manager.bindings()[0]?.nodeId).toBe(attachedNodeId);
    manager.dispose();

    const source: FrameSource<null> = {
      getSnapshot: (): null => null,
      render: renderCombobox,
      subscribe: (): (() => void) => (): void => undefined,
      dispose: (): void => undefined,
    };
    const app = createSourceApp({
      source,
      advanced: {
        environment: {
          inputIsTTY: true,
          outputIsTTY: true,
          platform: "linux",
          rawModeAvailable: true,
          term: "xterm-256color",
        },
        input: new TestInput(),
        output: new TestOutput(),
      },
    });

    await app.start();
    const initialInputNode = app.interaction.artifacts?.accessibility.nodes.find(
      (node) => node.role === "textbox",
    );
    expect(initialInputNode?.id).not.toBe((previewId + 1n).toString(10));
    expect(controller.snapshot.focused).toBe(true);

    await expect(
      app.interaction.dispatchAsync({ routeGeneration: "1", text: "!", type: "text" }),
    ).resolves.toMatchObject({ ok: true, value: { handled: true } });
    await app.whenIdle();
    const rerenderedInputNode = app.interaction.artifacts?.accessibility.nodes.find(
      (node) => node.role === "textbox",
    );
    expect(rerenderedInputNode?.id).toBe(initialInputNode?.id);
    expect(controller.snapshot.value).toBe("re!");
    await app.close();
  });

  it("retains a composite attachment when its wrapper is reconstructed", () => {
    const controller = new TextInputController();
    const attached = createInputRef(controller).attach(
      <SecretInput controller={controller} label="token" />,
    );
    const reconstructed = reconstructElement(attached);
    const manager = createInputAttachmentManager([]);

    manager.discover(reconstructed);
    expect(manager.bindings()).toHaveLength(1);
    expect(manager.bindings()[0]?.controller).toBe(controller);
    expect(typeof manager.bindings()[0]?.nodeId).toBe("bigint");
    manager.dispose();
  });

  it("rejects one attached input rendered at multiple positions", () => {
    const controller = new TextInputController();
    const attached = createInputRef(controller).attach(inputElement());
    const manager = createInputAttachmentManager([]);

    expect(() => manager.discover(inputTree([attached, attached]))).toThrow(
      "an input attachment can only be used once in one rendered tree",
    );
    manager.dispose();
  });

  it("rejects one retained input identity rendered at multiple positions", () => {
    const controller = new TextInputController();
    const input = Input({ controller, label: "name" });
    const manager = createInputAttachmentManager([]);

    expect(() => manager.discover(inputTree([input, input]))).toThrow(
      "an input attachment can only be used once in one rendered tree",
    );
    manager.dispose();
  });

  it("keeps shared non-input structure traversable without treating it as a duplicate", () => {
    const shared = inputTree([]);
    const manager = createInputAttachmentManager([]);

    expect(() => manager.discover(inputTree([shared, shared]))).not.toThrow();
    expect(manager.bindings()).toEqual([]);
    manager.dispose();
  });

  it("keeps cyclic non-input structure bounded", () => {
    const children: UIElement[] = [];
    const cycle = {
      kind: "view" as const,
      key: null,
      props: Object.freeze({}),
      children,
    } satisfies UIElement;
    children.push(cycle);
    const manager = createInputAttachmentManager([]);

    expect(() => manager.discover(cycle)).not.toThrow();
    expect(manager.bindings()).toEqual([]);
    manager.dispose();
  });

  it("preserves authored occupancy outside a cycle for automatic input IDs", () => {
    const preview = createInputRef(new TextInputController());
    const previewId = requireBigInt(preview.attach(inputElement()).props.id);
    const controller = new TextInputController();
    const input = Input({ controller, label: "name" });
    const outside = Object.freeze({
      kind: "view" as const,
      key: null,
      props: Object.freeze({ id: previewId + 1n }),
      children: Object.freeze([input]),
    });
    const children: UIElement[] = [outside];
    const root = {
      kind: "view" as const,
      key: null,
      props: Object.freeze({}),
      children,
    } satisfies UIElement;
    children.push(root);
    const manager = createInputAttachmentManager([]);

    manager.discover(root);
    expect(manager.bindings()[0]?.nodeId).toBe(previewId + 2n);
    manager.dispose();
  });

  it("does not recover an attachment from a copied public scene ID", () => {
    const controller = new TextInputController();
    const attached = createInputRef(controller).attach(inputElement());
    const copied = Object.freeze({
      ...inputElement(),
      props: Object.freeze({ id: attached.props.id }),
    });
    const manager = createInputAttachmentManager([]);

    manager.discover(copied);
    expect(manager.bindings()).toEqual([]);
    manager.dispose();
  });

  it("rejects retained metadata that conflicts with attachment provenance", () => {
    const controller = new TextInputController();
    const conflictingController = new TextInputController();
    const attached = createInputRef(controller).attach(inputElement());
    const conflicting = Object.freeze({
      ...attached,
      props: Object.freeze({ ...attached.props }),
    });
    retainInputControllerMetadata(conflicting, conflictingController);
    const manager = createInputAttachmentManager([]);

    expect(() => manager.discover(conflicting)).toThrow(
      "input attachment provenance conflicts with retained controller metadata",
    );
    manager.dispose();
  });

  it("does not leak an attachment into a separate manager through a copied ID", () => {
    const controller = new TextInputController();
    const attached = createInputRef(controller).attach(inputElement());
    const copied = Object.freeze({
      ...inputElement(),
      props: Object.freeze({ id: attached.props.id }),
    });
    const first = createInputAttachmentManager([]);
    const second = createInputAttachmentManager([]);

    first.discover(attached);
    second.discover(copied);
    expect(first.bindings()).toHaveLength(1);
    expect(second.bindings()).toEqual([]);
    first.dispose();
    second.dispose();
  });

  it("runs every attachment unsubscribe and clears the manager after cleanup failures", () => {
    const cleanupCalls: string[] = [];
    const first = createInputAttachment(
      hostileAttachmentController(() => {
        cleanupCalls.push("first");
        throw new Error("first unsubscribe failed");
      }),
    );
    const second = createInputAttachment(
      hostileAttachmentController(() => {
        cleanupCalls.push("second");
        throw new Error("second unsubscribe failed");
      }),
    );
    const manager = createInputAttachmentManager([]);
    manager.discover(inputTree([first.attach(inputElement()), second.attach(inputElement())]));

    expect(() => manager.dispose()).toThrow(AggregateError);
    expect(cleanupCalls).toEqual(["first", "second"]);
    expect(manager.bindings()).toEqual([]);
    expect(() => manager.dispose()).not.toThrow();
  });

  it("cancels active compositions before attachment disposal", () => {
    const controller = new TextInputController();
    const attachment = createInputAttachment(controller);
    const manager = createInputAttachmentManager([]);
    manager.discover(attachment.attach(inputElement()));

    expect(controller.dispatch({ kind: "command", commandId: "input.focus" }).ok).toBe(true);
    expect(
      controller.dispatch({
        kind: "command",
        commandId: "input.composition-start",
        text: "候補",
        compositionCursor: 2,
      }).ok,
    ).toBe(true);
    expect(controller.snapshot.composition).not.toBeNull();

    manager.dispose();

    expect(controller.snapshot).toMatchObject({ focused: false, composition: null, value: "" });
  });

  it("runs source subscriptions, manager disposal, and source disposal independently", () => {
    const cleanupCalls: string[] = [];
    const manager = createInputAttachmentManager([]);
    const source: FrameSource<null> = {
      getSnapshot: (): null => null,
      render: (): UIElement => inputElement(),
      subscribe: (): (() => void) =>
        transientCleanup(new Error("source unsubscribe failed"), () => {
          cleanupCalls.push("source unsubscribe");
        }),
      dispose: (): void => {
        cleanupCalls.push("source dispose");
        throw new Error("source dispose failed");
      },
    };
    const aware = createInputAwareSource(source, manager);
    aware.subscribe(() => undefined);

    expect(() => aware.dispose()).toThrow(AggregateError);
    expect(cleanupCalls).toEqual(["source unsubscribe", "source dispose"]);
    expect(() => aware.dispose()).not.toThrow();
    expect(cleanupCalls).toEqual(["source unsubscribe", "source dispose", "source unsubscribe"]);
  });

  it("fans out one upstream source subscription to every facade listener", () => {
    const upstreamListeners: Array<() => void> = [];
    let subscribeCalls = 0;
    let unsubscribeCalls = 0;
    const source: FrameSource<null> = {
      getSnapshot: (): null => null,
      render: (): UIElement => inputElement(),
      subscribe: (listener): (() => void) => {
        subscribeCalls += 1;
        upstreamListeners.push(listener);
        return () => {
          unsubscribeCalls += 1;
        };
      },
      dispose: (): void => undefined,
    };
    const aware = createInputAwareSource(source, createInputAttachmentManager([]));
    const notifications: string[] = [];
    const removeFirst = aware.subscribe(() => notifications.push("first"));
    const removeSecond = aware.subscribe(() => notifications.push("second"));

    expect(subscribeCalls).toBe(1);
    upstreamListeners[0]?.();
    expect(notifications).toEqual(["first", "second"]);

    removeFirst();
    expect(unsubscribeCalls).toBe(0);
    removeSecond();
    expect(unsubscribeCalls).toBe(1);
    aware.dispose();
  });

  it("retains a failed source cleanup without duplicating the upstream subscription", () => {
    let activeSubscriptions = 0;
    let subscribeCalls = 0;
    let unsubscribeCalls = 0;
    const source: FrameSource<null> = {
      getSnapshot: (): null => null,
      render: (): UIElement => inputElement(),
      subscribe: (): (() => void) => {
        subscribeCalls += 1;
        activeSubscriptions += 1;
        return transientCleanup(
          new Error("source unsubscribe failed"),
          () => {
            unsubscribeCalls += 1;
          },
          () => {
            activeSubscriptions -= 1;
          },
        );
      },
      dispose: (): void => undefined,
    };
    const aware = createInputAwareSource(source, createInputAttachmentManager([]));
    const removeFirst = aware.subscribe(() => undefined);

    expect(() => removeFirst()).toThrow(AggregateError);
    expect(activeSubscriptions).toBe(1);

    const removeSecond = aware.subscribe(() => undefined);
    expect(subscribeCalls).toBe(1);
    removeSecond();

    expect(unsubscribeCalls).toBe(2);
    expect(activeSubscriptions).toBe(0);
    aware.dispose();
  });

  it("forwards source idle waits with the source receiver", async () => {
    const source = new PrivateStateSource();
    const aware = createInputAwareSource(source, createInputAttachmentManager([]));

    await aware.whenIdle?.();

    expect(source.idleCalls).toBe(1);
    aware.dispose();
  });

  it("commits app source state before notifying every isolated listener", () => {
    const source = createTestFrameSource({
      initialState: 0,
      render: (state): UIElement => ({
        kind: "text",
        key: null,
        props: Object.freeze({ text: String(state) }),
        children: Object.freeze([]),
      }),
    });
    const notifications: string[] = [];
    source.subscribe(() => {
      notifications.push("throwing");
      throw new Error("listener failed");
    });
    source.subscribe(() => {
      notifications.push(`observed:${source.getSnapshot()}`);
    });

    expect(() => source.setState(1)).toThrow(AggregateError);
    expect(source.getSnapshot()).toBe(1);
    expect(notifications).toEqual(["throwing", "observed:1"]);
  });
});
