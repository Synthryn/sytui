import { ListController, TextInputController } from "@sytui/controllers";
import { CommandRegistry, type CommandKeymapBinding } from "@sytui/core";
import { inputControllerMetadataFor } from "@sytui/jsx";
import { describe, expect, it } from "vitest";

import {
  CommandPalette,
  commandPaletteItemsFromInspection,
  filterCommandPaletteItems,
  MAX_COMMAND_PALETTE_ITEMS,
  MAX_COMMAND_PALETTE_QUERY_LENGTH,
  MAX_COMMAND_PALETTE_QUERY_TOKENS,
  MAX_COMMAND_PALETTE_RESULTS,
} from "../src/catalogue/palette.ts";
import { createActionRegistry } from "../src/actions.ts";
import { childAt, nodeForCommand, projectUi, semanticRole } from "./helpers.ts";

const items = [
  { id: "build", label: "Build project", keywords: ["compile", "check"] },
  { id: "branch", label: "Switch branch", description: "checkout another branch" },
  { id: "logs", label: "Open logs", keywords: ["activity"] },
] as const;

describe("@sytui/ui command palette", () => {
  it("ranks exact, prefix, and keyword fuzzy matches without mutating the source", () => {
    const result = filterCommandPaletteItems(items, "bld");
    expect(result.map((item) => item.id)).toEqual(["build"]);

    const keywordResult = filterCommandPaletteItems(items, "comp");
    expect(keywordResult.map((item) => item.id)).toEqual(["build"]);
    expect(items).toHaveLength(3);
  });

  it("requires every query token and supports slash-separated terms", () => {
    expect(filterCommandPaletteItems(items, "switch/branch").map((item) => item.id)).toEqual([
      "branch",
    ]);
    expect(filterCommandPaletteItems(items, "switch missing")).toEqual([]);
    expect(filterCommandPaletteItems(items, "   ").map((item) => item.id)).toEqual([
      "build",
      "branch",
      "logs",
    ]);
  });

  it("bounds the candidate and result sets", () => {
    const many = Array.from({ length: MAX_COMMAND_PALETTE_ITEMS + 10 }, (_, index) => ({
      id: `item-${index}`,
      label: `Item ${index}`,
    }));
    expect(filterCommandPaletteItems(many, "")).toHaveLength(MAX_COMMAND_PALETTE_RESULTS);
    expect(filterCommandPaletteItems(many, "item", 2)).toHaveLength(2);
  });

  it("derives labels, layers, disabled state, and conflicts from one inspection", () => {
    const registry = new CommandRegistry();
    expect(
      registry.register({
        id: "build",
        title: "Build project",
        source: "library",
        layer: "project",
        keyboardRoutes: [{ keys: [{ key: "p", modifiers: ["control"] }] }],
      }),
    ).toMatchObject({ ok: true });
    expect(
      registry.register({
        id: "publish",
        title: "Publish project",
        source: "application",
        layer: "project",
        keyboardRoutes: [{ keys: [{ key: "p", modifiers: ["control"] }] }],
      }),
    ).toMatchObject({ ok: true });
    expect(
      registry.register({
        id: "disabled",
        title: "Disabled command",
        source: "application",
        layer: "admin",
        disabled: true,
        keyboardRoutes: [{ keys: [{ key: "d" }] }],
      }),
    ).toMatchObject({ ok: true });

    const inspection = registry.inspect();
    const derived = commandPaletteItemsFromInspection(inspection);
    const build = derived.find((item) => item.commandId === "build");
    const publish = derived.find((item) => item.commandId === "publish");
    const disabled = derived.find((item) => item.commandId === "disabled");

    expect(build).toMatchObject({
      id: "build",
      label: "Build project",
      layer: "project",
      keys: ["Ctrl+P"],
    });
    expect(build?.conflicts).toHaveLength(1);
    expect(publish?.conflicts).toEqual(build?.conflicts);
    expect(disabled).toMatchObject({ disabled: true, layer: "admin" });
  });

  it("indexes disabled bindings once for a maximal inspection", () => {
    let commandIdReads = 0;
    const commandIds = Array.from(
      { length: MAX_COMMAND_PALETTE_ITEMS },
      (_, index) => `command-${index}`,
    );
    const lastCommandId = `command-${MAX_COMMAND_PALETTE_ITEMS - 1}`;

    const bindings = commandIds.map(
      (_, index): CommandKeymapBinding => ({
        get commandId(): string {
          commandIdReads += 1;
          return lastCommandId;
        },
        source: "application",
        layer: "application",
        signature: `key-${index}`,
        sequence: [{ key: `key-${index}` }],
        disabled: index === commandIds.length - 1,
      }),
    );
    const inspection = {
      revision: 1,
      truncated: false,
      legend: commandIds.map((commandId) => ({
        commandId,
        label: commandId,
        source: "application" as const,
        layer: "application",
        targetId: undefined,
        disabled: false,
        routes: [],
      })),
      layers: [
        {
          id: "application",
          source: "application" as const,
          precedence: 1,
          active: true,
          commandIds,
          bindings,
        },
      ],
      diagnostics: [],
    };

    const result = commandPaletteItemsFromInspection(inspection);

    expect(result).toHaveLength(MAX_COMMAND_PALETTE_ITEMS);
    expect(result[0]).toMatchObject({ commandId: "command-0", disabled: false });
    expect(result[result.length - 1]).toMatchObject({
      commandId: lastCommandId,
      disabled: true,
    });
    expect(commandIdReads).toBeLessThanOrEqual(MAX_COMMAND_PALETTE_ITEMS);
  });

  it("uses one registry snapshot while retaining caller-owned items and labels", () => {
    const registry = new CommandRegistry();
    expect(
      registry.register({
        id: "build",
        title: "Build project",
        source: "application",
        keyboardRoutes: [{ keys: [{ key: "b" }] }],
      }),
    ).toMatchObject({ ok: true });
    const callerItem = { id: "build", label: "Run custom build", keywords: ["custom"] } as const;
    const palette = CommandPalette({
      id: "palette",
      open: true,
      commandRegistry: registry,
      items: [callerItem, { id: "local", label: "Local action" }],
    });
    const results = childAt(childAt(palette, 0), 1);

    expect(results.children).toHaveLength(2);
    expect(results.children[0]?.props).toMatchObject({ semantics: { name: "Run custom build" } });
    expect(results.children[1]?.props).toMatchObject({ semantics: { name: "Local action" } });
    expect(results.children[0]?.props.semantics).toMatchObject({ description: "application · B" });
  });

  it("defaults to an opaque surface and exposes an explicit transparent variant", () => {
    const opaque = CommandPalette({ open: true, items: [] });
    const transparent = CommandPalette({ open: true, transparent: true, items: [] });

    expect(opaque.props.className).toBe("bg-surface");
    expect(opaque.props.style).toMatchObject({ interaction: { focusable: false } });
    expect(childAt(opaque, 0).children[0]?.props.bindings).toEqual(
      expect.arrayContaining([expect.objectContaining({ commandId: "command-palette.close" })]),
    );
    expect(transparent.props.className).toBeUndefined();
  });

  it("keeps query controller metadata and honors non-dismissible palettes", () => {
    const controller = new TextInputController({ value: "build" });
    const palette = CommandPalette({
      open: true,
      dismissible: false,
      queryController: controller,
      items,
    });
    const search = childAt(childAt(palette, 0), 0);

    expect(inputControllerMetadataFor(search)?.controller).toBe(controller);
    expect(search.props.bindings).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ commandId: "command-palette.close" })]),
    );
  });

  it("does not expose Escape dismissal from non-dismissible rich results", () => {
    const palette = CommandPalette({
      open: true,
      dismissible: false,
      items: [{ id: "save", label: "Save", shortcut: "Ctrl+S" }],
    });
    const save = childAt(childAt(palette, 0), 1).children[0];

    expect(save?.props.bindings).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ keyboardRoutes: [{ keys: ["Escape"] }] })]),
    );
  });

  it("routes a local command palette item through the same keyboard and pointer action", async () => {
    const palette = CommandPalette({
      id: "palette",
      open: true,
      items: [{ id: "project.build", label: "Build project", commandId: "project.build" }],
    });
    const scene = projectUi(palette);
    const actions = createActionRegistry();
    const routes: string[] = [];
    expect(
      actions.register("project.build", ({ inputRoute }) => {
        routes.push(inputRoute);
      }),
    ).toMatchObject({ ok: true });
    const node = nodeForCommand(scene, "project.build");

    await expect(
      actions.dispatch(scene, node.id, { kind: "keyboard", key: "Enter" }),
    ).resolves.toMatchObject({
      ok: true,
      value: { commandId: "project.build", inputRoute: "keyboard" },
    });
    await expect(
      actions.dispatch(scene, node.id, {
        kind: "pointer",
        gesture: "activate",
        button: "primary",
      }),
    ).resolves.toMatchObject({
      ok: true,
      value: { commandId: "project.build", inputRoute: "pointer" },
    });
    expect(routes).toEqual(["keyboard", "pointer"]);
  });

  it("keeps explicit item targets stable across plain and rich result paths", () => {
    const plain = projectUi(
      CommandPalette({
        id: "palette",
        open: true,
        items: [{ id: "build", label: "Build", commandId: "project.build" }],
      }),
    );
    const rich = projectUi(
      CommandPalette({
        id: "palette",
        open: true,
        items: [{ id: "build", label: "Build", group: "Project", commandId: "project.build" }],
      }),
    );
    const plainNode = nodeForCommand(plain, "project.build");
    const richNode = nodeForCommand(rich, "project.build");
    const plainBinding = plainNode.bindings.find(
      (binding) => binding.commandId === "project.build",
    );
    const richBinding = richNode.bindings.find((binding) => binding.commandId === "project.build");

    expect(richNode.id).toBe(plainNode.id);
    expect(plainBinding).toMatchObject({
      keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
      pointerRoutes: [{ gesture: "activate", button: "primary" }],
    });
    expect(richBinding).toMatchObject({
      commandId: "project.build",
      keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
      pointerRoutes: [{ gesture: "activate", button: "primary" }],
    });
  });

  it("encodes owner and item boundaries and keeps duplicate targets positional", () => {
    const left = childAt(
      childAt(
        CommandPalette({
          id: "a:b",
          open: true,
          items: [{ id: "c", label: "C" }],
        }),
        0,
      ),
      1,
    );
    const right = childAt(
      childAt(
        CommandPalette({
          id: "a",
          open: true,
          items: [{ id: "b:c", label: "B:C" }],
        }),
        0,
      ),
      1,
    );
    expect(left.children[0]?.props.id).not.toBe(right.children[0]?.props.id);

    const duplicateItems = [
      { id: "same", label: "First" },
      { id: "same", label: "Second" },
    ];
    const plainResult = childAt(
      childAt(CommandPalette({ id: "duplicates", open: true, items: duplicateItems }), 0),
      1,
    );
    const richResult = childAt(
      childAt(
        CommandPalette({
          id: "duplicates",
          open: true,
          items: duplicateItems.map((item) => ({
            ...item,
            group: "Commands",
            shortcut: "Enter",
          })),
        }),
        0,
      ),
      1,
    );
    const plainTargets = plainResult.children.map((child) => child.props.id);
    const richGroup = childAt(richResult, 0);
    const richTargets = richGroup.children.slice(1).map((child) => child.props.id);
    expect(plainTargets).toEqual(richTargets);
    expect(new Set(plainTargets).size).toBe(2);
  });

  it("gives exactly one duplicate result the active routes in plain and rich paths", () => {
    const duplicateItems = [
      { id: "same", label: "First", commandId: "duplicate.first" },
      { id: "same", label: "Second", commandId: "duplicate.second" },
    ];
    const plainResult = childAt(
      childAt(CommandPalette({ id: "duplicates", open: true, items: duplicateItems }), 0),
      1,
    );
    const plainItems = plainResult.children;
    expect(plainItems[0]?.props).toMatchObject({ style: { interaction: { focusable: true } } });
    expect(plainItems[1]?.props).toMatchObject({ style: { interaction: { focusable: false } } });
    expect(plainItems[0]?.props.bindings).toEqual(
      expect.arrayContaining([expect.objectContaining({ commandId: "selection.next" })]),
    );
    expect(plainItems[1]?.props.bindings).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ commandId: "selection.next" })]),
    );

    const richResult = childAt(
      childAt(
        CommandPalette({
          id: "duplicates",
          open: true,
          items: duplicateItems.map((item) => ({ ...item, group: "Commands", shortcut: "Enter" })),
        }),
        0,
      ),
      1,
    );
    const richItems = childAt(richResult, 0).children.slice(1);
    expect(richItems[0]?.props).toMatchObject({ style: { interaction: { focusable: true } } });
    expect(richItems[1]?.props).toMatchObject({ style: { interaction: { focusable: false } } });
    expect(richItems[0]?.props.bindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ commandId: "selection.next" }),
        expect.objectContaining({ commandId: "command-palette.close" }),
      ]),
    );
    expect(richItems[1]?.props.bindings).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ commandId: "selection.next" }),
        expect.objectContaining({ commandId: "command-palette.close" }),
      ]),
    );
  });

  it("keeps controller active selection and arrow navigation visible after filtering", () => {
    const controller = new ListController({
      items: [
        { id: "build", label: "Build project" },
        { id: "branch", label: "Switch branch" },
      ],
      selectedIndex: 1,
    });
    const palette = CommandPalette({
      id: "palette",
      open: true,
      query: "branch",
      items,
      controller,
    });
    const content = childAt(palette, 0);
    const results = childAt(content, 1);
    const activeResult = childAt(results, 0);

    expect(activeResult.props).toMatchObject({
      semantics: { role: "listitem", name: "Switch branch", state: { selected: true } },
    });
    expect(activeResult.props.bindings).toHaveProperty("1.commandId", "selection.previous");
    expect(activeResult.props.bindings).toHaveProperty("1.keyboardRoutes.0.keys", ["ArrowUp"]);
    expect(activeResult.props.bindings).toHaveProperty("2.commandId", "selection.next");
    expect(activeResult.props.bindings).toHaveProperty("2.keyboardRoutes.0.keys", ["ArrowDown"]);
  });

  it("uses the query controller snapshot when no query prop is supplied", () => {
    const queryController = new TextInputController({ value: "branch" });
    const palette = CommandPalette({
      id: "palette",
      open: true,
      items,
      queryController,
    });
    const content = childAt(palette, 0);
    const search = childAt(content, 0);
    const results = childAt(content, 1);

    expect(search.props).toMatchObject({ value: "branch" });
    expect(childAt(results, 0).props).toMatchObject({
      semantics: { role: "listitem", name: "Switch branch" },
    });
    expect(results.children).toHaveLength(1);
  });

  it("groups rich entries through the menu path and keeps shortcut styling local", () => {
    const palette = CommandPalette({
      id: "palette",
      open: true,
      items: [
        { id: "save", label: "Save", group: "File", shortcut: "Ctrl+S" },
        { id: "close", label: "Close", group: "File", shortcut: "Ctrl+W", disabled: true },
      ],
      partStyles: {
        group: { className: "fg-accent" },
        shortcut: { className: "fg-muted" },
      },
    });
    const results = childAt(childAt(palette, 0), 1);
    const group = childAt(results, 0);
    const save = childAt(group, 1);
    const close = childAt(group, 2);

    expect(results.props).toMatchObject({ semantics: { role: "listbox" } });
    expect(group.props).toMatchObject({ semantics: { role: "region", name: "File" } });
    expect(childAt(group, 0).props).toMatchObject({ className: "fg-accent" });
    expect(save.props).toMatchObject({ semantics: { role: "option", name: "Save" } });
    expect(childAt(save, 1).props.className).toBeUndefined();
    expect(save.children[2]?.props).toMatchObject({ className: "fg-muted" });
    expect(close.props).toMatchObject({
      semantics: { role: "option", name: "Close", state: { disabled: true } },
    });
  });

  it("keeps grouped result activation on the caller's command registry", async () => {
    const palette = CommandPalette({
      id: "palette",
      open: true,
      items: [{ id: "save", label: "Save", group: "File", commandId: "file.save" }],
    });
    const actions = createActionRegistry();
    expect(actions.register("file.save", () => undefined)).toMatchObject({ ok: true });
    const scene = projectUi(palette);
    const node = nodeForCommand(scene, "file.save");

    await expect(
      actions.dispatch(scene, node.id, { kind: "keyboard", key: "Enter" }),
    ).resolves.toMatchObject({ ok: true, value: { commandId: "file.save" } });
  });

  it("keeps ranked order and controller identity across interleaved groups", () => {
    const controller = new ListController({
      items: [
        { id: "one", label: "One" },
        { id: "two", label: "Two" },
        { id: "three", label: "Three" },
      ],
      selectedIndex: 1,
    });
    const palette = CommandPalette({
      id: "palette",
      open: true,
      controller,
      items: [
        { id: "one", label: "One", group: "first", shortcut: "1" },
        { id: "two", label: "Two", group: "second", shortcut: "2" },
        { id: "three", label: "Three", group: "first", shortcut: "3" },
      ],
    });
    const results = childAt(childAt(palette, 0), 1);
    expect(results.children.map((child) => child.props.semantics)).toEqual([
      expect.objectContaining({ name: "first" }),
      expect.objectContaining({ name: "second" }),
      expect.objectContaining({ name: "first" }),
    ]);
    const secondGroup = childAt(results, 1);
    expect(childAt(secondGroup, 1).props).toMatchObject({
      semantics: { name: "Two", state: { selected: true } },
    });
    expect(controller.snapshot.items.map((item) => item.id)).toEqual(["one", "two", "three"]);
  });

  it("anchors rich results around the active item without materializing the full match set", () => {
    const manyRichItems = Array.from({ length: 100 }, (_, index) => ({
      id: `command-${index}`,
      label: `Command ${index}`,
      group: "commands",
      shortcut: `Alt+${index}`,
    }));
    const controller = new ListController({
      items: manyRichItems.map(({ id, label }) => ({ id, label })),
      selectedIndex: manyRichItems.length - 1,
    });
    const palette = CommandPalette({
      id: "palette",
      open: true,
      items: manyRichItems,
      controller,
    });
    const scene = projectUi(palette);
    const optionNodes = scene.nodes.filter((node) => node.semantics?.role === "option");

    expect(optionNodes.length).toBeLessThanOrEqual(16);
    expect(optionNodes.some((node) => node.semantics?.name === "Command 99")).toBe(true);
    expect(
      optionNodes.find((node) => node.semantics?.name === "Command 99")?.semantics,
    ).toMatchObject({
      state: { selected: true },
    });
  });

  it("uses the palette close command for rich active-item Escape dismissal", () => {
    const palette = CommandPalette({
      id: "palette",
      open: true,
      closeCommandId: "palette.dismiss",
      items: [{ id: "save", label: "Save", shortcut: "Ctrl+S" }],
    });
    const result = childAt(childAt(palette, 0), 1);
    const save = childAt(result, 0);

    expect(save.props.bindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          commandId: "palette.dismiss",
          keyboardRoutes: [{ keys: ["Escape"] }],
        }),
      ]),
    );
  });

  it("keeps a long query controller value bounded in display and filtering", () => {
    const queryController = new TextInputController({
      value: `${"x".repeat(MAX_COMMAND_PALETTE_QUERY_LENGTH)}branch`,
    });
    const palette = CommandPalette({
      open: true,
      items,
      queryController,
    });
    const content = childAt(palette, 0);
    const search = childAt(content, 0);
    const results = childAt(content, 1);

    expect(search.props).toMatchObject({
      value: "x".repeat(MAX_COMMAND_PALETTE_QUERY_LENGTH),
      semantics: {
        role: "textbox",
        value: "x".repeat(MAX_COMMAND_PALETTE_QUERY_LENGTH),
      },
    });
    expect(results.props).toMatchObject({
      semantics: { role: "status", value: "no matching commands" },
    });
  });

  it("dispatches arrow navigation against filtered controller items", () => {
    const controller = new ListController({
      items: items.map(({ id, label }) => ({ id, label })),
      selectedIndex: 1,
    });
    CommandPalette({ open: true, items, query: "branch", controller });

    expect(controller.snapshot.items.map((item) => item.id)).toEqual(["branch"]);
    expect(controller.dispatch({ kind: "keyboard", key: "ArrowDown" })).toMatchObject({
      ok: true,
      value: { snapshot: { activeIndex: 0, items: [{ id: "branch" }] } },
    });
    expect(controller.dispatch({ kind: "keyboard", key: "ArrowUp" })).toMatchObject({
      ok: true,
      value: { snapshot: { activeIndex: 0 } },
    });
  });

  it("reconciles a hidden active item before projecting filtered selection", () => {
    const controller = new ListController({
      items: items.map(({ id, label }) => ({ id, label })),
      selectedIndex: 0,
    });
    const queryController = new TextInputController({ value: "branch" });
    const palette = CommandPalette({
      open: true,
      items,
      controller,
      queryController,
    });
    const results = childAt(childAt(palette, 0), 1);
    const activeResult = childAt(results, 0);

    expect(queryController.snapshot.value).toBe("branch");
    expect(controller.snapshot.items.map((item) => item.id)).toEqual(["branch"]);
    expect(controller.snapshot.activeIndex).toBe(0);
    expect(activeResult.props).toMatchObject({
      semantics: { role: "listitem", name: "Switch branch", state: { selected: true } },
    });
  });

  it("keeps pointer scrolling on the bounded result viewport", () => {
    const many = Array.from({ length: 40 }, (_, index) => ({
      id: `command-${index}`,
      label: `Command ${index}`,
    }));
    const palette = CommandPalette({ open: true, items: many });
    const results = childAt(childAt(palette, 0), 1);

    expect(results.props.bindings).toEqual([
      expect.objectContaining({
        commandId: "selection.scroll",
        keyboardRoutes: [],
        pointerRoutes: [{ gesture: "scroll", button: null }],
      }),
    ]);
    expect(results.children.filter((child) => semanticRole(child) === "listitem")).not.toHaveLength(
      0,
    );
  });

  it("caps fuzzy query token work while preserving deterministic ranking", () => {
    const firstTokens = Array.from(
      { length: MAX_COMMAND_PALETTE_QUERY_TOKENS },
      (_, index) => `token-${index}`,
    );
    const result = filterCommandPaletteItems(
      [{ id: "match", label: firstTokens.join(" ") }],
      [...firstTokens, "ignored-token"].join(" "),
    );

    expect(result.map((item) => item.id)).toEqual(["match"]);
  });

  it.each([
    { status: "ready", message: "nothing found", live: "off" },
    { status: "loading", message: "fetching commands", live: "polite" },
    { status: "error", message: "command source failed", live: "assertive" },
  ] as const)(
    "uses semantic $status state instead of a blank result region",
    ({ status, message, live }) => {
      const palette = CommandPalette({
        open: true,
        items,
        query: "does-not-match",
        status,
        emptyLabel: message,
        loadingLabel: message,
        errorLabel: message,
      });
      const result = childAt(childAt(palette, 0), 1);
      expect(result.props).toMatchObject({ semantics: { role: "status", value: message, live } });
    },
  );
});
