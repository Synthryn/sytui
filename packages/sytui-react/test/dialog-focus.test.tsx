import { EventEmitter } from "node:events";
import { useEffect, useState, useSyncExternalStore, type ReactElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { DialogController, TextInputController } from "@sytui/controllers";
import { Button, Dialog, Input, createRoot } from "@sytui/react";
import { createSourceApp } from "../../sytui/src/host-app.ts";
import { reactRootFrameSource } from "../../sytui/src/react-root-source.ts";

afterEach(() => {
  vi.unstubAllEnvs();
});

const key = (value: string) => ({
  key: value,
  modifiers: [],
  routeGeneration: "1",
  type: "key" as const,
});

const INVOKER = 1n;
const DIALOG = 10n;

type Variant =
  | "open prop"
  | "conditional mount"
  | "dialog controller"
  | "open prop with onCommitted"
  | "input added after open";

function Application({
  query,
  variant,
  controller,
}: {
  readonly query: TextInputController;
  readonly variant: Variant;
  readonly controller: DialogController;
}): ReactElement {
  const [open, setOpen] = useState(false);
  // React owns the re-render when the headless controller changes.
  useSyncExternalStore(
    (listener) => controller.subscribe(listener),
    () => controller.snapshot,
  );
  // The input appears in a second commit, after the dialog is already open.
  const [ready, setReady] = useState(variant !== "input added after open");
  useEffect(() => {
    if (open) setReady(true);
  }, [open]);
  const content = [
    // No id: the host attaches this input after React commits it.
    ready ? <Input key="query" controller={query} /> : <Button key="wait" label="Loading" />,
    <Button key="apply" label="Apply" commandId="dialog.apply" />,
  ];
  const close = (): void => {
    if (variant === "dialog controller") controller.close();
    else setOpen(false);
  };
  return (
    <view>
      <Button
        id={INVOKER}
        label="Open"
        commandId="dialog.open"
        onAction={() => {
          if (variant === "dialog controller") controller.open(String(INVOKER));
          else setOpen(true);
        }}
      />
      {variant === "conditional mount" ? (
        open ? (
          <Dialog
            id={DIALOG}
            invokerId={INVOKER}
            dismissible
            closeCommandId="dialog.close"
            onAction={close}
          >
            {content}
          </Dialog>
        ) : null
      ) : variant !== "dialog controller" ? (
        <Dialog
          id={DIALOG}
          open={open}
          invokerId={INVOKER}
          dismissible
          closeCommandId="dialog.close"
          onAction={close}
        >
          {content}
        </Dialog>
      ) : (
        <Dialog
          id={DIALOG}
          controller={controller}
          dismissible
          closeCommandId="dialog.close"
          onAction={close}
        >
          {content}
        </Dialog>
      )}
    </view>
  );
}

it.each([
  "open prop",
  "conditional mount",
  "dialog controller",
  "open prop with onCommitted",
  "input added after open",
] as const)(
  "moves focus into a React Dialog (%s) with an auto-attached Input, keeps it, and restores the invoker",
  async (variant) => {
    vi.stubEnv("TERM", "xterm-256color");
    vi.stubEnv("NO_COLOR", "");
    const input = Object.assign(new EventEmitter(), {
      isTTY: false,
      pause: (): void => undefined,
      resume: (): void => undefined,
    });
    const output = Object.assign(new EventEmitter(), {
      isTTY: false,
      columns: 60,
      rows: 12,
      write: (_bytes: Uint8Array | string): boolean => true,
    });
    const query = new TextInputController();
    const root = createRoot(
      variant === "open prop with onCommitted" ? { onCommitted: () => undefined } : {},
    );
    const controller = new DialogController({ open: false });
    root.render(<Application query={query} variant={variant} controller={controller} />);
    const app = createSourceApp({
      source: reactRootFrameSource(root),
      actions: root.actionRegistry,
      advanced: { input, output, rawMode: false, interrupts: { enabled: false } },
    });
    try {
      await app.start();
      await app.whenIdle();
      expect(app.interaction.snapshot.focusedNodeId).toBe(INVOKER);
      await app.interaction.dispatchAsync(key("enter"));
      await app.whenIdle();
      expect(app.interaction.snapshot.focusedNodeId).toBe(DIALOG);
      const modal = app.interaction.artifacts?.focusScopes.find((scope) => scope.modal);
      expect(modal).toMatchObject({ invokerId: INVOKER, parentId: "root" });
      // The first Tab reaches the input the host attached after React committed it.
      await app.interaction.dispatchAsync(key("tab"));
      await app.whenIdle();
      const attached = app.interaction.snapshot.focusedNodeId;
      expect(attached).not.toBeNull();
      expect(modal?.nodeIds).toContain(attached);
      expect(attached).not.toBe(DIALOG);
      // Typing re-renders the dialog; the focus stays on the attached input.
      await app.interaction.dispatchAsync({ type: "text", text: "a", routeGeneration: "1" });
      await app.whenIdle();
      expect(query.snapshot.value).toBe("a");
      expect(app.interaction.snapshot.focusedNodeId).toBe(attached);
      await app.interaction.dispatchAsync(key("escape"));
      await app.whenIdle();
      expect(app.interaction.snapshot.focusedNodeId).toBe(INVOKER);
    } finally {
      await app.close();
      root.unmount();
    }
  },
);
