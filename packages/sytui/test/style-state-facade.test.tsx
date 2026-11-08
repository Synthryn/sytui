import { DEFAULT_THEME } from "@sytui/core";
import type { SytuiTheme as StyleTheme } from "../src/public-types-style.ts";
import type { ComponentTestRendererOptions } from "@sytui/testing";
import type { TerminalAppRenderContext } from "@sytui/host-node";
import { cx } from "@sytui/jsx";
import { describe, expect, it } from "vitest";

import {
  createSytuiRenderRoot,
  projectSytuiCellFrame,
  type SytuiInteractionReceipt,
} from "../src/index.ts";
import type { SytuiRenderOutput } from "../src/facade-types.ts";
import type { SytuiCellFrame } from "../src/public-types.ts";
import { requireNativeFrame } from "./native-render-evidence.ts";

function nativeStyles(
  output: SytuiRenderOutput,
  options?: ComponentTestRendererOptions,
): SytuiCellFrame["styles"] {
  return requireNativeFrame(output, options).styles;
}

function nativeRootFor(output: SytuiRenderOutput): NonNullable<SytuiRenderOutput["nativeRoot"]> {
  if (output.nativeRoot === undefined) throw new Error("render output omitted the native root");
  return output.nativeRoot;
}

const theme: StyleTheme = {
  ...DEFAULT_THEME,
  id: "public-style-state",
  recipes: {
    "focus-child": {
      base: { paint: { foreground: "white" } },
      variants: [
        { when: { state: { focus: true } }, style: { paint: { foreground: "red" } } },
        { when: { state: { active: true } }, style: { paint: { foreground: "yellow" } } },
      ],
    },
    "focus-parent": {
      base: { paint: { background: "black" } },
      variants: [
        { when: { state: { focusWithin: true } }, style: { paint: { background: "blue" } } },
      ],
    },
    stateful: {
      base: { paint: { foreground: "white", background: "black" } },
      variants: [
        { when: { state: { selected: true } }, style: { paint: { foreground: "green" } } },
        { when: { state: { active: true } }, style: { paint: { foreground: "yellow" } } },
        { when: { state: { disabled: true } }, style: { paint: { foreground: "magenta" } } },
      ],
    },
    "hover-child": {
      base: { paint: { foreground: "white" } },
      variants: [{ when: { state: { hover: true } }, style: { paint: { foreground: "red" } } }],
    },
  },
};

const baseContext: TerminalAppRenderContext = {
  events: [],
  interaction: {
    focusedNodeId: null,
    terminalFocused: true,
    viewport: { columns: 32, rows: 4 },
  },
  previousFrame: null,
  reason: "initial",
};

const element = (
  <view id={1n} style={{ recipe: "focus-parent" }}>
    <text
      id={2n}
      text="focused"
      semantics={{ role: "button" }}
      style={{ recipe: "focus-child", interaction: { focusable: true } }}
    />
    <text
      id={4n}
      text="selected"
      semantics={{ role: "button", state: { selected: true } }}
      style={{ recipe: "stateful" }}
    />
    <text id={3n} text="disabled" style={{ recipe: "stateful", interaction: { disabled: true } }} />
  </view>
);

const utilityElement = (
  <view
    id={10n}
    className={cx("bg-surface", "focus-within:bg-focus")}
    semantics={{ role: "region" }}
  >
    <text
      id={11n}
      text="focused"
      className={cx("fg-text", "focus:fg-danger")}
      style={{ interaction: { focusable: true } }}
    />
    <text
      id={12n}
      text="selected"
      className={cx("fg-text", "selected:fg-success", "active:fg-warning")}
      semantics={{ role: "button", state: { selected: true } }}
    />
    <text
      id={13n}
      text="disabled"
      className={cx("fg-text", "disabled:fg-muted")}
      semantics={{ role: "button", state: { disabled: true } }}
    />
  </view>
);

