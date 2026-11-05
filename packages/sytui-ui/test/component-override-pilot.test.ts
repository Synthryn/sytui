import { describe, expect, it } from "vitest";

import { createActionRegistry, type UIElement, type UIStyle } from "@sytui/jsx";
import type { SceneSnapshot } from "@sytui/spec";
import { Button, Checkbox, Dialog, Input, List, Tabs, Text } from "../src/index.ts";
import {
  backgroundOfToken,
  foregroundOfToken,
  PROBE_LAYOUT,
  pilotTheme,
  renderFocused,
  renderPilot,
  type PaintedCell,
  type PilotRender,
} from "./pilot-support.ts";

/**
 * Six-family pilot for SYTUI-3045: Button (action), Input (text entry),
 * Checkbox (selection), List (collection), Dialog (overlay) and Tabs
 * (composite navigation). Every expectation is read from the native cell
 * frame, so it proves resolved paint, not just the authored class strings.
 */
interface PilotFamily {
  readonly name: string;
  /** First-party recipe a theme can replace globally. */
  readonly recipe: string;
  /** Every declared part, replaced together for the unstyled presentation. */
  readonly parts: readonly string[];
  /** Background token of the first-party root paint; null when it paints none. */
  readonly defaultBackground: string | null;
  /** True when a part, not the root recipe, draws its own rule glyphs. */
  readonly ownsPartRule?: true;
  /** A child part, and the text it paints, for the root/part isolation case. */
  readonly part: string;
  readonly partText: string;
  /** Text that must survive every presentation (retained structure). */
  readonly structure: readonly string[];
  readonly build: (extra: PilotExtra) => UIElement;
  /** A cell only the root paints; child parts cover the rest of the frame. */
  readonly rootCell: (grid: PilotRender["grid"]) => PaintedCell;
}

/** The root-owned cell at the right edge of the probe region, on the row of `text`. */
function cellRightOf(grid: PilotRender["grid"], text: string): PaintedCell {
  const row = grid.findIndex((cells) =>
    cells
      .map((cell) => cell.text)
      .join("")
      .includes(text),
  );
  return cellAt(grid, row, 18);
}

function cellAt(grid: PilotRender["grid"], row: number, column: number): PaintedCell {
  const cell = grid[row]?.[column];
  if (cell === undefined) throw new Error(`no cell at ${String(row)},${String(column)}`);
  return cell;
}

type PilotExtra = Readonly<Record<string, unknown>> & { readonly style?: UIStyle };

/** Give the root explicit geometry so it has a region only it paints. */
function probeStyle(style: UIStyle | undefined): UIStyle {
  return { layout: PROBE_LAYOUT, ...style };
}

const BUTTON: PilotFamily = {
  name: "Button",
  recipe: "ui-button",
  parts: ["root", "content"],
  defaultBackground: "surface",
  part: "content",
  partText: "Run",
  structure: ["Run"],
  build: (extra) =>
    Button({
      id: "run",
      label: "Run",
      children: Text({ text: "Run" }),
      ...extra,
      style: probeStyle(extra.style),
    }),
  rootCell: (grid) => cellRightOf(grid, "Run"),
};

const INPUT: PilotFamily = {
  name: "Input",
  recipe: "ui-input",
  parts: ["root", "input"],
  defaultBackground: "surface",
  part: "input",
  partText: "draft",
  structure: ["draft"],
  build: (extra) =>
    Input({ id: "query", value: "draft", ...extra, style: probeStyle(extra.style) }),
  rootCell: (grid) => cellRightOf(grid, "draft"),
};

const CHECKBOX: PilotFamily = {
  name: "Checkbox",
  recipe: "ui-checkbox",
  parts: ["root", "content"],
  defaultBackground: null,
  part: "content",
  partText: "Opt",
  structure: ["Opt"],
  build: (extra) =>
    Checkbox({ id: "opt", label: "Opt", checked: true, ...extra, style: probeStyle(extra.style) }),
  rootCell: (grid) => cellRightOf(grid, "Opt"),
};

