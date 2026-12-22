import { describe, expect, it } from "vitest";

import { TextInputController } from "../../src/controllers/index.ts";

function command(controller: TextInputController, commandId: string, text?: string): void {
  const result = controller.dispatch({
    kind: "command",
    commandId,
    ...(text === undefined ? {} : { text }),
  });
  if (!result.ok) throw new Error(result.error.code);
}

describe("committed Unicode text editing", () => {
  it("preserves grapheme selection, replacement, wide-cell movement, and deletion", () => {
    const combining = "e\u0301";
    const controller = new TextInputController({
      value: `A${combining}界ＡB`,
      multiline: true,
      wrap: true,
      viewport: { width: 8, height: 1 },
    });

    expect(controller.snapshot.caret.column).toBe(7);
    expect(controller.setSelection(1, 1 + combining.length)).toMatchObject({
      ok: true,
      value: { selectedText: combining },
    });
    expect(
      controller.dispatch({ kind: "command", commandId: "input.insert", text: "é" }),
    ).toMatchObject({
      ok: true,
      value: { snapshot: { value: "Aé界ＡB", cursor: 2 } },
    });

    command(controller, "input.document-home");
    command(controller, "input.right");
    expect(controller.snapshot.caret.column).toBe(1);
    command(controller, "input.right");
    command(controller, "input.delete-forward");
    expect(controller.snapshot).toMatchObject({ value: "AéＡB", cursor: 2 });

    const wide = new TextInputController({
      value: "界Ａ",
      multiline: true,
      wrap: true,
      viewport: { width: 4, height: 1 },
    });
    expect(wide.snapshot.caret).toMatchObject({ column: 4 });
    command(wide, "input.document-home");
    command(wide, "input.right");
    expect(wide.snapshot.caret).toMatchObject({ column: 2 });
    command(wide, "input.delete-forward");
    expect(wide.snapshot).toMatchObject({ value: "界", cursor: 1 });
  });

  it("cancels a combining preedit and commits a replacement as one undo unit", () => {
    const controller = new TextInputController({ value: "draft界" });
    command(controller, "input.document-home");

    expect(controller.startComposition()).toMatchObject({ ok: true });
    expect(controller.updateComposition("e\u0301")).toMatchObject({
      ok: true,
      value: { value: "e\u0301draft界", composition: { text: "e\u0301" } },
    });
    expect(controller.cancelComposition()).toMatchObject({
      ok: true,
      value: { value: "draft界", cursor: 0, composition: null },
    });

    expect(controller.startComposition()).toMatchObject({ ok: true });
    expect(controller.endComposition("界")).toMatchObject({
      ok: true,
      value: { value: "界draft界", cursor: "界".length, composition: null, canUndo: true },
    });
    expect(controller.undo()).toMatchObject({ ok: true, value: { value: "draft界", cursor: 0 } });
  });
});
