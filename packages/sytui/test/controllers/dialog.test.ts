import { describe, expect, it } from "vitest";

import {
  DialogController,
  type ControllerResult,
  type DialogSnapshot,
} from "../../src/controllers/index.ts";

function requireSnapshot(result: ControllerResult<DialogSnapshot>): DialogSnapshot {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("DialogController", () => {
  it("wraps keyboard focus and keeps the invoker for deterministic restoration", () => {
    const controller = new DialogController({ focusableIds: ["confirm", "cancel"] });

    expect(controller.snapshot).toMatchObject({
      open: false,
      invokerId: null,
      focusedIndex: 0,
    });
    expect(controller.open("open-button")).toMatchObject({
      ok: true,
      value: { open: true, invokerId: "open-button", focusedIndex: 0, revision: 1n },
    });
    expect(controller.open("open-button")).toMatchObject({
      ok: true,
      value: { revision: 1n, focusedIndex: 0 },
    });

    expect(controller.dispatch({ kind: "keyboard", key: "Tab" })).toMatchObject({
      ok: true,
      value: { commandId: "dialog.focus", changed: true, snapshot: { focusedIndex: 1 } },
    });
    expect(controller.dispatch({ kind: "keyboard", key: "Tab" })).toMatchObject({
      ok: true,
      value: { commandId: "dialog.focus", changed: true, snapshot: { focusedIndex: 0 } },
    });
    expect(
      controller.dispatch({ kind: "keyboard", key: "Tab", modifiers: ["shift"] }),
    ).toMatchObject({
      ok: true,
      value: { commandId: "dialog.focus", changed: true, snapshot: { focusedIndex: 1 } },
    });

    expect(controller.close()).toMatchObject({
      ok: true,
      value: { open: false, invokerId: "open-button", focusedIndex: 1, revision: 5n },
    });
    expect(controller.close()).toMatchObject({
      ok: true,
      value: { open: false, revision: 5n },
    });
  });

  it("keeps Escape and outside-click dismissal independently configurable", () => {
    const controller = new DialogController({
      closeOnEscape: false,
      closeOnOutsideClick: true,
    });
    requireSnapshot(controller.open("open-button"));

    expect(controller.dispatch({ kind: "keyboard", key: "Escape" })).toMatchObject({
      ok: true,
      value: { commandId: "dialog.close", changed: false, snapshot: { open: true } },
    });
    expect(controller.dispatch({ kind: "pointer", gesture: "context" })).toMatchObject({
      ok: true,
      value: { commandId: "dialog.close", changed: true, snapshot: { open: false } },
    });

    const protectedDialog = new DialogController({ dismissible: false });
    requireSnapshot(protectedDialog.open("open-button"));
    expect(protectedDialog.dispatch({ kind: "keyboard", key: "Escape" })).toMatchObject({
      ok: true,
      value: { changed: false, snapshot: { open: true } },
    });
    expect(protectedDialog.dispatch({ kind: "pointer", gesture: "context" })).toMatchObject({
      ok: true,
      value: { changed: false, snapshot: { open: true } },
    });
    expect(protectedDialog.dispatch({ kind: "command", commandId: "dialog.close" })).toMatchObject({
      ok: true,
      value: { changed: true, snapshot: { open: false } },
    });
  });

  it("supports stable focus targets and bounded empty dialogs", () => {
    const controller = new DialogController();
    requireSnapshot(controller.open());
    expect(controller.focus("missing")).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input" },
    });
    expect(controller.move()).toMatchObject({
      ok: true,
      value: { revision: 1n, focusedIndex: -1 },
    });
    expect(controller.dispatch({ kind: "pointer", gesture: "activate" })).toMatchObject({
      ok: true,
      value: { commandId: "dialog.focus", changed: false, snapshot: { focusedIndex: -1 } },
    });
  });
});