const LIST: PilotFamily = {
  name: "List",
  recipe: "ui-menu",
  parts: ["root", "item"],
  defaultBackground: null,
  part: "item",
  partText: "alpha",
  structure: ["alpha", "beta"],
  build: (extra) =>
    List({
      id: "files",
      items: [
        { id: "a", label: "alpha" },
        { id: "b", label: "beta" },
      ],
      selectedId: "b",
      ...extra,
      style: probeStyle(extra.style),
    }),
  rootCell: (grid) => cellAt(grid, 6, 0),
};

const DIALOG: PilotFamily = {
  name: "Dialog",
  recipe: "ui-dialog",
  // `close` is excluded: styling it reveals the close action (see below).
  parts: ["root", "overlay", "content", "backdrop", "title", "description"],
  defaultBackground: "raised",
  part: "title",
  partText: "Title",
  structure: ["Title", "body"],
  build: (extra) =>
    Dialog({
      id: "dlg",
      open: true,
      title: "Title",
      children: Text({ text: "body" }),
      ...extra,
      style: probeStyle(extra.style),
    }),
  rootCell: (grid) => cellRightOf(grid, "body"),
};

const TABS: PilotFamily = {
  name: "Tabs",
  recipe: "ui-surface",
  parts: ["root", "tablist", "tab", "tabpanel"],
  // The root is unpainted; the underline rule belongs to the tab part, which the
  // all-parts "bare" tests below replace independently.
  defaultBackground: null,
  ownsPartRule: true,
  part: "tabpanel",
  partText: "pa",
  structure: ["A", "B", "pa"],
  build: (extra) =>
    Tabs({
      id: "sections",
      activeId: "a",
      items: [
        { id: "a", label: "A", panel: Text({ text: "pa" }) },
        { id: "b", label: "B", panel: Text({ text: "pb" }) },
      ],
      ...extra,
      style: probeStyle(extra.style),
    }),
  rootCell: (grid) => cellAt(grid, 6, 0),
};

const FAMILIES: readonly PilotFamily[] = [BUTTON, INPUT, CHECKBOX, LIST, DIALOG, TABS];

/** Glyph cells whose foreground is not the terminal default. */
function isTintedText(cell: PaintedCell): boolean {
  return cell.text.trim() !== "" && cell.foreground !== "default";
}

/** Every painted glyph with its foreground, in frame order. */
function paintedText(render: PilotRender): string {
  return render.grid
    .flat()
    .filter((cell) => cell.text.trim() !== "")
    .map((cell) => `${cell.text}:${cell.foreground}`)
    .join(" ");
}

/** Every cell of the frame (the focus sink is bare, so it paints nothing). */
function familyCells(render: PilotRender): readonly PaintedCell[] {
  return render.grid.flat();
}

const bg = (token: string) => ({ paint: { background: token } });
const fg = (token: string) => ({ paint: { foreground: token } });

describe.each(FAMILIES)("$name override layers", (family) => {
  const rootBackground = (extra: PilotExtra): string =>
    family.rootCell(renderPilot(family.build(extra)).grid).background;

  const firstPartyBackground =
    family.defaultBackground === null ? "default" : backgroundOfToken(family.defaultBackground);

  it("starts from the first-party root paint", () => {
    expect(rootBackground({})).toBe(firstPartyBackground);
  });

  it("lets caller utilities beat the default recipe", () => {
    expect(rootBackground({ className: "bg-danger" })).toBe(backgroundOfToken("danger"));
  });

  it("lets typed style beat caller utilities", () => {
    expect(rootBackground({ className: "bg-danger", style: bg("warning") })).toBe(
      backgroundOfToken("warning"),
    );
  });

  it("lets a typed root part style beat typed style", () => {
    expect(
      rootBackground({
        className: "bg-danger",
        style: bg("warning"),
        partStyles: { root: { style: bg("success") } },
      }),
    ).toBe(backgroundOfToken("success"));
  });

  it("ranks a part className below caller typed style, as utilities rank below typed style", () => {
    expect(
      rootBackground({
        style: bg("warning"),
        partStyles: { root: { className: "bg-accent" } },
      }),
    ).toBe(backgroundOfToken("warning"));
    expect(rootBackground({ partStyles: { root: { className: "bg-accent" } } })).toBe(
      backgroundOfToken("accent"),
    );
  });

  it("keeps a child part override out of the root paint and the root out of the part", () => {
    const baseline = renderPilot(family.build({}));
    const styled = renderPilot(
      family.build({ partStyles: { [family.part]: { style: fg("success") } } }),
    );
    expect(family.rootCell(styled.grid)).toEqual(family.rootCell(baseline.grid));
    expect(paintedText(styled)).not.toBe(paintedText(baseline));
    const rootStyled = renderPilot(
      family.build({ partStyles: { root: { style: bg("success") } } }),
    );
    expect(
      styled.grid.flat().some((cell) => cell.background === backgroundOfToken("success")),
    ).toBe(false);
    expect(
      rootStyled.grid.flat().some((cell) => cell.background === backgroundOfToken("success")),
    ).toBe(true);
  });
});

