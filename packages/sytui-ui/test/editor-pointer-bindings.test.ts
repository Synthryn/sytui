import { describe, expect, it } from "vitest";

import { Editor } from "../src/index.ts";

function bindingFor(editor: ReturnType<typeof Editor>, commandId: string): unknown {
  const bindings: unknown = editor.props.bindings;
  if (!Array.isArray(bindings)) throw new Error("Editor bindings are missing");
  const authored: readonly unknown[] = bindings;
  return authored.find(
    (binding) =>
      typeof binding === "object" &&
      binding !== null &&
      Reflect.get(binding, "commandId") === commandId,
  );
}

describe("default Editor bindings", () => {
  it("keeps save and cancel off the primary pointer route", () => {
    const editor = Editor({ value: "draft" });

    expect(bindingFor(editor, "editor.save")).toMatchObject({
      keyboardRoutes: [{ keys: ["Control+S"] }],
      pointerRoutes: [],
    });
    expect(bindingFor(editor, "editor.cancel")).toMatchObject({
      keyboardRoutes: [{ keys: ["Escape"] }],
      pointerRoutes: [],
    });
  });

  it("still focuses the editor from a primary click or drag", () => {
    const editor = Editor({ value: "draft" });

    expect(bindingFor(editor, "editor.focus")).toMatchObject({
      pointerRoutes: [
        { gesture: "activate", button: "primary" },
        { gesture: "drag", button: "primary" },
      ],
    });
  });

  it("disables the keyboard save and cancel commands with the editor", () => {
    const editor = Editor({ value: "draft", loading: true });

    expect(bindingFor(editor, "editor.save")).toMatchObject({ disabled: true });
    expect(bindingFor(editor, "editor.cancel")).toMatchObject({ disabled: true });
  });
});
