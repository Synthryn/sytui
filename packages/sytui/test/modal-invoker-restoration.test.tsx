import { describe, expect, it } from "vitest";

import { DialogController, TextInputController } from "@sytui/controllers";
import { Button, ConfirmDialog, Dialog, Popover } from "@sytui/ui";
import type { UIElement } from "@sytui/jsx";
import { appOptions, renderModalInput, TestInput, TestOutput } from "./public-facade-fixtures.tsx";
import { createSourceApp } from "../src/host-app.ts";
import type { FrameSource } from "../src/frame-producer.ts";

function required<Value>(value: Value | undefined, label: string): Value {
  if (value === undefined) throw new Error(`${label} is missing`);
  return value;
}

function requiredId(value: bigint | null | undefined): bigint {
  if (value === undefined || value === null) throw new Error("modal invoker is missing");
  return value;
}

async function assertRestoresInvoker(
  createOverlay: (invokerId: string) => UIElement,
): Promise<void> {
  const invokerId = "trigger:secondary";
  const input = new TestInput();
  const output = new TestOutput();
  let open = false;
  let refresh: (() => void) | undefined;
  const source: FrameSource<Readonly<{ readonly open: boolean }>> = {
    getSnapshot: () => ({ open }),
    render: (state) => (
      <view>
        <Button id={11}>previous focus</Button>
        <Button id={invokerId}>explicit invoker</Button>
        {state.open ? createOverlay(invokerId) : null}
      </view>
    ),
    subscribe: (listener) => {
      refresh = listener;
      return () => {
        refresh = undefined;
      };
    },
    dispose: () => undefined,
  };
  const app = createSourceApp({ ...appOptions(input, output), source });

  try {
    await app.start();
    expect(app.interaction.snapshot.focusedNodeId).toBe(11n);

    open = true;
    refresh?.();
    await app.whenIdle();
    await app.invalidate();
    const modalScope = required(
      app.interaction.artifacts?.focusScopes.find((scope) => scope.modal === true),
      "modal focus scope",
    );
    const modalInvokerId = requiredId(modalScope.invokerId);
    expect(modalInvokerId).not.toBe(11n);

    open = false;
    refresh?.();
    await app.whenIdle();
    await app.invalidate();
    expect(app.interaction.snapshot.focusedNodeId).toBe(modalInvokerId);
  } finally {
    await app.close();
  }
}

describe("public app explicit modal invokers", () => {
  it("restores a ConfirmDialog invoker distinct from previously focused node", async () => {
    expect.hasAssertions();
    await assertRestoresInvoker((invokerId) => ConfirmDialog({ open: true, invokerId }));
  });

  it("restores a controller-owned ConfirmDialog invoker", async () => {
    expect.hasAssertions();
    await assertRestoresInvoker((invokerId) => {
      const controller = new DialogController();
      expect(controller.open(invokerId)).toMatchObject({ ok: true });
      return ConfirmDialog({ controller, invokerId: 11n });
    });
  });

  it("restores a Dialog invoker distinct from previously focused node", async () => {
    expect.hasAssertions();
    await assertRestoresInvoker((invokerId) =>
      Dialog({ invokerId, children: Button({ id: "modal-action", label: "modal action" }) }),
    );
  });

  it("restores bound input focus after modal publication", async () => {
    const controller = new TextInputController();
    let open = false;
    let refresh: (() => void) | undefined;
    const app = createSourceApp({
      ...appOptions(new TestInput(), new TestOutput()),
      inputBinding: { nodeId: 602n, controller },
      source: {
        getSnapshot: () => ({ open }),
        render: (state) => renderModalInput(state, controller),
        subscribe: (listener) => {
          refresh = listener;
          return () => {
            refresh = undefined;
          };
        },
        dispose: () => undefined,
      },
    });

    try {
      await app.start();
      expect(app.interaction.snapshot.focusedNodeId).toBe(601n);
      expect(controller.snapshot.focused).toBe(false);

      open = true;
      refresh?.();
      await app.whenIdle();
      await app.invalidate();
      expect(app.interaction.snapshot.focusedNodeId).toBe(602n);
      expect(controller.snapshot.focused).toBe(true);

      open = false;
      refresh?.();
      await app.whenIdle();
      await app.invalidate();
      expect(app.interaction.snapshot.focusedNodeId).toBe(601n);
      expect(controller.snapshot.focused).toBe(false);
    } finally {
      await app.close();
    }
  });

  it("restores a modal Popover invoker distinct from previously focused node", async () => {
    expect.hasAssertions();
    await assertRestoresInvoker((invokerId) =>
      Popover({
        invokerId,
        layer: "modal",
        open: true,
        children: Button({ id: "modal-action", label: "modal action" }),
      }),
    );
  });
});