describe.each(FAMILIES)("$name replacement presentation", (family) => {
  it("leaves no default paint when the recipe is replaced on the root and every part", () => {
    const partStyles = Object.fromEntries(
      family.parts.map((part) => [part, { style: { recipe: "bare" } }]),
    );
    const render = renderPilot(family.build({ style: { recipe: "bare" }, partStyles }));
    const cells = familyCells(render);
    expect(cells.filter((cell) => cell.background !== "default")).toEqual([]);
    expect(cells.filter((cell) => cell.attributes.length > 0)).toEqual([]);
    expect(cells.filter(isTintedText)).toEqual([]);
    const text = render.grid.map((row) => row.map((cell) => cell.text).join("")).join("\n");
    for (const retained of family.structure) expect(text).toContain(retained);
  });

  it("applies a globally replaced recipe in place of the first-party one", () => {
    const element = family.build({ style: { recipe: family.recipe } });
    const firstParty = renderPilot(element);
    const replaced = renderPilot(element, {
      theme: pilotTheme({
        [family.recipe]: { base: { paint: { background: "success", foreground: "warning" } } },
      }),
    });
    expect(family.rootCell(replaced.grid).background).toBe(backgroundOfToken("success"));
    expect(family.rootCell(firstParty.grid).background).not.toBe(backgroundOfToken("success"));
  });
});

describe.each(FAMILIES.filter((family) => family.ownsPartRule !== true))(
  "$name replaced root recipe",
  (family) => {
    it("draws no first-party rule glyphs", () => {
      const replaced = renderPilot(family.build({ style: { recipe: family.recipe } }), {
        theme: pilotTheme({
          [family.recipe]: { base: { paint: { background: "success", foreground: "warning" } } },
        }),
      });
      const glyphs = familyCells(replaced)
        .map((cell) => cell.text)
        .join("");
      expect(glyphs).not.toMatch(/[─│╭╮╰╯]/u);
    });
  },
);

const DISABLED: PilotExtra = { style: { interaction: { disabled: true } } };

describe.each([BUTTON, INPUT, CHECKBOX, LIST, TABS])(
  "$name disabled under a replaced recipe",
  (family) => {
    it("paints no first-party disabled cue once the recipe is replaced", () => {
      const partStyles = Object.fromEntries(
        family.parts.map((part) => [part, { style: { recipe: "bare" } }]),
      );
      const render = renderPilot(
        family.build({ style: { recipe: "bare", ...DISABLED.style }, partStyles }),
      );
      const cells = familyCells(render);
      expect(cells.filter((cell) => cell.attributes.length > 0)).toEqual([]);
      expect(cells.filter(isTintedText)).toEqual([]);
    });
  },
);

