import { EventEmitter } from "node:events";
import { type ReactElement } from "react";
import { describe, expect, it } from "vitest";
import {
  inputControllerMetadataFor,
  lowerSemanticTreeWithMetadata,
  type UIElement,
} from "@sytui/jsx";
import * as Native from "@sytui/ui";
import {
  Checkbox,
  Composer,
  DocumentEditor,
  Editor,
  Form,
  FormField,
  Input,
  Radio,
  SecretInput,
  Slider,
  Switch,
  createRoot,
  type ReactRoot,
} from "@sytui/react";
import { TextInputController } from "../../sytui-controllers/src/text-input.ts";
import { DocumentEditorController } from "../../sytui-controllers/src/document-editor.ts";
import { createSourceApp } from "../../sytui/src/host-app.ts";
import { reactRootFrameSource } from "../../sytui/src/react-root-source.ts";

function required<Value>(value: Value | undefined): Value {
  if (value === undefined) throw new Error("missing controlled catalogue value");
  return value;
}

function nodes(element: UIElement): readonly UIElement[] {
  return [element, ...element.children.flatMap(nodes)];
}

const shape = (element: UIElement): unknown => ({
  kind: element.kind,
  props: element.props,
  children: element.children.map(shape),
});
function scene(root: ReactRoot) {
  const result = lowerSemanticTreeWithMetadata(root.snapshot.element, {
    baseRevision: null,
    focusedNodeId: null,
    revision: root.snapshot.revision,
    sessionGeneration: 1n,
    viewport: { columns: 80, rows: 24 },
  });
  if (!result.ok) throw new Error(result.error.code);
  return result.value.scene;
}

