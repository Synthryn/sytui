import { createElement as h, type ReactElement, type Ref } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  readNativeComputedStyle,
  type NativeComputedStyle,
  type NativeComputedStyleValue,
} from "../src/host/native-computed-style.ts";
import type * as Native from "../src/host/native.ts";
import type { NativeSessionHandle } from "../src/host/native-public-types.ts";
import { ThemeProvider } from "../src/index.ts";
import type { DirectHandle, DirectRect } from "../src/react/index.ts";
import { instanceOfHandle } from "../src/react/direct/public-instance.ts";
import { render, type RenderResult } from "../src/testing.ts";
import { createVirtualScreen, type VirtualCell } from "../src/testing-virtual-screen.ts";
import { captureTestOutput } from "./support/spies.ts";

const sessions: NativeSessionHandle[] = [];

vi.mock("../src/host/native.ts", async (original) => {
  const native = await original<typeof Native>();
  return {
    ...native,
    createNativeSession: (...args: Parameters<typeof native.createNativeSession>) => {
      const session = native.createNativeSession(...args);
      sessions.push(session);
      return session;
    },
  };
});

const COLUMNS = 40;
const ROWS = 12;

interface Scene {
  readonly result: RenderResult;
  /** What the engine says of the probe now. */
  readonly style: () => NativeComputedStyle;
  /** Where the last frame put the probe. */
  readonly rect: () => DirectRect;
  /** The cell the terminal shows at the probe's first cell. */
  readonly painted: () => VirtualCell;
}

let mounted: RenderResult | null = null;

/** Mounts `scene` around a probe in true colour and reads the probe back from the live session. */
async function open(scene: (probe: Ref<DirectHandle>) => ReactElement): Promise<Scene> {
  const captured = captureTestOutput();
  const screen = createVirtualScreen(COLUMNS, ROWS);
  const probe: { current: DirectHandle | null } = { current: null };
  const result = await render(scene(probe), {
    columns: COLUMNS,
    rows: ROWS,
    styleEnvironment: { colorDepth: "truecolor" },
  });
  mounted = result;
  const rect = (): DirectRect => {
    const box = probe.current?.getRect() ?? null;
    if (box === null) throw new Error("the probe has no box");
    return box;
  };
  return {
    result,
    rect,
    style: () => {
      const session = sessions.at(-1);
      const node = probe.current === null ? undefined : instanceOfHandle(probe.current)?.handle;
      if (session === undefined || node === undefined) throw new Error("the probe is not mounted");
      const style = readNativeComputedStyle(session, {
        session: String(node.session),
        node: String(node.node),
        generation: String(node.generation),
      });
      if (style === null) throw new Error("the session reads no computed style");
      return style;
    },
    painted: () => {
      screen.apply(new TextEncoder().encode(captured.take()));
      const { row, column } = rect();
      const cell = screen.snapshot().cells[row]?.[column];
      if (cell === undefined) throw new Error("the probe is not on the screen");
      return cell;
    },
  };
}

const color = (value: string): NativeComputedStyleValue => ({ kind: "color", color: value });
const keyword = (value: string): NativeComputedStyleValue => ({ kind: "keyword", keyword: value });
const number = (value: number): NativeComputedStyleValue => ({ kind: "number", number: value });
/** Lengths along the columns and the rows of a cell of 8 by 16 CSS pixels. */
const across = (cells: number): NativeComputedStyleValue => ({
  kind: "length",
  cells,
  pixels: cells * 8,
});
const down = (cells: number): NativeComputedStyleValue => ({
  kind: "length",
  cells,
  pixels: cells * 16,
});

/** `#rrggbb` as the virtual screen names a painted colour. */
function shown(style: NativeComputedStyle, property: string): string {
  const value = style[property];
  if (value?.kind !== "color") throw new Error(`${property} is no colour`);
  const channels = [1, 3, 5].map((at) => Number.parseInt(value.color.slice(at, at + 2), 16));
  return `rgb(${channels.join(",")})`;
}

const box = (className: string, ...children: readonly ReactElement[]): ReactElement =>
  h("view", { className }, ...children);

