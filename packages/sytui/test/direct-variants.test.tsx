import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement as h, useEffect, useState, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { decodeSliceMutationCommit, type SliceMutation } from "../src/jsx/index.ts";
import {
  createVirtualScreen,
  type VirtualCell,
  type VirtualScreen,
} from "../src/testing-virtual-screen.ts";
import * as host from "../src/host-app.ts";
import type { SytuiApp } from "../src/facade-types.ts";
import { Button, Input, TextField, ThemeProvider } from "../src/index.ts";
import { fieldOutline } from "../src/components/shared/control.ts";
import type { DirectHandle } from "../src/react/index.ts";
import { render, type RenderResult } from "../src/testing.ts";

const create = host.createSourceApp;

/** Wraps the real host: the native session still paints, its cells are read back from the terminal bytes. */
function observe(reducedMotion = false, truecolor = false) {
  const batches: SliceMutation[][] = [];
  /** The screen after each terminal write: one entry per painted frame. */
  const frames: ReturnType<VirtualScreen["snapshot"]>[] = [];
  const apps: SytuiApp<unknown>[] = [];
  let screen: VirtualScreen | null = null;
  let size = "";
  vi.spyOn(host, "createSourceApp").mockImplementation((options) => {
    const direct = options.source.direct;
    const output = options.advanced?.output;
    if (direct === undefined || output === undefined) throw new Error("expected a direct host");
    output.write = (chunk?: unknown, ...rest: unknown[]): boolean => {
      const bytes = chunk instanceof Uint8Array ? chunk : new TextEncoder().encode(String(chunk));
      const columns = output.columns ?? 80;
      const rows = output.rows ?? 24;
      const key = `${columns}x${rows}`;
      if (screen === null || key !== size) screen = createVirtualScreen(columns, rows);
      size = key;
      try {
        screen.apply(bytes);
      } catch (cause) {
        throw new Error("virtual screen rejected terminal bytes", { cause });
      }
      frames.push(screen.snapshot());
      for (const argument of rest) {
        if (typeof argument === "function") Reflect.apply(argument, undefined, []);
      }
      return true;
    };
    const renderRoot = (...args: Parameters<typeof direct.renderRoot>) => {
      const result = direct.renderRoot(...args);
      if (result.direct !== undefined) {
        batches.push([...decodeSliceMutationCommit(result.direct.encoded).operations]);
      }
      return result;
    };
    const observed = { ...direct, renderRoot };
    const app = create({
      ...options,
      ...(truecolor && options.advanced !== undefined
        ? {
            advanced: {
              ...options.advanced,
              environment: Object.assign({}, options.advanced.environment, {
                colorTerm: "truecolor",
              }),
            },
          }
        : {}),
      ...(reducedMotion
        ? { styleEnvironment: { ...options.styleEnvironment, reducedMotion } }
        : {}),
      source: { ...options.source, direct: observed },
    });
    apps.push(app);
    return app;
  });
  const snapshot = () => {
    if (screen === null) throw new Error("nothing painted");
    return screen.snapshot();
  };
  return {
    batches,
    frames,
    snapshot,
    app: (): SytuiApp<unknown> => {
      const app = apps.at(-1);
      if (app === undefined) throw new Error("host not mounted");
      return app;
    },
    /** The painted cell of the label's first character. */
    cell: (label: string): VirtualCell => {
      const { rows, cells } = snapshot();
      const row = rows.findIndex((text) => text.includes(label));
      const cell = cells[row]?.[rows[row]?.indexOf(label) ?? -1];
      if (cell === undefined) throw new Error(`label ${label} is not painted`);
      return cell;
    },
  };
}

/** The backgrounds the two swatches paint, to compare other cells against. */
const swatchColors = (observed: { cell: (label: string) => VirtualCell }) => ({
  R: observed.cell("R").background,
  B: observed.cell("B").background,
});

const BORDER_GLYPH = /[\u2500-\u257f]/u;

/** The foreground of the first box-drawing glyph on the screen. */
function borderForeground(
  screen: ReturnType<VirtualScreen["snapshot"]>,
): VirtualCell["foreground"] {
  const cell = screen.cells.flat().find((candidate) => BORDER_GLYPH.test(candidate.text));
  if (cell === undefined) throw new Error("no border glyph is painted");
  return cell.foreground;
}