describe("controlled React catalogue", () => {
  it("invokes all eleven native factories without duplicating their projection", () => {
    const controller = new TextInputController({ value: "draft" });
    const document = new DocumentEditorController("alpha\nbeta");
    const cases: readonly [ReactElement, UIElement][] = [
      [<Input controller={controller} />, Native.Input({ controller })],
      [
        <SecretInput columns={80} controller={controller} />,
        Native.SecretInput({ columns: 80, controller }),
      ],
      [<Editor controller={controller} />, Native.Editor({ controller })],
      [<DocumentEditor controller={document} />, Native.DocumentEditor({ controller: document })],
      [
        <Composer columns={80} controller={controller} />,
        Native.Composer({ columns: 80, controller }),
      ],
      [<Checkbox columns={80} checked />, Native.Checkbox({ columns: 80, checked: true })],
      [<Switch columns={80} checked />, Native.Switch({ columns: 80, checked: true })],
      [<Slider columns={80} value={25} />, Native.Slider({ columns: 80, value: 25 })],
      [<Radio columns={80} checked />, Native.Radio({ columns: 80, checked: true })],
      [<Form label="settings" />, Native.Form({ label: "settings" })],
      [<FormField label="name" />, Native.FormField({ label: "name" })],
    ];
    try {
      for (const [react, native] of cases) {
        const root = createRoot();
        try {
          root.render(react);
          const actual = required(root.snapshot.element);
          expect(shape(actual)).toEqual(shape(native));
          expect(nodes(actual).every((node) => !("controller" in node.props))).toBe(true);
          for (const [index, node] of nodes(native).entries()) {
            expect(inputControllerMetadataFor(required(nodes(actual)[index]))).toEqual(
              inputControllerMetadataFor(node),
            );
          }
        } finally {
          root.unmount();
        }
      }
    } finally {
      controller.dispose();
      document.dispose();
    }
  });

  it.each(["input", "editor", "secret", "composer"] as const)(
    "preserves %s controller value, selection, caret and focus through keyed streaming commits",
    async (kind) => {
      const first = new TextInputController({
        value: "alpha",
        multiline: kind === "editor" || kind === "composer",
      });
      const second = new TextInputController({ value: "other" });
      const root = createRoot();
      const field = (name: string, controller: TextInputController): ReactElement => {
        const props = { label: name, controller };
        if (kind === "editor") return <Editor {...props} height={6} />;
        if (kind === "secret") return <SecretInput {...props} />;
        if (kind === "composer") return <Composer {...props} />;
        return <Input {...props} />;
      };
      const render = (reversed: boolean, chunk: number): void =>
        root.render(
          <view style={{ layout: { direction: "column" } }}>
            <text>{`stream:${chunk}`}</text>
            {(reversed
              ? ([
                  ["b", second],
                  ["a", first],
                ] as const)
              : ([
                  ["a", first],
                  ["b", second],
                ] as const)
            ).map(([name, controller]) => (
              <FormField key={name} label={name}>
                {field(name, controller)}
              </FormField>
            ))}
          </view>,
        );
      const input = Object.assign(new EventEmitter(), {
        isTTY: false,
        pause: (): void => undefined,
        resume: (): void => undefined,
      });
      const output = Object.assign(new EventEmitter(), {
        isTTY: false,
        columns: 80,
        rows: 24,
        write: (_bytes: Uint8Array): boolean => true,
      });
      render(false, 0);
      scene(root);
      const app = createSourceApp({
        source: reactRootFrameSource(root),
        actions: root.actionRegistry,
        advanced: { input, output, rawMode: false, interrupts: { enabled: false } },
      });
      try {
        await app.start();
        expect(first.snapshot.focused).toBe(true);
        const focused = app.interaction.snapshot.focusedNodeId;
        expect(focused).not.toBeNull();
        expect(first.setSelection(1, 4).ok).toBe(true);
        const before = first.snapshot;
        for (let chunk = 1; chunk <= 4; chunk += 1) {
          render(chunk % 2 === 1, chunk);
          await app.whenIdle();
          expect(app.interaction.snapshot.focusedNodeId).toBe(focused);
          expect(first.snapshot).toMatchObject({
            value: before.value,
            cursor: before.cursor,
            selectionStart: before.selectionStart,
            selectionEnd: before.selectionEnd,
            caret: before.caret,
            focused: true,
          });
          expect(second.snapshot.value).toBe("other");
          expect(second.snapshot.focused).toBe(false);
        }
        await expect(
          app.interaction.dispatchAsync({
            type: "paste",
            text: "Z",
            routeGeneration: "1",
          }),
        ).resolves.toMatchObject({ ok: true, value: { handled: true } });
        await app.whenIdle();
        expect(first.snapshot).toMatchObject({
          value: "aZa",
          cursor: 2,
          selectionStart: 2,
          selectionEnd: 2,
        });
        render(false, 5);
        await app.whenIdle();
        await expect(
          app.interaction.dispatchAsync({
            type: "text",
            text: "日本",
            composition: "end",
            compositionCursor: 2,
            routeGeneration: "1",
          }),
        ).resolves.toMatchObject({ ok: true, value: { handled: true } });
        await app.whenIdle();
        expect(first.snapshot).toMatchObject({ value: "aZ日本a", cursor: 4, composition: null });
        expect(second.snapshot.value).toBe("other");
      } finally {
        await app.close();
        root.unmount();
        first.dispose();
        second.dispose();
      }
    },
  );

  it.each(["form", "composer"] as const)(
    "dispatches %s generated submit routes once with committed closures",
    async (kind) => {
      const root = createRoot();
      const calls: string[] = [];
      const render = (chunk: number): void =>
        root.render(
          kind === "form" ? (
            <Form
              label="send"
              submitCommandId="submit"
              onAction={(context) => {
                calls.push(`${chunk}:${context.commandId}`);
              }}
            />
          ) : (
            <Composer
              value="draft"
              submitCommandId="submit"
              onAction={(context) => {
                calls.push(`${chunk}:${context.commandId}`);
              }}
            />
          ),
        );
      try {
        render(0);
        const firstScene = scene(root);
        const submit = required(firstScene.nodes.find((node) => node.semantics?.role === "button"));
        render(1);
        await expect(
          root.actionRegistry.dispatch(firstScene, submit.id, { kind: "keyboard", key: "Enter" }),
        ).resolves.toMatchObject({ ok: true });
        const current = scene(root);
        const button = required(current.nodes.find((node) => node.semantics?.role === "button"));
        await expect(
          root.actionRegistry.dispatch(current, button.id, {
            kind: "pointer",
            gesture: "activate",
            button: "primary",
          }),
        ).resolves.toMatchObject({ ok: true });
        expect(calls).toEqual(["1:submit", "1:submit"]);
      } finally {
        root.unmount();
      }
    },
  );
});

it("reconciles form submit and composer attachment slots without serializing React values", () => {
  const root = createRoot();
  try {
    root.render(
      <Form submit={<Switch columns={80} label="custom submit" />}>
        <Composer columns={80} attachments={<Input value="attachment" />} />
      </Form>,
    );
    expect(nodes(root.snapshot.element).some((node) => node.props.label === "custom submit")).toBe(
      true,
    );
    expect(nodes(root.snapshot.element).some((node) => node.props.value === "attachment")).toBe(
      true,
    );
  } finally {
    root.unmount();
  }
});