const utilityElementWithoutSelection = (
  <view
    id={10n}
    className={cx("bg-surface", "focus-within:bg-focus")}
    semantics={{ role: "region" }}
  >
    <text
      id={11n}
      text="focused"
      className={cx("fg-text", "focus:fg-danger")}
      style={{ interaction: { focusable: true } }}
    />
    <text
      id={12n}
      text="selected"
      className={cx("fg-text", "selected:fg-success", "active:fg-warning")}
      semantics={{ role: "button" }}
    />
    <text id={13n} text="disabled" className={cx("fg-text", "disabled:fg-muted")} />
  </view>
);

const hoverElement = (
  <text
    id={21n}
    text="hovered"
    semantics={{ role: "button" }}
    style={{ recipe: "hover-child", interaction: { focusable: true } }}
  />
);

const hoverUtilityElement = (
  <view id={30n} semantics={{ role: "region" }}>
    <text id={31n} text="first" className={cx("fg-text", "hover:fg-danger")} />
    <text id={32n} text="second" className={cx("fg-text", "hover:fg-success")} />
  </view>
);

const opacityStateElement = (
  <view id={40n} className="bg-slate-800">
    <text
      id={41n}
      text="opacity"
      className={cx("text-blue-500", "focus:opacity-40", "hover:opacity-80")}
      semantics={{ role: "button" }}
      style={{ interaction: { focusable: true } }}
    />
  </view>
);

const SLATE_800 = "truecolor:1d293d";
const SLATE_800_CHANNELS = [0x1d, 0x29, 0x3d] as const;

/** `truecolor:rrggbb` composited at `alpha`/255 over slate-800, rounded per channel. */
function fadeOverSlate(color: string, alpha: number): string {
  const channels = SLATE_800_CHANNELS.map((under, index) => {
    const over = Number.parseInt(color.slice(10 + index * 2, 12 + index * 2), 16);
    const value = Math.floor((over * alpha + under * (255 - alpha) + 127) / 255);
    return value.toString(16).padStart(2, "0");
  });
  return `truecolor:${channels.join("")}`;
}

function firstSpanStyle(frame: SytuiCellFrame): SytuiCellFrame["styles"][number] {
  const span = frame.spans[0];
  const style = frame.styles.find((candidate) => candidate.id === span?.styleId);
  if (style === undefined) throw new Error("the first span has no style record");
  expect(frame.spans.map((candidate) => candidate.text).join("")).toContain("opacity");
  return style;
}

function pointerMoveReceipt(ownerId: bigint | null, column: number): SytuiInteractionReceipt {
  return {
    command: null,
    event: {
      action: "move",
      button: "none",
      column,
      delta: 0,
      modifiers: [],
      row: 0,
      routeGeneration: "1",
      type: "mouse",
    },
    handled: true,
    keyboard: null,
    pointer: {
      activated: false,
      cancelled: false,
      captured: false,
      event: null,
      ownerId,
      targetId: ownerId,
    },
    route: "pointer",
    targetId: ownerId,
    terminalFocused: true,
    viewport: { columns: 32, rows: 4 },
  };
}

function focusLossReceipt(): SytuiInteractionReceipt {
  return {
    command: null,
    event: { focused: false, routeGeneration: "1", type: "focus" },
    handled: true,
    keyboard: null,
    pointer: null,
    route: "focus",
    targetId: null,
    terminalFocused: false,
    viewport: { columns: 32, rows: 4 },
  };
}

function resizeReceipt(): SytuiInteractionReceipt {
  return {
    command: null,
    event: { columns: 40, rows: 6, routeGeneration: "1", type: "resize" },
    handled: true,
    keyboard: null,
    pointer: null,
    route: "resize",
    targetId: null,
    terminalFocused: true,
    viewport: { columns: 40, rows: 6 },
  };
}

