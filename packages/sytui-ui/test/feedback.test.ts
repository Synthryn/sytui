import {
  bindingCommandIds,
  classTokens,
  getElementById,
  getElementByRole,
  getElementByText,
  queryElements,
  renderNative,
  requireRender,
  semanticRole,
  textOf,
} from "./helpers.ts";
import { describe, expect, it } from "vitest";

import { DialogController } from "@sytui/controllers";
import { View } from "@sytui/jsx";
import { ConfirmDialog, Alert, Toast } from "../src/index.ts";

describe("@sytui/ui feedback catalogue", () => {
  it("preserves nonblank feedback whitespace and line breaks", () => {
    const alert = Alert({ label: " alert\n", message: " message\n", description: " detail\n" });

    expect(alert.props.semantics).toMatchObject({
      name: " alert\n",
      value: " message\n",
      description: " detail\n",
    });
  });

  it("renders an assertive alert with a paired dismiss action", () => {
    const alert = Alert({
      label: "sync error",
      title: "sync failed",
      message: "retry the request",
      tone: "danger",
      dismissible: true,
    });

    expect(alert).toMatchObject({
      kind: "view",
      props: {
        semantics: {
          role: "alert",
          name: "sync error",
          value: "retry the request",
          live: "assertive",
          state: { disabled: false },
        },
        style: { interaction: { disabled: false, focusable: true } },
        bindings: [
          {
            commandId: "alert.dismiss",
            keyboardRoutes: [{ keys: ["Escape"] }],
            pointerRoutes: [{ gesture: "context", button: "secondary" }],
          },
        ],
      },
    });
    expect(bindingCommandIds(getElementByRole(alert, "button", "dismiss sync error"))).toEqual([
      "alert.dismiss",
    ]);
  });

  it("keeps the alert role assertive even when a caller supplies a softer live setting", () => {
    const alert = Alert({
      message: "configuration changed",
      semantics: { role: "alert", live: "polite" },
    });

    expect(alert.props.semantics).toMatchObject({ role: "alert", live: "assertive" });
  });

  it("makes compact dismiss actions full width without changing their input parity", () => {
    const alert = Alert({
      id: "notice",
      columns: 20,
      message: "short message",
      dismissible: true,
    });
    const dismiss = getElementByRole(alert, "button", "dismiss alert");

    expect(alert.props.style).toMatchObject({
      layout: { width: { kind: "percent", basisPoints: 10_000 } },
    });
    expect(dismiss.props.style).toMatchObject({
      layout: { width: { kind: "percent", basisPoints: 10_000 }, overflow: "clip" },
    });
    expect(dismiss.props.bindings).toMatchObject([
      {
        keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      },
    ]);
  });

  it("keeps loading feedback visible while making dismissal inert", () => {
    const toast = Toast({
      open: true,
      message: "uploading",
      loading: true,
      dismissible: true,
    });

    expect(toast).toMatchObject({
      kind: "overlay",
      props: {
        layer: "system",
        semantics: { role: "status", state: { disabled: true }, live: "polite" },
        style: { interaction: { disabled: true, focusable: false } },
        bindings: [{ commandId: "toast.dismiss", disabled: true }],
      },
    });
    expect(getElementByRole(toast, "button", "dismiss toast").props).toMatchObject({
      semantics: { state: { disabled: true } },
      bindings: [{ commandId: "toast.dismiss", disabled: true }],
    });
    expect(textOf(toast)).toContain("loading...");
  });

  it("applies replaceable feedback parts without changing dismissal identity", () => {
    const toast = Toast({
      id: "saved",
      columns: 20,
      message: "saved",
      title: "done",
      description: "ready",
      partStyles: {
        root: { className: "border-danger", style: { layout: { padding: 2 } } },
        title: { className: "bold" },
        message: { className: "fg-accent" },
        description: { className: "fg-muted" },
        dismiss: { className: "underline" },
      },
    });

    expect(classTokens(toast)).toContain("border-danger");
    expect(toast.props.style).toMatchObject({ layout: { padding: 2 } });
    expect(classTokens(getElementByText(toast, "done"))).toContain("bold");
    expect(classTokens(getElementByText(toast, "saved"))).toContain("fg-accent");
    expect(classTokens(getElementByText(toast, "ready"))).toContain("fg-muted");
    const dismiss = getElementByRole(toast, "button", "dismiss toast");
    expect(dismiss.props).toMatchObject({
      id: "saved:dismiss",
      bindings: [{ commandId: "toast.dismiss" }],
    });
    expect(classTokens(dismiss)).toContain("underline");
  });

  it("keeps live announcements when reduced motion only changes presentation", () => {
    expect(Toast({ message: "saved", reducedMotion: true }).props.semantics).toMatchObject({
      role: "status",
      live: "polite",
    });
    expect(Alert({ message: "failed", reducedMotion: true }).props.semantics).toMatchObject({
      role: "alert",
      live: "assertive",
    });
  });

  it("renders closed toasts as inert zero-sized surfaces", () => {
    expect(Toast({ open: false, message: "hidden" })).toMatchObject({
      kind: "view",
      children: [],
      props: {
        style: {
          layout: {
            width: { kind: "cells", value: 0 },
            height: { kind: "cells", value: 0 },
          },
          interaction: { disabled: true, focusable: false, pointerEvents: "none" },
        },
      },
    });
  });

  it("exposes confirm actions and preserves the controller invoker relationship", () => {
    const controller = new DialogController({ focusableIds: ["confirm", "cancel"] });
    expect(controller.open("open-button")).toMatchObject({ ok: true });
    const dialog = ConfirmDialog({
      controller,
      label: "delete file",
      title: "delete file?",
      message: "this cannot be undone",
      severity: "destructive",
      confirmId: "confirm",
      cancelId: "cancel",
      defaultAction: "confirm",
    });

    expect(dialog).toMatchObject({
      kind: "overlay",
      props: {
        layer: "modal",
        semantics: {
          role: "dialog",
          name: "delete file",
          relationships: ["open-button"],
        },
        bindings: [
          {
            commandId: "confirm-dialog.cancel",
            keyboardRoutes: [{ keys: ["Escape"] }],
          },
        ],
      },
    });
    expect(getElementById(dialog, "confirm").props).toMatchObject({
      bindings: [{ commandId: "confirm-dialog.confirm", disabled: false }],
      semantics: { role: "button", name: "confirm", state: { selected: true, disabled: false } },
    });
    expect(getElementById(dialog, "cancel").props).toMatchObject({
      bindings: [{ commandId: "confirm-dialog.cancel", disabled: false }],
      semantics: { role: "button", name: "cancel", state: { selected: false, disabled: false } },
    });
    expect(queryElements(dialog, (element) => semanticRole(element) === "button")).toHaveLength(2);
  });

  it("deduplicates an invoker relationship across UI key representations", () => {
    const dialog = ConfirmDialog({
      invokerId: 42,
      label: "delete file",
      message: "this cannot be undone",
      open: true,
      semantics: { role: "dialog", relationships: ["42", "details"] },
    });

    expect(dialog.props.semantics).toMatchObject({
      relationships: ["42", "details"],
    });
  });

  it("keeps a confirm invoker semantic-only instead of visually anchoring the modal", () => {
    const root = View({
      children: [
        View({
          id: "invoker",
          semantics: { role: "button", name: "open confirmation" },
          style: {
            layout: { height: { kind: "cells", value: 1 }, width: { kind: "cells", value: 6 } },
          },
        }),
        ConfirmDialog({
          invokerId: "invoker",
          label: "delete file",
          message: "this cannot be undone",
          open: true,
        }),
      ],
    });
    const rendered = requireRender(
      renderNative(root, {
        baseRevision: null,
        revision: 1n,
        sessionGeneration: 1n,
        viewport: { columns: 20, rows: 8 },
      }),
    );
    const invoker = rendered.scene.nodes.find(
      (node) => node.semantics?.name === "open confirmation",
    );
    const dialog = rendered.scene.nodes.find((node) => node.semantics?.role === "dialog");
    expect(dialog?.anchorId).toBeUndefined();
    expect(dialog?.semantics?.relationships).toEqual([invoker?.id]);
    expect(
      rendered.result.layout.placements.find((placement) => placement.id === dialog?.id),
    ).toMatchObject({
      rect: { x: 0, y: 0 },
    });
  });

  it("uses a severity border utility while allowing a caller recipe to own the surface", () => {
    expect(
      ConfirmDialog({ open: true, severity: "destructive", message: "remove it" }).props.className,
    ).toContain("border-danger");

    const custom = ConfirmDialog({
      open: true,
      className: "underline",
      style: { recipe: "ui-dialog" },
    });
    expect(custom.props.className).toBe("underline");
  });

  it("allows confirmation transparency as an explicit opt-in", () => {
    const opaque = ConfirmDialog({ open: true, message: "continue?" });
    const transparent = ConfirmDialog({ open: true, transparent: true, message: "continue?" });

    expect(opaque.props.className).toContain("bg-raised");
    expect(transparent.props.className).not.toContain("bg-");
  });

  it("disables confirm, cancel, and Escape while a confirmation is loading", () => {
    const dialog = ConfirmDialog({
      open: true,
      loading: true,
      confirmDisabled: false,
      cancelDisabled: false,
    });

    expect(dialog).toMatchObject({
      kind: "overlay",
      props: {
        bindings: [{ commandId: "confirm-dialog.cancel", disabled: true }],
        semantics: { state: { disabled: true } },
      },
    });
    const buttons = queryElements(dialog, (element) => semanticRole(element) === "button");
    expect(buttons.map((button) => bindingCommandIds(button))).toEqual([
      ["confirm-dialog.confirm"],
      ["confirm-dialog.cancel"],
    ]);
    for (const button of buttons) {
      expect(button).toMatchObject({ props: { style: { interaction: { disabled: true } } } });
      expect(button.props.bindings).toMatchObject([{ disabled: true }]);
    }
  });
});
