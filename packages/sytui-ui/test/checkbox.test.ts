import {
  descendants,
  dispatchPair,
  getElementByText,
  nodeForCommand,
  projectUi,
  renderNative,
  requireRender,
  type NativeRendered,
} from "./helpers.ts";
import { describe, expect, it } from "vitest";

import { createStyleStateSnapshot } from "@sytui/core";
import { graphemeSegments } from "@sytui/controllers";
import { createActionRegistry } from "@sytui/jsx";
import { Checkbox } from "../src/checkbox.ts";

function requireText(value: unknown): string {
  expect(typeof value).toBe("string");
  return String(value);
}

function requireCheckboxTarget(
  rendered: NativeRendered,
): (typeof rendered.interaction.targets)[number] {
  return (
    rendered.interaction.targets.find((candidate) => {
      const node = rendered.scene.nodes.find(
        (sceneNode) => sceneNode.id === String(candidate.nodeId),
      );
      return node?.semantics?.name === "save";
    }) ?? fail("missing checkbox target")
  );
}

function iconOf(element: ReturnType<typeof Checkbox>) {
  return descendants(element).find((node) => node.props["icon.name"] !== undefined);
}

function fail(message: string): never {
  throw new Error(message);
}

describe("@sytui/ui checkbox", () => {
  it("renders checked state and pairs keyboard and pointer activation", async () => {
    const checkbox = Checkbox({ label: "Use cache", checked: true, noColor: true });

    expect(checkbox).toMatchObject({
      props: {
        semantics: {
          role: "checkbox",
          name: "Use cache",
          state: { checked: true, disabled: false },
        },
        style: { layout: { direction: "row" }, interaction: { disabled: false, focusable: true } },
        bindings: [
          {
            commandId: "checkbox.toggle",
            keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
            pointerRoutes: [{ gesture: "activate", button: "primary" }],
          },
        ],
      },
    });
    expect(checkbox.children[0]?.props).toMatchObject({ text: "[x] Use cache" });

    const registry = createActionRegistry();
    expect(registry.register("checkbox.toggle", () => undefined)).toMatchObject({ ok: true });
    const scene = projectUi(checkbox);
    expect(scene.nodes.find((node) => node.semantics?.name === "Use cache")).toMatchObject({
      semantics: { role: "checkbox", state: { checked: true, disabled: false } },
    });
    await dispatchPair(registry, scene, "checkbox.toggle", "Enter", "activate", "primary");
  });

  it("makes disabled and loading states inert while retaining error semantics", async () => {
    const bindings = [
      {
        commandId: "settings.toggle",
        keyboardRoutes: [{ keys: ["Control+T"] }],
        pointerRoutes: [{ gesture: "activate" as const, button: "primary" as const }],
      },
    ];
    const checkbox = Checkbox({
      id: "settings",
      label: "Settings",
      loading: true,
      error: "unable to load",
      noColor: true,
      bindings,
    });

    expect(checkbox).toMatchObject({
      props: {
        semantics: {
          state: { checked: false, disabled: true },
          description: "loading; error: unable to load",
        },
        style: { interaction: { disabled: true, focusable: true } },
        bindings: [{ commandId: "settings.toggle", disabled: true }],
      },
    });
    expect(getElementByText(checkbox, "[~] Settings loading").props).toMatchObject({
      text: "[~] Settings loading",
    });
    expect(JSON.stringify(checkbox)).not.toContain("\u001b[");

    const registry = createActionRegistry();
    expect(registry.register("settings.toggle", () => undefined)).toMatchObject({ ok: true });
    const scene = projectUi(checkbox);
    expect(scene.nodes.find((node) => node.semantics?.name === "Settings")).toMatchObject({
      semantics: { role: "checkbox", state: { checked: false, disabled: true } },
    });
    const result = await registry.dispatch(scene, nodeForCommand(scene, "settings.toggle").id, {
      kind: "keyboard",
      key: "Control+T",
    });
    expect(result).toMatchObject({ ok: false, error: { code: "action-disabled" } });
  });

  it("preserves a caller-owned disabled style as an accessible inert state", () => {
    const checkbox = Checkbox({
      id: "style-disabled",
      label: "style disabled",
      style: { interaction: { disabled: true } },
      bindings: [{ commandId: "settings.toggle" }],
    });

    expect(checkbox).toMatchObject({
      props: {
        semantics: { state: { checked: false, disabled: true } },
        style: { interaction: { disabled: true, focusable: true } },
        bindings: [{ commandId: "settings.toggle", disabled: true }],
      },
    });
  });

  it("projects controlled, default, and indeterminate checked states", () => {
    const unchecked = Checkbox({ label: "default", columns: 20 });
    const defaultChecked = Checkbox({ label: "initial", defaultChecked: true, columns: 20 });
    const checked = Checkbox({ label: "checked", checked: true, columns: 20, noColor: true });
    const indeterminate = Checkbox({
      label: "mixed",
      checked: true,
      indeterminate: true,
      columns: 20,
      noColor: true,
    });

    expect(unchecked.props).toMatchObject({
      semantics: { state: { checked: false, disabled: false } },
    });
    expect(defaultChecked.props).toMatchObject({ semantics: { state: { checked: true } } });
    expect(getElementByText(checked, "[x] checked").props).toMatchObject({ text: "[x] checked" });
    expect(indeterminate.props).toMatchObject({
      semantics: { state: { checked: null, disabled: false }, description: "indeterminate" },
    });
    expect(getElementByText(indeterminate, "[-] mixed").props).toMatchObject({
      text: "[-] mixed",
    });
  });

  it("draws a rounded box with a check icon when colour is available", () => {
    const checked = Checkbox({ label: "Use cache", checked: true });
    const mixed = Checkbox({ label: "mixed", indeterminate: true });
    const empty = Checkbox({ label: "empty" });

    expect(requireText(checked.children[1]?.props.text)).toBe("Use cache");
    expect(checked.children[0]?.props.className).toContain("rounded-md bg-accent");
    expect(iconOf(checked)?.props["icon.name"]).toBe("check");
    expect(iconOf(mixed)?.props["icon.name"]).toBe("minus");
    expect(empty.children[0]?.props.className).toContain("bg-border");
    expect(iconOf(empty)).toBeUndefined();
  });

  it("keeps a non-colour marker and applies root/content part styles", () => {
    const checkbox = Checkbox({
      label: "save",
      noColor: true,
      columns: 20,
      partStyles: {
        root: { className: "bg-surface", style: { layout: { gap: 2 } } },
        content: { className: "bold" },
      },
    });

    expect(checkbox.props.className).toContain("bg-surface");
    expect(checkbox.props.className).not.toContain("fg-text");
    expect(checkbox.props.style).toMatchObject({ layout: { direction: "row", gap: 2 } });
    expect(getElementByText(checkbox, "[ ] save").props).toMatchObject({
      text: "[ ] save",
      className: "bold",
    });
  });

  it("keeps hover emphasis distinguishable in an ASCII monochrome terminal", () => {
    const checkbox = Checkbox({ id: "hovered", label: "save", columns: 20 });
    const options = {
      sessionGeneration: 1n,
      revision: 1n,
      baseRevision: null,
      viewport: { columns: 20, rows: 2 },
    } as const;
    const baseline = requireRender(renderNative(checkbox, options));
    const target = requireCheckboxTarget(baseline);
    const styleState = createStyleStateSnapshot({
      interaction: baseline.interaction,
      hoveredNodeId: target.nodeId,
    });
    const rendered = requireRender(
      renderNative(checkbox, {
        ...options,
        revision: 2n,
        styleEnvironment: { ascii: true, noColor: true },
        styleState,
      }),
    );

    expect(rendered.cellFrame.columns).toBe(20);
    expect(rendered.cellFrame.cells).toHaveLength(40);
    expect(
      rendered.scene.nodes.find((node) => node.semantics?.name === "save")?.style.paint,
    ).toEqual(
      expect.objectContaining({
        foreground: "default",
        background: "default",
        emphasis: ["inverse"],
      }),
    );
  });

  it.each([1, 8, 20, 80])("stays bounded at %i columns", (columns) => {
    const rendered = requireRender(
      renderNative(
        Checkbox({
          label: "A very long checkbox label that must remain safe",
          error: "a long error message",
          columns,
        }),
        {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns, rows: 2 },
        },
      ),
    );

    expect(rendered.cellFrame.columns).toBe(columns);
    expect(rendered.cellFrame.cells).toHaveLength(columns * 2);
    expect(JSON.stringify(rendered.cellFrame)).not.toContain("\u001b[");
  });

  it.each(["界", "a\u0301", "👩‍💻", "क्ष", "กำ"])("keeps %s atomic in the text fallback", (sample) => {
    for (let columns = 1; columns <= 20; columns += 1) {
      const checkbox = Checkbox({ label: `${sample} long label`, columns, noColor: true });
      const text = requireText(checkbox.children[0]?.props.text);
      expect(
        graphemeSegments(text)
          .map((segment) => segment.text)
          .join(""),
      ).toBe(text);
      expect(graphemeSegments(text).some((segment) => segment.text === sample)).toBe(true);
    }
  });
});
