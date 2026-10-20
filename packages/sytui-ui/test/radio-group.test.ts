import { dispatchPair, projectUi, propArrayItem, renderNative, requireRender } from "./helpers.ts";
import { createActionRegistry, type UIActionContext, type UIElement } from "@sytui/jsx";
import { describe, expect, it } from "vitest";

import { RadioGroup, SelectionController, selectionIndexForAction } from "../src/index.ts";

const VIEWPORTS = [20, 40, 80, 120] as const;

describe("@sytui/ui radio group", () => {
  it("keeps selection exclusive and gives only the active item focus", () => {
    const group = RadioGroup({
      id: "theme",
      label: "theme",
      columns: 80,
      orientation: "horizontal",
      selectedId: "dark",
      items: [
        { id: "light", label: "light", selected: true },
        { id: "dark", label: "dark", selected: true },
        { id: "system", label: "system", disabled: true },
        { id: "custom", label: "custom" },
      ],
    });

    expect(group.children.map((child) => child.props.semantics)).toEqual([
      expect.objectContaining({ state: { checked: false, selected: false, disabled: false } }),
      expect.objectContaining({ state: { checked: true, selected: true, disabled: false } }),
      expect.objectContaining({ state: { checked: false, selected: false, disabled: true } }),
      expect.objectContaining({ state: { checked: false, selected: false, disabled: false } }),
    ]);
    expect(group.children.map((child) => child.props.style)).toEqual([
      expect.objectContaining({ interaction: { disabled: false, focusable: false } }),
      expect.objectContaining({ interaction: { disabled: false, focusable: true } }),
      expect.objectContaining({ interaction: { disabled: true, focusable: false } }),
      expect.objectContaining({ interaction: { disabled: false, focusable: false } }),
    ]);
    expect(group.children[0]?.props.bindings).toHaveLength(1);
    expect(group.children[1]?.props.bindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ commandId: "selection.previous" }),
        expect.objectContaining({ commandId: "selection.next" }),
      ]),
    );
    expect(group.children[1]?.children[0]?.props).toMatchObject({ text: "(*)" });
    expect(group.children[0]?.children[0]?.props).toMatchObject({ text: "( )" });
  });

  it("styles the group, item, indicator, and label parts independently", () => {
    const group = RadioGroup({
      id: "parts",
      columns: 80,
      partStyles: {
        group: { className: "bg-surface", style: { layout: { gap: 2 } } },
        item: { className: "p-1", style: { layout: { padding: 1 } } },
        indicator: { className: "fg-accent" },
        label: { className: "underline" },
      },
      items: [{ id: "one", label: "one" }],
    });
    const item = requiredChild(group.children, 0);

    expect(group.props).toMatchObject({
      className: "bg-surface",
      style: { layout: { direction: "column", gap: 2 } },
    });
    expect(item.props).toMatchObject({
      className: "p-1",
      style: { layout: { direction: "row", padding: 1 } },
    });
    expect(item.children[0]?.props).toMatchObject({ className: "fg-accent", text: "(*)" });
    expect(item.children[1]?.props).toMatchObject({ className: "underline", text: "one" });
  });

  it("keeps one selected value and pairs activation with navigation routes", async () => {
    const group = RadioGroup({
      id: "transport",
      label: "transport",
      orientation: "horizontal",
      columns: 80,
      selectedId: "ssh",
      items: [
        { id: "local", label: "local", value: "local" },
        { id: "ssh", label: "ssh", value: "ssh" },
        { id: "proxy", label: "proxy", value: "proxy", disabled: true },
      ],
    });

    expect(group).toMatchObject({
      props: {
        semantics: {
          role: "region",
          name: "transport",
          value: "ssh",
          relationships: [
            "transport:radio:key-local",
            "transport:radio:key-ssh",
            "transport:radio:key-proxy",
          ],
          state: { disabled: false },
        },
        style: { layout: { direction: "row" }, interaction: { disabled: false } },
      },
    });
    expect(group.children).toHaveLength(3);
    expect(group.children[1]).toMatchObject({
      props: {
        semantics: {
          role: "radio",
          name: "ssh",
          value: "ssh",
          state: { checked: true, selected: true, disabled: false },
        },
        bindings: [
          {
            commandId: "radio-group.select",
            keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
            pointerRoutes: [{ gesture: "activate", button: "primary" }],
          },
          { commandId: "selection.previous", keyboardRoutes: [{ keys: ["ArrowLeft"] }] },
          { commandId: "selection.next", keyboardRoutes: [{ keys: ["ArrowRight"] }] },
          { commandId: "selection.first", keyboardRoutes: [{ keys: ["Home"] }] },
          { commandId: "selection.last", keyboardRoutes: [{ keys: ["End"] }] },
        ],
      },
    });
    const disabledOption = requiredChild(group.children, 2);
    expect(disabledOption).toMatchObject({
      props: { semantics: { state: { checked: false, disabled: true } } },
    });
    expect(propArrayItem(disabledOption, "bindings", 0)).toMatchObject({
      commandId: "radio-group.select",
      disabled: true,
    });

    const registry = createActionRegistry();
    expect(registry.register("radio-group.select", () => undefined)).toMatchObject({ ok: true });
    await dispatchPair(
      registry,
      projectUi(group),
      "radio-group.select",
      "Enter",
      "activate",
      "primary",
    );
  });

  it("keeps projected keyboard and pointer activation IDs controller-addressable", async () => {
    const group = RadioGroup({
      id: "transport-actions",
      selectedId: "ssh",
      items: [
        { id: "local", label: "local" },
        { id: "ssh", label: "ssh" },
        { id: "proxy", label: "proxy" },
      ],
    });
    const scene = projectUi(group);
    const radios = scene.nodes.filter((node) => node.semantics?.role === "radio");
    const target = requiredSceneNode(radios, 1);
    const binding = requiredRadioBinding(target);
    const controller = new SelectionController({
      items: [
        { id: "local", label: "local" },
        { id: "ssh", label: "ssh" },
        { id: "proxy", label: "proxy" },
      ],
    });
    const contexts: UIActionContext[] = [];
    const registry = createActionRegistry();
    expect(
      registry.register("radio-group.select", (context) => {
        contexts.push(context);
      }),
    ).toMatchObject({ ok: true });

    await expect(
      registry.dispatch(scene, target.id, { kind: "keyboard", key: "Enter" }),
    ).resolves.toMatchObject({ ok: true, value: { inputRoute: "keyboard" } });
    await expect(
      registry.dispatch(scene, target.id, {
        kind: "pointer",
        gesture: "activate",
        button: "primary",
      }),
    ).resolves.toMatchObject({ ok: true, value: { inputRoute: "pointer" } });

    expect(binding.actionId).toBeDefined();
    expect(contexts).toHaveLength(2);
    expect(
      contexts.map((context) =>
        selectionIndexForAction(controller.snapshot, context.actionId, context.nodeId),
      ),
    ).toEqual([1, 1]);
  });

  it("makes loading and invalid groups inert without hiding their semantic state", () => {
    const group = RadioGroup({
      id: "profile",
      label: "profile",
      selectedId: "safe",
      loading: true,
      error: "unable to load profiles",
      columns: 20,
      items: [
        { id: "safe", label: "safe mode", value: "safe" },
        { id: "fast", label: "fast mode", value: "fast" },
      ],
    });

    expect(group).toMatchObject({
      props: {
        semantics: {
          role: "region",
          name: "profile",
          value: "safe",
          description: "loading; error: unable to load profiles",
          state: { disabled: true },
        },
        style: {
          layout: { direction: "column" },
          interaction: { disabled: true, focusable: false },
        },
      },
    });
    for (const child of group.children.slice(0, 2)) {
      expect(child).toMatchObject({
        props: {
          semantics: { role: "radio", state: { disabled: true } },
        },
      });
      expect(propArrayItem(child, "bindings", 0)).toMatchObject({
        commandId: "radio-group.select",
        disabled: true,
      });
      expect(propArrayItem(child, "bindings", 1)).toMatchObject({
        commandId: "selection.previous",
        disabled: true,
      });
    }
    expect(group.children[0]).toMatchObject({
      props: { semantics: { state: { checked: true, selected: true } } },
    });
    expect(group.children.at(-1)).toMatchObject({
      props: { text: "unable to load profiles" },
    });
  });

  it.each(VIEWPORTS)("keeps the group bounded at %i columns", (columns) => {
    const group = RadioGroup({
      id: `modes-${String(columns)}`,
      label: "deployment mode",
      columns,
      orientation: "horizontal",
      selectedId: "safe",
      items: [
        { id: "safe", label: "safe mode", value: "safe" },
        { id: "fast", label: "fast mode", value: "fast" },
        { id: "remote", label: "remote mode", value: "remote" },
      ],
    });
    const rendered = requireRender(
      renderNative(group, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns, rows: 8 },
      }),
    );

    expect(rendered.cellFrame.columns).toBe(columns);
    expect(rendered.cellFrame.cells).toHaveLength(columns * 8);
    expect(rendered.result.layout.placements.length).toBeGreaterThan(0);
    for (const placement of rendered.result.layout.placements) {
      const rect = clippedPlacementRect(placement);
      expect(rect.x).toBeGreaterThanOrEqual(0);
      expect(rect.y).toBeGreaterThanOrEqual(0);
      expect(rect.x + rect.width).toBeLessThanOrEqual(columns);
      expect(rect.y + rect.height).toBeLessThanOrEqual(8);
    }
    expect(group.props.style).toMatchObject({
      layout: { direction: expectedDirection(columns) },
    });
  });

  it("renders an explicit empty state when no options are available", () => {
    const group = RadioGroup({
      label: "profile",
      emptyLabel: "no profiles found",
      items: [],
    });

    expect(group).toMatchObject({
      children: [{ props: { text: "no profiles found" } }],
      props: {
        semantics: { value: "no profiles found", state: { disabled: true } },
      },
    });
    expect(group.props.bindings).toBeUndefined();
  });
});

function requiredChild(children: readonly UIElement[], index: number): UIElement {
  const child = children[index];
  if (child === undefined) throw new Error(`missing child ${String(index)}`);
  return child;
}

type SceneNode = ReturnType<typeof projectUi>["nodes"][number];

function requiredSceneNode(nodes: readonly SceneNode[], index: number): SceneNode {
  const node = nodes[index];
  if (node === undefined) throw new Error(`missing scene node ${String(index)}`);
  return node;
}

function requiredRadioBinding(node: SceneNode): SceneNode["bindings"][number] {
  const binding = node.bindings.find((candidate) => candidate.commandId === "radio-group.select");
  if (binding === undefined) throw new Error("missing radio activation binding");
  return binding;
}

function clippedPlacementRect(placement: {
  readonly clippedRect: Readonly<{
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  }> | null;
}): Readonly<{
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}> {
  return placement.clippedRect ?? { x: 0, y: 0, width: 0, height: 0 };
}

function expectedDirection(columns: number): "column" | "row" {
  return columns < 40 ? "column" : "row";
}