describe("Input invalid under a replaced recipe", () => {
  it("keeps only the danger foreground, which no style predicate can express", () => {
    const render = renderPilot(
      Input({
        id: "q",
        value: "draft",
        invalid: true,
        error: "bad",
        style: { recipe: "bare" },
        partStyles: { root: { style: { recipe: "bare" } }, input: { style: { recipe: "bare" } } },
      }),
    );
    const tinted = render.grid.flat().filter(isTintedText);
    expect(new Set(tinted.map((cell) => cell.foreground))).toEqual(
      new Set([foregroundOfToken("danger")]),
    );
    expect(render.grid.flat().filter((cell) => cell.background !== "default")).toEqual([]);
  });
});

/**
 * The behavior a user or test can observe on the scene, without any paint.
 * A decorative icon is paint (a replaced recipe draws the text marker instead).
 */
function behaviorOf(scene: SceneSnapshot): readonly string[] {
  return scene.nodes
    .filter((node) => node.semantics !== null && node.semantics !== undefined)
    .filter((node) => node.semantics?.description !== "icon")
    .map((node) =>
      [
        node.semantics?.role,
        node.semantics?.name,
        `focusable=${String(node.style.interaction.focusable)}`,
        `disabled=${String(node.style.interaction.disabled)}`,
        ...node.bindings.map(
          (binding) => `${binding.commandId}${binding.disabled ? "(disabled)" : ""}`,
        ),
      ].join(" "),
    );
}

const PRESENTATIONS: readonly [string, (family: PilotFamily) => PilotExtra][] = [
  ["default", () => ({})],
  [
    "custom",
    (family) => ({
      className: "bg-danger fg-warning",
      style: bg("accent"),
      partStyles: { root: { className: "underline" }, [family.part]: { style: fg("success") } },
    }),
  ],
  [
    "replaced",
    (family) => ({
      style: { recipe: "bare" },
      partStyles: Object.fromEntries(
        family.parts.map((part) => [part, { style: { recipe: "bare" } }]),
      ),
    }),
  ],
];

describe.each(FAMILIES)("$name behavior equivalence", (family) => {
  it("exposes the same roles, focus eligibility and commands in every presentation", () => {
    const [reference, ...others] = PRESENTATIONS.map(([, extra]) =>
      behaviorOf(renderPilot(family.build(extra(family))).scene),
    );
    expect(reference?.length).toBeGreaterThan(1);
    for (const other of others) expect(other).toEqual(reference);
  });
});

describe("Dialog close part", () => {
  const closeButtons = (extra: PilotExtra): readonly string[] =>
    behaviorOf(renderPilot(DIALOG.build(extra)).scene).filter((entry) =>
      entry.includes("dialog.close"),
    );

  it("is revealed by styling it, and styled by the same part override", () => {
    expect(closeButtons({})).toEqual([]);
    expect(closeButtons({ partStyles: { close: { className: "bg-danger" } } })).toEqual([
      "button close dialog focusable=true disabled=false dialog.close",
    ]);
  });
});

/** Activation transcript: one keyboard and one pointer activation of `commandId`. */
async function activations(element: UIElement, commandId: string): Promise<readonly string[]> {
  const scene = renderPilot(element).scene;
  const node = scene.nodes.find((candidate) =>
    candidate.bindings.some((binding) => binding.commandId === commandId),
  );
  if (node === undefined) throw new Error(`no node binds ${commandId}`);
  const seen: string[] = [];
  const registry = createActionRegistry();
  registry.register(commandId, (context) => {
    seen.push(`${context.commandId}:${context.inputRoute}`);
  });
  const keyboard = await registry.dispatch(scene, node.id, { kind: "keyboard", key: "Enter" });
  const pointer = await registry.dispatch(scene, node.id, {
    kind: "pointer",
    gesture: "activate",
    button: "primary",
  });
  return [...seen, `ok=${String(keyboard.ok && pointer.ok)}`];
}

interface Activating {
  readonly family: PilotFamily;
  readonly commandId: string;
  readonly build: (extra: PilotExtra) => UIElement;
}

