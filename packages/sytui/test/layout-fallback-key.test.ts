import { createElement } from "react";
import { describe, expect, it } from "vitest";

import { isCtrlCInterruptKey } from "../src/host/interrupt-key.ts";
import { keyboardControllerInput } from "../src/input-binding.ts";
import type { DirectKeyEvent } from "../src/direct-event-types.ts";
import { render } from "../src/testing.ts";
import { layoutFallbackKey, shortcutKey } from "../src/runtime/layout-fallback-key.ts";

const press = (key: string, baseLayoutKey: string) =>
  keyboardControllerInput(
    { type: "key", key, baseLayoutKey, modifiers: ["ctrl"], routeGeneration: "test" },
    false,
  );

const chordName = (key: string, baseLayoutKey: string, ...modifiers: string[]) =>
  shortcutKey({ key, baseLayoutKey, modifiers });

describe("layoutFallbackKey", () => {
  it.each([
    ["Russian physical C", "с", "c", "c"],
    ["Greek physical K", "κ", "k", "k"],
    ["French digit row", "&", "1", "1"],
    ["Dvorak physical C gives j", "j", "c", undefined],
    ["French physical Q gives a", "a", "q", undefined],
    ["German physical Y gives z", "z", "y", undefined],
    ["a named key", "Enter", "Enter", undefined],
  ])("%s", (_name, key, baseLayoutKey, expected) => {
    expect(layoutFallbackKey({ key, baseLayoutKey })).toBe(expected);
  });

  it("has nothing to offer without a base key", () => {
    expect(layoutFallbackKey({ key: "a" })).toBeUndefined();
  });

  it("interrupts on Russian Ctrl+C but not on Dvorak Ctrl+J", () => {
    expect(isCtrlCInterruptKey({ key: "с", baseLayoutKey: "c", modifiers: ["ctrl"] })).toBe(true);
    expect(isCtrlCInterruptKey({ key: "j", baseLayoutKey: "c", modifiers: ["ctrl"] })).toBe(false);
  });

  it("edits by the letter on Dvorak and by the position on Russian", () => {
    expect(press("a", "a")).toMatchObject({ key: "a" });
    expect(press("ф", "a")).toMatchObject({ key: "a" });
    expect(press("e", "d")).toMatchObject({ key: "e" });
  });
});

describe("shortcutKey", () => {
  it("names the US key for a letter and a chord on a non-Latin layout, and the typed key elsewhere", () => {
    expect(chordName("л", "k", "ctrl")).toBe("k");
    expect(chordName("κ", "k", "alt", "shift")).toBe("k");
    expect(chordName("т", "n")).toBe("n");
    expect(chordName("Т", "n", "shift")).toBe("n");
    // A typed symbol and an accented Latin letter are not shortcuts without a chord.
    expect(chordName("&", "1")).toBe("&");
    expect(chordName("é", "2")).toBe("é");
    // Dvorak keeps the printed letter.
    expect(chordName("t", "k", "ctrl")).toBe("t");
  });
});

describe("a component's key event", () => {
  it("carries the typed character in key and the US key in shortcutKey, and types it", async () => {
    const seen: Pick<DirectKeyEvent, "key" | "shortcutKey">[] = [];
    const onKeyDown = ({ key, shortcutKey: named }: DirectKeyEvent): void => {
      seen.push({ key, shortcutKey: named });
    };
    const typed: string[] = [];
    const view = await render(
      createElement("input", { onKeyDown, onChange: (value: string) => typed.push(value) }),
    );
    await view.user.keyboard("{Tab}");
    seen.length = 0;
    // Kitty's protocol: the Russian letter on the US "k" position, with Ctrl.
    await view.user.feed("\u001b[1083::107;5u");
    // And a plain "т" on the US "n" position.
    await view.user.feed("\u001b[1090::110u");
    await view.unmount();
    expect(seen).toEqual([
      { key: "л", shortcutKey: "k" },
      { key: "т", shortcutKey: "n" },
    ]);
    expect(typed).toEqual(["т"]);
  });
});