describe("public style-state projection", () => {
  it("projects utility state variants from the committed public interaction graph", () => {
    const renderRoot = createSytuiRenderRoot();
    const initial = renderRoot(utilityElement, baseContext);
    initial.onCommit?.();

    const focused = renderRoot(utilityElementWithoutSelection, {
      ...baseContext,
      interaction: { ...baseContext.interaction, focusedNodeId: 11n },
    });

    expect(nativeStyles(focused)).toContainEqual(expect.objectContaining({ foreground: "red" }));
    expect(nativeStyles(focused)).toContainEqual(expect.objectContaining({ foreground: "green" }));
    expect(nativeStyles(focused)).toContainEqual(expect.objectContaining({ background: "yellow" }));
    // The last element dropped its disabled authoring, so the committed disabled state it
    // had must not keep it muted (or inert): a control re-enabled by its source is enabled.
    expect(nativeStyles(focused)).not.toContainEqual(
      expect.objectContaining({ foreground: "cyan" }),
    );
  });

  it("projects active class variants from the current pointer receipt", () => {
    const renderRoot = createSytuiRenderRoot();
    const initial = renderRoot(utilityElement, baseContext);
    initial.onCommit?.();

    const active = renderRoot(utilityElementWithoutSelection, {
      ...baseContext,
      events: [
        {
          command: null,
          event: {
            action: "press",
            button: "primary",
            column: 1,
            delta: 0,
            modifiers: [],
            row: 0,
            routeGeneration: "1",
            type: "mouse",
          },
          handled: true,
          keyboard: null,
          pointer: null,
          route: "pointer",
          targetId: 12n,
          terminalFocused: true,
          viewport: { columns: 32, rows: 4 },
        },
      ],
    });

    expect(nativeStyles(active)).toContainEqual(expect.objectContaining({ foreground: "yellow" }));
  });

  it("fades opacity text into its backdrop when its public focus or hover variant becomes active", async () => {
    const renderRoot = createSytuiRenderRoot({ styleEnvironment: { mouse: true } });
    const project = async (output: SytuiRenderOutput, columns: number) =>
      firstSpanStyle(
        await projectSytuiCellFrame(nativeRootFor(output), { viewport: { columns, rows: 4 } }),
      );
    const initial = renderRoot(opacityStateElement, baseContext);
    initial.onCommit?.();
    const inactive = await project(initial, 20);
    expect(inactive.foreground).toMatch(/^truecolor:[0-9a-f]{6}$/u);
    expect(inactive.background).toBe(SLATE_800);

    const focused = renderRoot(opacityStateElement, {
      ...baseContext,
      interaction: { ...baseContext.interaction, focusedNodeId: 41n },
    });
    expect((await project(focused, 20)).foreground).toBe(fadeOverSlate(inactive.foreground, 102));

    const hovered = renderRoot(opacityStateElement, {
      ...baseContext,
      events: [pointerMoveReceipt(41n, 0)],
    });
    expect((await project(hovered, 80)).foreground).toBe(fadeOverSlate(inactive.foreground, 204));
  });

  it("retains state variants when no-color lowering is enabled", () => {
    const renderRoot = createSytuiRenderRoot({ styleEnvironment: { noColor: true } });
    const initial = renderRoot(utilityElement, baseContext);
    initial.onCommit?.();

    const rendered = renderRoot(utilityElementWithoutSelection, {
      ...baseContext,
      interaction: { ...baseContext.interaction, focusedNodeId: 11n },
    });

    expect(nativeStyles(rendered, { styleEnvironment: { noColor: true } })).toContainEqual(
      expect.objectContaining({ background: "default", foreground: "default" }),
    );
    expect(
      nativeStyles(rendered, { styleEnvironment: { noColor: true } }).every(
        (style) => style.background === "default",
      ),
    ).toBe(true);
    expect(
      nativeStyles(rendered, { styleEnvironment: { noColor: true } }).every(
        (style) => style.foreground === "default",
      ),
    ).toBe(true);
  });

  it("applies focus, focus-within, selected, and disabled variants in one render", () => {
    const renderRoot = createSytuiRenderRoot({ theme });
    const rendered = renderRoot(element, {
      ...baseContext,
      interaction: { ...baseContext.interaction, focusedNodeId: 2n },
    });

    expect(nativeStyles(rendered)).toContainEqual(expect.objectContaining({ foreground: "red" }));
    expect(nativeStyles(rendered)).toContainEqual(expect.objectContaining({ background: "blue" }));
    expect(nativeStyles(rendered)).toContainEqual(expect.objectContaining({ foreground: "green" }));
    expect(nativeStyles(rendered)).toContainEqual(
      expect.objectContaining({ foreground: "magenta" }),
    );
  });

  it("only reuses style state after the matching frame commits", () => {
    const renderRoot = createSytuiRenderRoot({ theme });
    const focused = renderRoot(element, {
      ...baseContext,
      interaction: { ...baseContext.interaction, focusedNodeId: 2n },
    });
    const uncommitted = renderRoot(element, baseContext);

    expect(nativeStyles(focused)).toContainEqual(expect.objectContaining({ foreground: "red" }));
    expect(nativeStyles(uncommitted)).not.toContainEqual(
      expect.objectContaining({ foreground: "red" }),
    );

    focused.onCommit?.();
    const committed = renderRoot(element, baseContext);
    expect(nativeStyles(committed)).not.toContainEqual(
      expect.objectContaining({ foreground: "red" }),
    );
  });

  it("does not let an older commit replace newer interaction artifacts", () => {
    const renderRoot = createSytuiRenderRoot();
    const initial = renderRoot(utilityElement, baseContext);
    const replacement = renderRoot(utilityElementWithoutSelection, baseContext);

    replacement.onCommit?.();
    initial.onCommit?.();

    const committed = renderRoot(utilityElementWithoutSelection, baseContext);
    expect(nativeStyles(committed)).not.toContainEqual(
      expect.objectContaining({ foreground: "green" }),
    );
  });

  it("derives an active variant from a committed pointer press", () => {
    const renderRoot = createSytuiRenderRoot({ theme });
    const initial = renderRoot(element, baseContext);
    initial.onCommit?.();

    const active = renderRoot(element, {
      ...baseContext,
      events: [
        {
          command: null,
          event: {
            action: "press",
            button: "primary",
            column: 0,
            delta: 0,
            modifiers: [],
            row: 0,
            routeGeneration: "1",
            type: "mouse",
          },
          handled: true,
          keyboard: null,
          pointer: {
            activated: false,
            cancelled: false,
            captured: false,
            event: null,
            ownerId: 2n,
            targetId: 2n,
          },
          route: "pointer",
          targetId: 2n,
          terminalFocused: true,
          viewport: { columns: 32, rows: 4 },
        },
      ],
    });

    expect(nativeStyles(active)).toContainEqual(expect.objectContaining({ foreground: "yellow" }));
  });

  it("projects and retains the committed pointer hover owner", () => {
    const renderRoot = createSytuiRenderRoot({ theme });
    const initial = renderRoot(hoverElement, baseContext);
    initial.onCommit?.();

    const hover = renderRoot(hoverElement, {
      ...baseContext,
      events: [
        {
          command: null,
          event: {
            action: "move",
            button: "none",
            column: 0,
            delta: 0,
            modifiers: [],
            row: 0,
            routeGeneration: "1",
            type: "mouse",
          },
          handled: true,
          keyboard: null,
          pointer: {
            activated: false,
            cancelled: false,
            captured: false,
            event: null,
            ownerId: 21n,
            targetId: 21n,
          },
          route: "pointer",
          targetId: 21n,
          terminalFocused: true,
          viewport: { columns: 32, rows: 4 },
        },
      ],
    });

    expect(nativeStyles(hover)).toContainEqual(expect.objectContaining({ foreground: "red" }));
    hover.onCommit?.();

    const retained = renderRoot(hoverElement, baseContext);
    expect(nativeStyles(retained)).toContainEqual(expect.objectContaining({ foreground: "red" }));

    const reflow = renderRoot(hoverElement, { ...baseContext, reason: "refresh" });
    expect(nativeStyles(reflow)).not.toContainEqual(expect.objectContaining({ foreground: "red" }));

    const leave = renderRoot(hoverElement, {
      ...baseContext,
      events: [
        {
          command: null,
          event: {
            action: "move",
            button: "none",
            column: 20,
            delta: 0,
            modifiers: [],
            row: 0,
            routeGeneration: "1",
            type: "mouse",
          },
          handled: true,
          keyboard: null,
          pointer: {
            activated: false,
            cancelled: false,
            captured: false,
            event: null,
            ownerId: null,
            targetId: null,
          },
          route: "pointer",
          targetId: null,
          terminalFocused: true,
          viewport: { columns: 32, rows: 4 },
        },
      ],
    });
    expect(nativeStyles(leave)).not.toContainEqual(expect.objectContaining({ foreground: "red" }));
  });

  it("moves public utility hover between owners and clears it on leave, focus loss, and resize", () => {
    const renderRoot = createSytuiRenderRoot({ styleEnvironment: { mouse: true } });
    const initial = renderRoot(hoverUtilityElement, baseContext);
    initial.onCommit?.();

    const entered = renderRoot(hoverUtilityElement, {
      ...baseContext,
      events: [pointerMoveReceipt(31n, 0)],
    });
    expect(nativeStyles(entered)).toContainEqual(expect.objectContaining({ foreground: "red" }));
    expect(nativeStyles(entered)).not.toContainEqual(
      expect.objectContaining({ foreground: "green" }),
    );
    entered.onCommit?.();

    const moved = renderRoot(hoverUtilityElement, {
      ...baseContext,
      events: [pointerMoveReceipt(32n, 1)],
    });
    expect(nativeStyles(moved)).toContainEqual(expect.objectContaining({ foreground: "green" }));
    expect(nativeStyles(moved)).not.toContainEqual(expect.objectContaining({ foreground: "red" }));
    moved.onCommit?.();

    const left = renderRoot(hoverUtilityElement, {
      ...baseContext,
      events: [pointerMoveReceipt(null, 20)],
    });
    expect(nativeStyles(left)).not.toContainEqual(expect.objectContaining({ foreground: "green" }));
    left.onCommit?.();

    const reentered = renderRoot(hoverUtilityElement, {
      ...baseContext,
      events: [pointerMoveReceipt(31n, 0)],
    });
    expect(nativeStyles(reentered)).toContainEqual(expect.objectContaining({ foreground: "red" }));
    reentered.onCommit?.();

    const unfocused = renderRoot(hoverUtilityElement, {
      ...baseContext,
      interaction: { ...baseContext.interaction, terminalFocused: false },
      events: [focusLossReceipt()],
    });
    expect(nativeStyles(unfocused)).not.toContainEqual(
      expect.objectContaining({ foreground: "red" }),
    );
    unfocused.onCommit?.();

    const focusedAgain = renderRoot(hoverUtilityElement, {
      ...baseContext,
      events: [pointerMoveReceipt(31n, 0)],
    });
    expect(nativeStyles(focusedAgain)).toContainEqual(
      expect.objectContaining({ foreground: "red" }),
    );
    focusedAgain.onCommit?.();

    const resized = renderRoot(hoverUtilityElement, {
      ...baseContext,
      interaction: {
        ...baseContext.interaction,
        viewport: { columns: 40, rows: 6 },
      },
      events: [resizeReceipt()],
    });
    expect(nativeStyles(resized)).not.toContainEqual(
      expect.objectContaining({ foreground: "red" }),
    );
  });

  it("keeps public utility hover inactive without mouse capability", () => {
    const renderRoot = createSytuiRenderRoot({ styleEnvironment: { mouse: false } });
    const initial = renderRoot(hoverUtilityElement, baseContext);
    initial.onCommit?.();

    const hovered = renderRoot(hoverUtilityElement, {
      ...baseContext,
      events: [pointerMoveReceipt(31n, 0)],
    });

    expect(nativeStyles(hovered)).not.toContainEqual(
      expect.objectContaining({ foreground: "red" }),
    );
    expect(nativeStyles(hovered)).not.toContainEqual(
      expect.objectContaining({ foreground: "green" }),
    );
  });
});