const ACTIVATING: readonly Activating[] = [
  {
    family: BUTTON,
    commandId: "pilot.run",
    build: (extra) =>
      Button({ label: "Run", commandId: "pilot.run", children: Text({ text: "Run" }), ...extra }),
  },
  {
    family: CHECKBOX,
    commandId: "pilot.toggle",
    build: (extra) =>
      Checkbox({ label: "Opt", commandId: "pilot.toggle", checked: false, ...extra }),
  },
  {
    family: LIST,
    commandId: "pilot.pick",
    build: (extra) =>
      List({ items: [{ id: "a", label: "alpha", commandId: "pilot.pick" }], ...extra }),
  },
  {
    family: TABS,
    commandId: "pilot.tab",
    build: (extra) =>
      Tabs({
        activeId: "a",
        items: [
          { id: "a", label: "A", panel: Text({ text: "pa" }) },
          { id: "b", label: "B", commandId: "pilot.tab" },
        ],
        ...extra,
      }),
  },
];

describe.each(ACTIVATING)("$family.name activation transcript", ({ family, commandId, build }) => {
  it.each(PRESENTATIONS)(
    "activates its command exactly once per route (%s)",
    async (_label, extra) => {
      expect(await activations(build(extra(family)), commandId)).toEqual([
        `${commandId}:keyboard`,
        `${commandId}:pointer`,
        "ok=true",
      ]);
    },
  );

  it.each(PRESENTATIONS)("does nothing when disabled (%s)", async (_label, extra) => {
    const presentation = extra(family);
    const disabled = build({
      ...presentation,
      style: { ...presentation.style, interaction: { disabled: true } },
    });
    expect(await activations(disabled, commandId)).toEqual(["ok=false"]);
  });
});

/** Every attribute the frame paints, so a focus cue that survives NO_COLOR is observable. */
function attributeSignature(render: PilotRender): string {
  return render.grid
    .flat()
    .flatMap((cell) => cell.attributes)
    .join(",");
}

interface FocusCase {
  readonly name: string;
  readonly element: UIElement;
  readonly target: { readonly role: string; readonly name?: string };
}

const tabsElement = Tabs({
  id: "sections",
  activeId: "a",
  items: [
    { id: "a", label: "A", panel: Text({ text: "pa" }) },
    { id: "b", label: "B" },
  ],
});

const INVALID_INPUT = Input({
  id: "q",
  label: "Query",
  value: "draft",
  invalid: true,
  error: "bad",
});

const FOCUS_CASES: readonly FocusCase[] = [
  {
    name: "Button",
    element: Button({ label: "Run", children: Text({ text: "Run" }) }),
    target: { role: "button", name: "Run" },
  },
  {
    name: "Input (valid)",
    element: Input({ id: "q", label: "Query", value: "draft" }),
    target: { role: "textbox" },
  },
  {
    name: "Input (invalid)",
    element: INVALID_INPUT,
    target: { role: "textbox" },
  },
  {
    name: "Checkbox (checked)",
    element: Checkbox({ id: "opt", label: "Opt", checked: true }),
    target: { role: "checkbox" },
  },
  {
    name: "List (selected item)",
    element: LIST.build({}),
    target: { role: "listitem", name: "beta" },
  },
  {
    name: "Tabs (selected tab)",
    element: tabsElement,
    target: { role: "tab", name: "A" },
  },
];

describe.each(FOCUS_CASES)("$name focus collision", ({ element, target }) => {
  it("adds a visible cue that does not depend on colour", () => {
    const unfocused = renderPilot(element);
    const focused = renderFocused(element, target);
    expect(focused.cellFrame.frameHash).not.toBe(unfocused.cellFrame.frameHash);
    expect(attributeSignature(focused)).not.toBe(attributeSignature(unfocused));
  });
});

describe("Input invalid and focused", () => {
  it("keeps the danger foreground on the entry while focus recolours the border", () => {
    const focused = renderFocused(INVALID_INPUT, { role: "textbox" });
    const entry = focused.grid.flat().filter((cell) => cell.text === "d");
    expect(entry.map((cell) => cell.foreground)).toEqual([foregroundOfToken("danger")]);
    expect(entry.flatMap((cell) => cell.attributes)).toContain("inverse");
  });
});