const noop = (): void => undefined;
const label = (
  text: string,
  className: string,
  props: Readonly<Record<string, unknown>> = {},
): ReactElement => h("text", { className, ...props }, text);
const column = (...children: ReactElement[]): ReactElement =>
  h("view", { className: "flex flex-col" }, ...children);
const swatches = [label("R", "bg-red-500"), label("B", "bg-blue-500")];
const mounted: RenderResult[] = [];

async function mount(
  element: ReactElement,
  options?: Parameters<typeof render>[1],
): Promise<RenderResult> {
  const result = await render(element, options);
  mounted.push(result);
  return result;
}

async function cleanup(): Promise<void> {
  for (const result of mounted.splice(0)) await result.unmount();
  vi.restoreAllMocks();
}

const disabledInvalidTree = (on: boolean): ReactElement =>
  column(
    label("D", "bg-red-500 disabled:bg-blue-500", { disabled: on }),
    label("I", "bg-red-500 invalid:bg-blue-500", { isInvalid: on }),
    label("A", "bg-red-500 invalid:bg-blue-500", { "aria-invalid": on }),
    label("S", "bg-red-500 disabled:bg-blue-500", { semantics: { state: { disabled: on } } }),
    label("X", "bg-red-500 disabled:bg-blue-500", { "aria-disabled": on }),
    ...swatches,
  );

const inverseDimTree = (state: string): ReactElement =>
  column(
    label("I", "inverse"),
    label("D", "dim"),
    label("B", "inverse dim"),
    h("view", { className: "inverse" }, label("H", "")),
    label("S", "data-[state=selected]:inverse", { "data-state": state }),
    label("N", ""),
  );

const ariaDataTree = (on: boolean, state: string): ReactElement =>
  column(
    label("A", "aria-selected:font-bold", { "aria-selected": on }),
    label("D", "bg-red-500 data-[state=open]:bg-blue-500", { "data-state": state }),
    label("E", "bg-red-500 data-[busy]:bg-blue-500", on ? { "data-busy": "" } : {}),
    label(
      "W",
      "bg-red-500 data-[rows=two_words]:bg-blue-500",
      on ? { "data-rows": "two words" } : {},
    ),
    label("O", "bg-red-500 open:bg-blue-500", { open: on }),
    ...swatches,
  );

const groupPeerTree = (checked: boolean): ReactElement =>
  column(
    h(
      "view",
      { className: "group", onPress: noop },
      label("G", ""),
      label("C", "bg-red-500 group-hover:bg-blue-500"),
    ),
    h(
      "view",
      null,
      label("P", "peer", { checked }),
      label("S", "bg-red-500 peer-checked:bg-blue-500"),
    ),
    ...swatches,
  );

const hoverTree = (dynamic: string): ReactElement =>
  column(
    h("view", { className: "bg-red-500 hover:bg-blue-500", onPress: noop }, label("H", "")),
    label("D", dynamic),
    ...swatches,
  );

function DialogFocusedOnMount(): ReactElement {
  const [open, setOpen] = useState(false);
  return column(
    h(
      "view",
      { className: "bg-red-500 focus:bg-blue-500", onPress: () => setOpen(true) },
      label("O", ""),
    ),
    ...(open
      ? [
          h(
            "view",
            { key: "dialog", className: "bg-red-500 focus-within:bg-blue-500" },
            label("W", ""),
            h(
              "view",
              {
                className: "bg-red-500 focus:bg-blue-500",
                onPress: noop,
                ref: (node: DirectHandle | null) => node?.focus(),
              },
              label("F", ""),
            ),
          ),
        ]
      : []),
    ...swatches,
  );
}

/** Reads cell backgrounds of the first frame that painted the dialog. */
function firstFrameBackgrounds(frames: readonly ReturnType<VirtualScreen["snapshot"]>[]) {
  const first = frames.find((frame) => frame.rows.some((row) => row.includes("W")));
  if (first === undefined) throw new Error("the dialog never painted");
  return (text: string) => {
    const row = first.rows.findIndex((line) => line.includes(text));
    return first.cells[row]?.[first.rows[row]?.indexOf(text) ?? -1]?.background;
  };
}

