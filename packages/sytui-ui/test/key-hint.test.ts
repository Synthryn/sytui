import { describe, expect, it } from "vitest";

import type { UIElement } from "@sytui/jsx";
import { formatKeyHintForPlatform, KeyHint, type KeyHintRoute } from "../src/key-hint.ts";
import { projectUi } from "./helpers.ts";

const route: KeyHintRoute = {
  display: "Ctrl+K P",
  sequence: [
    { key: "k", modifiers: ["control"] },
    { key: "p", modifiers: [] },
  ],
  multiStroke: true,
};

function textContent(element: UIElement): string {
  const ownText = typeof element.props.text === "string" ? element.props.text : "";
  return `${ownText}${element.children.map(textContent).join("")}`;
}

describe("@sytui/ui KeyHint", () => {
  it("renders canonical single, modified, chord, and alternative routes passively", () => {
    const hint = KeyHint({
      id: "save-hint",
      columns: 80,
      label: "save shortcut",
      routes: [
        {
          display: "Ctrl+S",
          sequence: [{ key: "s", modifiers: ["control"] }],
          multiStroke: false,
        },
        route,
      ],
    });

    expect(textContent(hint)).toBe("Ctrl+S / Ctrl+K P");
    expect(hint.props).toMatchObject({
      id: "save-hint",
      semantics: {
        role: "status",
        name: "save shortcut",
        value: "Ctrl+S / Ctrl+K P",
        state: { disabled: false },
      },
      style: {
        layout: { direction: "row", height: { kind: "cells", value: 1 }, overflow: "clip" },
        interaction: { disabled: false, focusable: false },
      },
    });
    expect(hint.props).not.toHaveProperty("commandId");
    expect(hint.props).not.toHaveProperty("bindings");
  });

  it("formats platform labels without changing the canonical route", () => {
    expect(formatKeyHintForPlatform(route, "enhanced", "mac")).toBe("Ctrl+K P");
    expect(
      formatKeyHintForPlatform(
        {
          display: "Meta+K",
          sequence: [{ key: "k", modifiers: ["meta"] }],
          multiStroke: false,
        },
        "enhanced",
        "mac",
      ),
    ).toBe("Cmd+K");
    expect(formatKeyHintForPlatform(route, "classic", "windows")).toBe("^K P");
  });

  it("shows unavailable hints with semantic disabled state and no command execution", () => {
    const hint = KeyHint({
      commandId: "document.save",
      columns: 20,
      available: false,
      route,
    });
    expect(textContent(hint)).toBe("unavailable");
    expect(hint.props).toMatchObject({
      semantics: {
        value: "unavailable",
        description: "shortcut unavailable",
        state: { disabled: true },
      },
      style: { interaction: { disabled: true, focusable: false } },
    });
    expect(hint.props).not.toHaveProperty("commandId");
    expect(hint.props).not.toHaveProperty("bindings");
  });

  it("does not treat an explicit available flag as proof of a usable route", () => {
    const missing = KeyHint({ columns: 20, available: true });
    const empty = KeyHint({
      columns: 20,
      available: true,
      route: { display: "", sequence: [], multiStroke: false },
    });

    for (const hint of [missing, empty]) {
      expect(textContent(hint)).toBe("unavailable");
      expect(hint.props).toMatchObject({
        style: { interaction: { disabled: true, focusable: false } },
        semantics: { state: { disabled: true } },
      });
    }
  });

  it("bounds alternatives, preserves part styling, and remains cell-safe", () => {
    const hint = KeyHint({
      columns: 1,
      maxRoutes: 1,
      noColor: true,
      routes: [route, route],
      partStyles: {
        root: { className: "hint-root", style: { paint: { background: "canvas" } } },
        key: { className: "hint-key" },
        separator: { className: "hint-separator" },
      },
    });
    expect(hint.props.className).toBe("hint-root");
    expect(hint.props.style).toMatchObject({
      layout: { width: { kind: "cells", value: 1 }, height: { kind: "cells", value: 1 } },
      paint: { background: "canvas" },
    });
    expect(textContent(hint)).toBe("Ctrl+K P …");
    expect(hint.props.semantics).toMatchObject({ value: "Ctrl+K P …" });
    expect(hint.children[0]?.props.className).toBe("hint-key");
    expect(hint.children.every((child) => child.props.style === undefined)).toBe(true);

    expect(KeyHint({ columns: 1, route }).props.style).toMatchObject({
      layout: { width: { kind: "cells", value: 1 }, overflow: "clip" },
    });
  });

  it("supports wrapped composition while retaining the caller's child", () => {
    const hint = KeyHint({ columns: 20, route, wrap: true, children: "save" });
    expect(hint.props.style).toMatchObject({ layout: { direction: "column", overflow: "clip" } });
    expect(textContent(hint)).toContain("save");
    expect(projectUi(hint).nodes.some((node) => node.semantics?.name === "keyboard shortcut")).toBe(
      true,
    );
  });
});
