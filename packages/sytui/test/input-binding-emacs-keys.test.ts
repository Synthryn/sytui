import { describe, expect, it } from "vitest";

import { keyboardControllerInput } from "../src/input-binding.ts";

type KeyEvent = Parameters<typeof keyboardControllerInput>[0];

const press = (key: string, modifiers: KeyEvent["modifiers"]): KeyEvent => ({
  type: "key",
  key,
  modifiers,
  routeGeneration: "test",
});

describe("keyboardControllerInput Emacs keys", () => {
  it("maps ctrl+j to a newline only in a multiline input", () => {
    expect(keyboardControllerInput(press("j", ["ctrl"]), true)).toEqual({
      kind: "command",
      commandId: "input.insert",
      text: "\n",
    });
    expect(keyboardControllerInput(press("j", ["ctrl"]), false)).toBeUndefined();
  });

  it("passes alt+b and alt+f to the editor but not ctrl+alt+b", () => {
    expect(keyboardControllerInput(press("b", ["alt"]), false)).toEqual({
      kind: "keyboard",
      key: "b",
      modifiers: ["alt"],
    });
    expect(keyboardControllerInput(press("f", ["alt"]), false)).toEqual({
      kind: "keyboard",
      key: "f",
      modifiers: ["alt"],
    });
    expect(keyboardControllerInput(press("b", ["ctrl", "alt"]), false)).toBeUndefined();
  });
});