describe("direct variants on a real native cell session", () => {
  afterEach(cleanup);

  it("paints hover and a class string that changes after the first frame", async () => {
    const observed = observe();
    const result = await mount(hoverTree("bg-red-500"));
    const { R, B } = swatchColors(observed);
    expect(R).not.toEqual(B);
    expect(observed.cell("H").background).toEqual(R);
    await result.user.hover(result.getByText("H"));
    expect(observed.cell("H").background).toEqual(B);
    await result.user.hover(result.getByText("R"));
    expect(observed.cell("H").background).toEqual(R);
    await result.rerender(hoverTree("bg-blue-500"));
    expect(observed.cell("D").background).toEqual(B);
    expect(
      observed.batches.flat().filter((operation) => operation.kind === "register-programs"),
    ).not.toHaveLength(0);
  });

  it("hides md:hidden exactly at 96 columns", async () => {
    const result = await mount(column(label("responsive", "md:hidden")), { columns: 95 });
    expect(result.queryByText("responsive")).not.toBeNull();
    await result.user.resize(96, 24);
    expect(result.queryByText("responsive")).toBeNull();
    await result.user.resize(95, 24);
    expect(result.queryByText("responsive")).not.toBeNull();
  });

  it("styles a group child from its hovered parent and a peer sibling from checked", async () => {
    const observed = observe();
    const result = await mount(groupPeerTree(false));
    const { R, B } = swatchColors(observed);
    expect(observed.cell("C").background).toEqual(R);
    expect(observed.cell("S").background).toEqual(R);
    await result.user.hover(result.getByText("G"));
    expect(observed.cell("C").background).toEqual(B);
    await result.rerender(groupPeerTree(true));
    expect(observed.cell("S").background).toEqual(B);
    await result.rerender(groupPeerTree(false));
    expect(observed.cell("S").background).toEqual(R);
  });

  it("follows aria and data attributes", async () => {
    const observed = observe();
    const result = await mount(ariaDataTree(false, "closed"));
    const { R, B } = swatchColors(observed);
    expect(observed.cell("A").bold).toBe(false);
    expect(observed.cell("D").background).toEqual(R);
    expect(observed.cell("E").background).toEqual(R);
    expect(observed.cell("O").background).toEqual(R);
    await result.rerender(ariaDataTree(true, "open"));
    expect(observed.cell("A").bold).toBe(true);
    expect(observed.cell("D").background).toEqual(B);
    expect(observed.cell("E").background).toEqual(B);
    expect(observed.cell("O").background).toEqual(B);
    expect(observed.cell("W").background).toEqual(B);
  });

  it("paints the inverse and dim utilities, combined, inherited and variant-gated", async () => {
    const observed = observe();
    const result = await mount(inverseDimTree("idle"));
    expect(observed.cell("I")).toMatchObject({ inverse: true, dim: false });
    expect(observed.cell("D")).toMatchObject({ inverse: false, dim: true });
    expect(observed.cell("B")).toMatchObject({ inverse: true, dim: true });
    expect(observed.cell("H").inverse).toBe(true);
    expect(observed.cell("S").inverse).toBe(false);
    expect(observed.cell("N")).toMatchObject({ inverse: false, dim: false });
    await result.rerender(inverseDimTree("selected"));
    expect(observed.cell("S").inverse).toBe(true);
    await result.rerender(inverseDimTree("idle"));
    expect(observed.cell("S").inverse).toBe(false);
  });

  it("publishes disabled and invalid from control props and semantics", async () => {
    const observed = observe();
    const result = await mount(disabledInvalidTree(false));
    const { R, B } = swatchColors(observed);
    for (const name of ["D", "I", "A", "S", "X"]) expect(observed.cell(name).background).toEqual(R);
    await result.rerender(disabledInvalidTree(true));
    for (const name of ["D", "I", "A", "S", "X"]) expect(observed.cell(name).background).toEqual(B);
    await result.rerender(disabledInvalidTree(false));
    for (const name of ["D", "I", "A", "S", "X"]) expect(observed.cell(name).background).toEqual(R);
  });

  it("resolves invalid:, valid:, required: and optional: from a TextField's forwarded validation", async () => {
    const observed = observe();
    const input = "border border-blue-500 invalid:border-red-500 valid:border-green-500";
    const value = "text-blue-500 required:text-red-500 optional:text-green-500";
    const field = (isInvalid: boolean, isRequired: boolean): ReactElement =>
      column(
        h(
          TextField,
          { isInvalid, isRequired, "aria-label": "Code", defaultValue: "abc" },
          h(Input, { className: () => `${input} ${value}` }),
        ),
        label("RED", "text-red-500"),
        label("GRN", "text-green-500"),
        label("BLU", "text-blue-500"),
      );
    const border = (): VirtualCell["foreground"] => borderForeground(observed.snapshot());
    const result = await mount(field(false, false));
    const [red, green, blue] = ["RED", "GRN", "BLU"].map((name) => observed.cell(name).foreground);
    expect(new Set([red, green, blue].map((color) => JSON.stringify(color))).size).toBe(3);
    expect([border(), observed.cell("abc").foreground]).toEqual([green, green]);
    await result.rerender(field(true, true));
    expect([border(), observed.cell("abc").foreground]).toEqual([red, red]);
    await result.rerender(field(false, true));
    expect([border(), observed.cell("abc").foreground]).toEqual([green, red]);
  });

  it("shows focus-visible for keyboard focus only, and focus-within on ancestors", async () => {
    const observed = observe();
    const result = await mount(
      column(
        h("view", { className: "bg-red-500", onPress: noop }, label("O", "")),
        h(
          "view",
          { className: "focus-within:bg-blue-500" },
          label("W", ""),
          h(
            "view",
            { className: "bg-red-500 focus-visible:bg-blue-500", onPress: noop },
            label("F", ""),
          ),
        ),
        ...swatches,
      ),
    );
    const { R, B } = swatchColors(observed);
    await result.user.press(result.getByText("O"));
    await result.user.press(result.getByText("F"));
    expect(observed.cell("F").background).toEqual(R);
    expect(observed.cell("W").background).toEqual(B);
    await result.user.press(result.getByText("O"));
    await result.user.keyboard("{Tab}{Tab}");
    expect(observed.cell("F").background).toEqual(B);
  });

  it("styles a node focused on mount (a dialog's field) in the frame that first paints it", async () => {
    const observed = observe();
    const result = await mount(h(DialogFocusedOnMount));
    const B = observed.cell("B").background;
    await result.user.press(result.getByText("O"));
    const at = firstFrameBackgrounds(observed.frames);
    expect([at("W"), at("F")]).toEqual([B, B]);
    expect(observed.cell("F").background).toEqual(B);
  });

  it("rings a field surface from the engine's focus state, without waiting for a component's data state", async () => {
    // A dialog that opens with its field focused paints before the field group's own focus-within
    // state commits; the surface must take its ring from the focus the frame carries.
    const observed = observe(false, true);
    const result = await mount(
      column(
        h(Button, null, "Go"),
        h(
          "view",
          // Three rows tall with a margin: a cell ring frames no shorter box.
          {
            className: `flex flex-row m-2 px-2 py-1 ${fieldOutline({ size: "default", drawing: "cells", box: "", radius: "", padding: "", fewColors: false }, "focus-within")}`,
          },
          h(Input, { "aria-label": "Within", className: "w-[20ch]" }),
        ),
      ),
    );
    // The surface's left edge in the latest frame.
    const edge = () => {
      const { rows, cells } = observed.snapshot();
      const row = rows.findIndex((line) => line.trimStart().startsWith("│"));
      return cells[row]?.[String(rows[row]).indexOf("│")]?.foreground;
    };
    await result.user.press(result.getByText("Go"));
    const idle = edge();
    await result.user.keyboard("{Tab}{Tab}");
    const ringed = edge();
    await result.user.press(result.getByText("Go"));
    expect(idle).toBeTypeOf("string");
    expect(ringed).not.toEqual(idle);
    expect(edge()).toEqual(idle);
  });

  it("styles the first focusable control in the first frame, and no other node", async () => {
    const observed = observe();
    await mount(
      column(
        h("view", { className: "bg-red-500 focus:bg-blue-500", onPress: noop }, label("F", "")),
        h("view", { className: "bg-red-500 focus:bg-blue-500", onPress: noop }, label("U", "")),
        ...swatches,
      ),
    );
    const { R, B } = swatchColors(observed);
    expect(observed.cell("F").background).toEqual(B);
    expect(observed.cell("U").background).toEqual(R);
  });

  it("uses the nearest provider's mode and the reduced-motion preference", async () => {
    const observed = observe(true);
    const dark = "bg-red-500 dark:bg-blue-500";
    await mount(
      column(
        h(
          ThemeProvider,
          { theme: {}, mode: "dark" },
          label("D", dark),
          h(ThemeProvider, { theme: {} }, label("I", dark)),
          h(ThemeProvider, { theme: {}, mode: "light" }, label("L", dark)),
        ),
        label("M", "bg-red-500 motion-reduce:bg-blue-500"),
        ...swatches,
      ),
    );
    const { R, B } = swatchColors(observed);
    for (const name of ["D", "I", "M"]) expect(observed.cell(name).background).toEqual(B);
    expect(observed.cell("L").background).toEqual(R);
  });

  it("rejects an unsupported class in strict mode", async () => {
    await expect(
      render(column(label("X", "not-a-real-utility")), { strictUtilities: true }),
    ).rejects.toThrow(/not-a-real-utility/u);
  });

  it("warns about a flex-only class on a block container, and strict mode still renders", async () => {
    const directory = mkdtempSync(join(tmpdir(), "sytui-no-effect-"));
    const file = join(directory, "log.jsonl");
    vi.stubEnv("SYTUI_LOG", `warn,file=${file}`);
    try {
      const view = await render(
        h("view", { className: "flex-col gap-1" }, label("A", "block"), label("B", "block")),
        { strictUtilities: true },
      );
      mounted.push(view);
      // Block flow: the two labels stack with no gap row between them.
      expect(view.frame().split("\n").slice(0, 2)).toEqual(["A", "B"]);
      const records = readFileSync(file, "utf8")
        .trim()
        .split("\n")
        .map((line): unknown => JSON.parse(line));
      expect(records).toEqual([
        expect.objectContaining({ token: "flex-col", source: "flex-col gap-1" }),
        expect.objectContaining({ token: "gap-1", source: "flex-col gap-1" }),
      ]);
    } finally {
      vi.unstubAllEnvs();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("native class diagnostics", () => {
  afterEach(cleanup);

  it("names the parent's class string when its variant styles a child", async () => {
    const directory = mkdtempSync(join(tmpdir(), "sytui-class-origin-"));
    const file = join(directory, "log.jsonl");
    vi.stubEnv("SYTUI_LOG", `warn,file=${file}`);
    try {
      const view = await render(
        h("view", { className: "p-1 *:tracking-wide" }, h("view", null, label("A", ""))),
      );
      mounted.push(view);
      const record: unknown = JSON.parse(readFileSync(file, "utf8").trim());
      expect(record).toMatchObject({
        code: "SYTUI_LIMIT_CELL_TEXT_STYLE",
        token: "*:tracking-wide",
        source: "p-1 *:tracking-wide",
      });
    } finally {
      vi.unstubAllEnvs();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("theme switching on a live session", () => {
  afterEach(cleanup);

  it("changes colour, spacing and radius tokens without remounting or losing input state", async () => {
    const observed = observe();
    const counters = { mounts: 0, unmounts: 0, text: "" };
    const Field = (): ReactElement => {
      const [value, setValue] = useState("");
      counters.text = value;
      useEffect(() => {
        counters.mounts += 1;
        return () => {
          counters.unmounts += 1;
        };
      }, []);
      return h(
        "view",
        null,
        h("input", {
          value,
          onChange: setValue,
          className: "w-20 bg-brand p-(--gap) rounded-card",
        }),
      );
    };
    const themes = [
      { "--color-brand": "#ff0000", "--gap": "0px", "--radius-card": "0px" },
      { "--color-brand": "#0000ff", "--gap": "16px", "--radius-card": "16px" },
    ] as const;
    const themedTree = (index: 0 | 1): ReactElement =>
      h(
        ThemeProvider,
        { theme: themes[index] },
        h(ThemeProvider, { theme: { "--color-nested": "#00ff00" } }, h(Field)),
      );
    const result = await mount(themedTree(0), {
      tailwind: { theme: "@theme { --color-brand: #ff0000; --radius-card: 0px; }" },
    });
    await result.user.keyboard("{Tab}");
    await result.user.type("ab");
    expect(counters.text).toBe("ab");
    const app = observed.app();
    const focus = app.interaction.snapshot.focusedNodeId;
    const nodes = app.interaction.artifacts?.accessibility.nodes.map((node) => node.id);
    const before = observed.snapshot();
    const spansBefore = app.textSelection?.snapshot.frame?.spans.map((span) => [
      span.row,
      span.column,
    ]);
    const sent = observed.batches.length;

    await result.rerender(themedTree(1));
    const after = observed.snapshot();
    expect(after.cells).not.toEqual(before.cells);
    expect(
      app.textSelection?.snapshot.frame?.spans.map((span) => [span.row, span.column]),
    ).not.toEqual(spansBefore);
    const operations = observed.batches
      .slice(sent)
      .flat()
      .filter((operation) => operation.kind !== "commit");
    expect(operations).not.toHaveLength(0);
    expect(operations.every((operation) => operation.kind === "set-theme-scope")).toBe(true);
    expect(app.interaction.snapshot.focusedNodeId).toBe(focus);
    expect(app.interaction.artifacts?.accessibility.nodes.map((node) => node.id)).toEqual(nodes);
    expect(counters).toEqual({ mounts: 1, unmounts: 0, text: "ab" });

    await result.rerender(themedTree(0));
    expect(observed.snapshot().cells).toEqual(before.cells);
    expect(app.interaction.snapshot.focusedNodeId).toBe(focus);
    expect(counters).toEqual({ mounts: 1, unmounts: 0, text: "ab" });
  });
});

interface Restyle {
  readonly sheet: string;
  readonly classes: { readonly tag: string; readonly field: string };
}

const restyleHeld: { scroll: DirectHandle | null; text: string } = { scroll: null, text: "" };

function RestyleForm({ classes }: Pick<Restyle, "classes">): ReactElement {
  const [value, setValue] = useState("");
  restyleHeld.text = value;
  return h(
    "view",
    { className: "flex flex-col" },
    label("TAG", classes.tag),
    h(
      "view",
      {
        className: "h-[48px] overflow-y-auto",
        ref: (node: DirectHandle | null) => {
          restyleHeld.scroll = node;
        },
      },
      ...Array.from({ length: 10 }, (_, index) =>
        h("text", { key: index, className: "block" }, `row${String(index).padStart(2, "0")}`),
      ),
    ),
    h("input", { value, onChange: setValue, className: classes.field }),
  );
}

const restyled = ({ sheet, classes }: Restyle): ReactElement =>
  h(ThemeProvider, { theme: sheet }, h(RestyleForm, { classes }));

describe("live restyle of a mounted screen", () => {
  afterEach(cleanup);

  it("swaps the theme stylesheet and the class map without losing focus, caret, scroll or typed text", async () => {
    const observed = observe(false, true);
    const first: Restyle = {
      sheet: "@theme { --color-brand: #ff0000; }",
      classes: { tag: "bg-red-500", field: "w-20 bg-brand" },
    };
    const second: Restyle = {
      sheet: "@theme { --color-brand: #0000ff; }",
      classes: { tag: "bg-blue-500", field: "w-20 bg-brand" },
    };
    const result = await mount(restyled(first), {
      tailwind: { theme: "@theme { --color-brand: #ff0000; }" },
    });
    await result.user.keyboard("{Tab}");
    await result.user.type("ab");
    await result.user.keyboard("{ArrowLeft}");
    await result.user.scroll(result.getByText("row00"), 3);
    expect(restyleHeld.text).toBe("ab");
    expect(restyleHeld.scroll?.getScroll()?.offset.row).toBe(3);
    const app = observed.app();
    const focus = app.interaction.snapshot.focusedNodeId;
    const before = observed.snapshot();
    const tag = observed.cell("TAG").background;

    await result.rerender(restyled(second));
    const after = observed.snapshot();
    expect(observed.cell("TAG").background).not.toEqual(tag);
    expect(after.cells).not.toEqual(before.cells);
    expect(after.cursor).toEqual(before.cursor);
    expect(restyleHeld.scroll?.getScroll()?.offset.row).toBe(3);
    expect(result.frame()).toContain("row03");
    expect(app.interaction.snapshot.focusedNodeId).toBe(focus);
    // The caret index survived: the next key lands between "a" and "b".
    await result.user.type("X");
    expect(restyleHeld.text).toBe("aXb");
  });
});

// A rem is two columns: @md is 28rem (56 cells) and the viewport md is 48rem (96 cells); a cell is 8 px wide.
const pane = (cells: number): ReactElement =>
  column(
    h(
      "view",
      { className: `w-[${String(cells * 8)}px]` },
      h(
        "view",
        { className: "@container w-full flex flex-col" },
        label("C", "bg-blue-500 @md:bg-red-500"),
      ),
    ),
    label("V", "bg-blue-500 md:bg-red-500"),
    ...swatches,
  );

describe("container variants inside a pane", () => {
  afterEach(cleanup);

  it.each([
    [55, "B"],
    [56, "R"],
  ] as const)(
    "a %i-cell pane paints the container variant as %s while the viewport variant stays on",
    async (cells, expected) => {
      const observed = observe();
      await mount(pane(cells), { columns: 100, rows: 24 });
      const colors = swatchColors(observed);
      const { R } = colors;
      expect(observed.cell("C").background).toEqual(colors[expected]);
      expect(observed.cell("V").background).toEqual(R);
    },
  );

  it("addresses a named container from inside a nearer one", async () => {
    const observed = observe();
    await mount(
      column(
        h(
          "view",
          { className: "@container/side w-[480px]" },
          h(
            "view",
            { className: "@container w-[160px]" },
            label("N", "bg-blue-500 @md/side:bg-red-500"),
          ),
        ),
        ...swatches,
      ),
    );
    expect(observed.cell("N").background).toEqual(observed.cell("R").background);
  });

  it("reflows when the pane is resized, without any change to the viewport", async () => {
    const observed = observe();
    const result = await mount(pane(20), { columns: 100 });
    const { R, B } = swatchColors(observed);
    expect(observed.cell("C").background).toEqual(B);
    await result.rerender(pane(64));
    expect(observed.cell("C").background).toEqual(R);
    await result.rerender(pane(20));
    expect(observed.cell("C").background).toEqual(B);
  });
});

const channels = (color: VirtualCell["background"]): number[] => {
  const match = typeof color === "string" ? /^rgb\((\d+),(\d+),(\d+)\)$/u.exec(color) : null;
  if (match === null) throw new Error(`expected a truecolor cell, got ${String(color)}`);
  return match.slice(1).map(Number);
};

describe("alpha-modified token colours", () => {
  afterEach(cleanup);

  it.each(["bg-brand/50", "bg-brand/50 text-brand/50", "bg-brand/50 ring-brand/50"])(
    "%s blends the provider's token, not the compiled default, and follows a theme switch",
    async (className) => {
      const observed = observe(false, true);
      const tree = (color: string): ReactElement =>
        h(ThemeProvider, { theme: { "--color-brand": color } }, label("M", className));
      const result = await mount(tree("#0000ff"), {
        tailwind: { theme: "@theme { --color-brand: #ff0000; }" },
      });
      const [red = 0, , blue = 0] = channels(observed.cell("M").background);
      expect(blue).toBeGreaterThan(red);
      await result.rerender(tree("#00ff00"));
      const [, green = 0, blueAfter = 0] = channels(observed.cell("M").background);
      expect(green).toBeGreaterThan(blueAfter);
    },
  );
});
