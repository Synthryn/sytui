import { describe, expect, it } from "vitest";
import { TextInputController } from "@sytui/controllers";
import { Button, Dialog, Editor, Input } from "@sytui/ui";
import { createInputRef, type UIElement } from "../src/index.ts";
import { appOptions, TestInput, TestOutput } from "./public-facade-fixtures.tsx";
import { createSourceApp } from "../src/host-app.ts";
import type { FrameSource } from "../src/frame-producer.ts";

function modalScene(visible: boolean, control: UIElement): UIElement {
  return (
    <view>
      <Button id={11n}>previous focus</Button>
      <Button id={22n}>invoker</Button>
      {visible ? (
        <Dialog id={33n} invokerId={22n}>
          {control}
        </Dialog>
      ) : null}
    </view>
  );
}

const controls = [
  { name: "input", create: (controller: TextInputController): UIElement => Input({ controller }) },
  {
    name: "editor",
    create: (controller: TextInputController): UIElement => Editor({ controller }),
  },
  {
    name: "explicit",
    create: (controller: TextInputController): UIElement =>
      createInputRef(controller).attach(Input({ controller })),
  },
];

describe("modal input attachment provenance", () => {
  it.each(controls)(
    "preserves the numeric invoker and restores focus with $name attachment",
    async ({ create }) => {
      const controller = new TextInputController();
      const control = create(controller);
      let open = false;
      let refresh: (() => void) | undefined;
      const source: FrameSource<boolean> = {
        getSnapshot: () => open,
        render: (visible) => modalScene(visible, control),
        subscribe: (listener) => {
          refresh = listener;
          return () => {
            refresh = undefined;
          };
        },
        dispose: () => undefined,
      };
      const app = createSourceApp({ ...appOptions(new TestInput(), new TestOutput()), source });
      try {
        await app.start();
        expect(app.interaction.snapshot.focusedNodeId).toBe(11n);
        open = true;
        refresh?.();
        await app.whenIdle();
        await app.invalidate();
        const modal = app.interaction.artifacts?.focusScopes.find((scope) => scope.modal);
        expect(modal).toMatchObject({ invokerId: 22n, parentId: "root" });
        open = false;
        refresh?.();
        await app.whenIdle();
        await app.invalidate();
        expect(app.interaction.snapshot.focusedNodeId).toBe(22n);
      } finally {
        await app.close();
      }
    },
  );
});
