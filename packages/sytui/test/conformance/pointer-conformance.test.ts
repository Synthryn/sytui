import { describe, expect, it } from "vitest";
import type { CommandDefinition } from "../../src/core/interaction-shared.ts";

import {
  checkKeyboardPointerParity,
  type KeyboardOnlyDecision,
} from "../support/conformance/index.ts";

function command(
  overrides: Partial<CommandDefinition> & Pick<CommandDefinition, "id" | "source">,
): CommandDefinition {
  return {
    title: overrides.id,
    keyboardRoutes: [{ sequence: [{ key: "Enter" }] }],
    ...overrides,
  };
}

describe("keyboard/pointer parity conformance", () => {
  it("fails an app keyboard command without a pointer decision", () => {
    const result = checkKeyboardPointerParity([command({ id: "app.open", source: "application" })]);

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "SYTUI_POINTER_PARITY_MISSING_DECISION",
        received: ["app.open"],
      },
    });
    const error = parityError(result);
    expect(error.remedy).toContain("app.open");
    expect(error.remedy).toContain("pointerRoutes");
  });

  it("passes explicit pointer routes and intentional keyboard-only decisions", () => {
    const keyboardOnly: KeyboardOnlyDecision = {
      commandId: "app.palette",
      semanticCase: "keyboard-chord",
    };
    const result = checkKeyboardPointerParity(
      [
        {
          id: "app.open",
          title: "open",
          source: "application",
          keys: "Enter",
          pointerRoutes: [{ gesture: "activate", button: "primary" }],
        },
        command({ id: keyboardOnly.commandId, source: "application", pointerRoutes: [] }),
      ],
      { keyboardOnly: [keyboardOnly] },
    );

    expect(result).toEqual({
      ok: true,
      value: {
        checked: 2,
        pointerRouted: ["app.open"],
        keyboardOnly: [keyboardOnly],
      },
    });
  });

  it("does not inspect library or pointer-only commands", () => {
    const result = checkKeyboardPointerParity([
      command({ id: "selection.next", source: "focused-component", pointerRoutes: [] }),
      command({
        id: "app.drag",
        source: "application",
        keyboardRoutes: [],
        pointerRoutes: [{ gesture: "drag", button: "primary" }],
      }),
    ]);

    expect(result).toEqual({
      ok: true,
      value: { checked: 0, pointerRouted: [], keyboardOnly: [] },
    });
  });

  it("accepts a pointer-only CommandDefinition without keymap keys", () => {
    const result = checkKeyboardPointerParity([
      {
        id: "app.pointer",
        title: "pointer",
        source: "application",
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      },
    ]);

    expect(result).toEqual({
      ok: true,
      value: { checked: 0, pointerRouted: [], keyboardOnly: [] },
    });
  });
});

function parityError(
  result: ReturnType<typeof checkKeyboardPointerParity>,
): Extract<typeof result, { readonly ok: false }>["error"] {
  if (result.ok) throw new Error("expected parity failure");
  return result.error;
}