describe("computed styles of a live session", () => {
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
    sessions.length = 0;
    vi.restoreAllMocks();
  });

  it("tells a variable by the theme scope the node stands in", async () => {
    const scene = await open((probe) =>
      h(
        ThemeProvider,
        { theme: { "--color-focus": "#112233" } },
        h(
          ThemeProvider,
          { theme: { "--color-focus": "#123456" } },
          h("text", { ref: probe, className: "bg-[var(--color-focus)]" }, "x"),
        ),
      ),
    );
    const style = scene.style();
    expect(style["background-color"]).toEqual(color("#123456"));
    expect(scene.painted().background).toBe(shown(style, "background-color"));
  });

  it("tells calc() and percentages as the length they came to", async () => {
    const scene = await open((probe) =>
      box(
        "flex flex-col w-[240px] h-[160px]",
        h("view", {
          ref: probe,
          className:
            "w-[calc(50%-24px)] h-1/2 min-w-[10%] max-w-full pl-[10%] border-t ml-[calc(10%+8px)]",
        }),
      ),
    );
    const style = scene.style();
    const { width, height } = scene.rect();
    expect([width, height]).toEqual([12, 5]);
    expect(style).toMatchObject({
      width: across(width),
      height: down(height),
      "min-width": across(3),
      "max-width": across(30),
      "padding-left": across(3),
      "margin-left": across(4),
      "margin-top": down(0),
      "max-height": keyword("none"),
      "border-top-width": down(1),
      "border-left-width": across(0),
      left: keyword("auto"),
    });
  });

  it("tells the insets of an absolute box by its containing block", async () => {
    const scene = await open((probe) =>
      box(
        "relative w-[240px] h-[160px] px-[16px]",
        box("flex", h("view", { ref: probe, className: "absolute left-[20%] top-[10%] w-[16px]" })),
      ),
    );
    const { column, row } = scene.rect();
    expect(scene.style()).toMatchObject({
      position: keyword("absolute"),
      left: across(column),
      top: down(row),
      right: keyword("auto"),
    });
  });

  it("tells an inherited colour", async () => {
    const scene = await open((probe) =>
      box("text-[#abcdef] font-bold underline", box("flex", h("text", { ref: probe }, "x"))),
    );
    const style = scene.style();
    const painted = scene.painted();
    expect(style.color).toEqual(color("#abcdef"));
    expect(painted.foreground).toBe(shown(style, "color"));
    expect([painted.bold, painted.underline]).toEqual([true, true]);
    expect(style).toMatchObject({
      "font-weight": number(700),
      "text-decoration-line": keyword("underline"),
      "background-color": color("#00000000"),
    });
  });

  it("follows hover on and off", async () => {
    const scene = await open((probe) =>
      box(
        "flex flex-col",
        h(
          "view",
          { ref: probe, className: "bg-[#102030] hover:bg-[#405060]", onPress: () => undefined },
          h("text", {}, "over"),
        ),
        h("text", {}, "away"),
      ),
    );
    const { user } = scene.result;
    for (const [target, expected] of [
      ["away", "#102030"],
      ["over", "#405060"],
      ["away", "#102030"],
    ] as const) {
      await user.hover(scene.result.getByText(target));
      const style = scene.style();
      expect(style["background-color"]).toEqual(color(expected));
      expect(scene.painted().background).toBe(shown(style, "background-color"));
    }
  });

  it("tells color-mix() as the colour it came to", async () => {
    const scene = await open((probe) =>
      h("text", { ref: probe, className: "bg-[color-mix(in_srgb,#ff0000,#0000ff)]" }, "x"),
    );
    const style = scene.style();
    expect(style["background-color"]).toEqual(color("#800080"));
    expect(scene.painted().background).toBe(shown(style, "background-color"));
  });

  it("tells opacity beside the colour before blending", async () => {
    const scene = await open((probe) =>
      box(
        "bg-[#000000] w-[80px] h-[32px]",
        h("view", { ref: probe, className: "bg-[#ffffff] opacity-50 w-[16px] h-[16px]" }),
      ),
    );
    const style = scene.style();
    expect(style).toMatchObject({ opacity: number(0.5), "background-color": color("#ffffff") });
    expect(scene.painted().background).toBe("rgb(128,128,128)");
  });

  it("tells the columns of a grid, and no parts where they are not plain", async () => {
    const plain = await open((probe) =>
      h(
        "view",
        {
          ref: probe,
          className: "grid grid-cols-[48px_25%_1fr_auto] gap-x-[8px] w-[320px]",
        },
        h("text", {}, "a"),
      ),
    );
    expect(plain.style()).toMatchObject({
      display: keyword("grid"),
      "column-gap": across(1),
      "grid-template-columns": {
        kind: "list",
        items: [across(6), across(10), keyword("1fr"), keyword("auto")],
      },
    });
    await plain.result.unmount();
    const ranged = await open((probe) =>
      h("view", { ref: probe, className: "grid grid-cols-[minmax(48px,1fr)_16px]" }),
    );
    expect(ranged.style()["grid-template-columns"]).toEqual({ kind: "list", items: [] });
  });

  it("reads a button that is clipped away", async () => {
    const scene = await open((probe) =>
      box(
        "flex flex-col overflow-hidden w-[160px] h-[16px]",
        // Takes the first focus, which would scroll the probe into view.
        h("button", { className: "h-[32px] shrink-0", onPress: () => undefined }),
        h(
          "button",
          {
            ref: probe,
            className: "flex shrink-0 w-[80px] px-[8px] bg-[#334455] z-10 justify-center",
            onPress: () => undefined,
          },
          h("text", {}, "gone"),
        ),
      ),
    );
    expect(scene.result.queryByText("gone")).toBeNull();
    expect(scene.style()).toMatchObject({
      width: across(10),
      "padding-left": across(1),
      "background-color": color("#334455"),
      "z-index": number(10),
      "justify-content": keyword("center"),
      "flex-shrink": number(0),
      visibility: keyword("visible"),
    });
  });

  it("tells where a running transition stands", async () => {
    const scene = await open((probe) =>
      h(
        "view",
        {
          ref: probe,
          className:
            "w-[80px] h-[32px] bg-[#000000] hover:bg-[#ffffff] transition-colors duration-200 ease-linear",
          onPress: () => undefined,
        },
        h("text", {}, "x"),
      ),
    );
    const { user } = scene.result;
    await user.pointer({ column: 1, row: 1, action: "move" });
    await user.advanceTime(100);
    const middle = scene.style();
    expect(middle["background-color"]).not.toEqual(color("#000000"));
    expect(middle["background-color"]).not.toEqual(color("#ffffff"));
    expect(scene.painted().background).toBe(shown(middle, "background-color"));
    await user.advanceTime(100);
    expect(scene.style()["background-color"]).toEqual(color("#ffffff"));
  });
});
