import { describe, expect, it } from "vitest";
import { captureFrameText, testRender } from "@sytui/testing";
import {
  ActionBar,
  Chip,
  Column,
  createRoot,
  GlyphIcon,
  Kbd,
  NavList,
  RadioCard,
  safeIconLabel,
  SearchField,
  StatusLine,
  Stepper,
  Steps,
  SwatchGroup,
  Toggle,
} from "@sytui/react";
import type { ReactElement } from "react";
import { SHOWCASE_THEME } from "../src/themes.ts";

const ASCII_ENVIRONMENT = { colorDepth: "monochrome", noColor: true, ascii: true } as const;

function mount(
  element: ReactElement,
  actions: Record<string, () => void> = {},
  styleEnvironment?: typeof ASCII_ENVIRONMENT,
) {
  const root = createRoot({ actions });
  root.render(<Column>{element}</Column>);
  return testRender(root, {
    viewport: { columns: 60, rows: 14 },
    actionRegistry: root.actionRegistry,
    theme: SHOWCASE_THEME,
    ...(styleEnvironment === undefined ? {} : { styleEnvironment }),
  });
}

describe("kit components", () => {
  it("Stepper routes both buttons and disables at its bounds", async () => {
    const seen: string[] = [];
    const r = mount(<Stepper value={28} min={28} max={40} label="width" />, {
      "stepper.increment": () => seen.push("inc"),
      "stepper.decrement": () => seen.push("dec"),
    });
    expect(captureFrameText(r.frame)).toContain("28");
    const dec = r.screen.getByRole("button", { name: "decrease width" });
    const inc = r.screen.getByRole("button", { name: "increase width" });
    await r.user.clickTarget(dec);
    await r.user.clickTarget(inc);
    await r.user.idle();
    // The refused decrement at `min` must not reach its command.
    expect(seen).toEqual(["inc"]);
    r.dispose();
  });

  it("Toggle exposes pressed state and runs its command", async () => {
    let n = 0;
    const r = mount(<Toggle label="Bold" pressed commandId="t.press" />, {
      "t.press": () => n++,
    });
    await r.user.clickTarget(r.screen.getByRole("button", { name: "Bold" }));
    await r.user.idle();
    expect(n).toBe(1);
    r.dispose();
  });

  it("RadioCard is a radio with checked state and part overrides reach the title", () => {
    const r = mount(
      <RadioCard
        label="Midnight"
        description="deep blue"
        selected
        partStyles={{ title: { className: "fg-danger" } }}
      />,
    );
    expect(r.screen.getByRole("radio", { name: "Midnight" })).toBeDefined();
    const frame = captureFrameText(r.frame);
    expect(frame).toContain("◉");
    expect(frame).toContain("deep blue");
    r.dispose();
  });

  it("RadioCard without a description renders as an unchecked radio", () => {
    const r = mount(<RadioCard label="Paper" selected={false} />);
    expect(r.screen.getByRole("radio", { name: "Paper" })).toBeDefined();
    expect(captureFrameText(r.frame)).toContain("Paper");
    r.dispose();
  });

  it("SwatchGroup marks the selected swatch and Kbd renders each key", () => {
    const r = mount(
      <>
        <SwatchGroup
          items={[
            { id: "a", color: "#e8603c", label: "Orange" },
            { id: "b", color: "#8b7cf6", label: "Violet" },
          ]}
          selectedId="b"
          customCommandId="c"
        />
        <Kbd keys={["Ctrl", "K"]} />
      </>,
    );
    const frame = captureFrameText(r.frame);
    expect(frame).toContain("✓");
    expect(frame).toContain("Ctrl");
    expect(r.screen.getByRole("radio", { name: "Violet" })).toBeDefined();
    r.dispose();
  });

  it("safeIconLabel always yields a label the engine Icon accepts", () => {
    expect(safeIconLabel("日本語 caption")).toBe("??? caption");
    expect(safeIconLabel("x".repeat(80))).toHaveLength(32);
    expect(safeIconLabel("  ")).toBe("icon");
    expect(safeIconLabel(undefined, "nav")).toBe("nav");
  });

  it("GlyphIcon renders with hostile labels and an unknown icon, drawing its fallback on cells", () => {
    const r = mount(
      <GlyphIcon name="no-such-icon" fallback="日本語 and more" label={"é".repeat(100)} />,
    );
    // Two cells per row: the fallback is cut to the icon's box, never overflowing.
    const frame = captureFrameText(r.frame);
    expect(frame).toContain("日");
    expect(frame).not.toContain("and");
    r.dispose();
  });

  it("Chip tones and sizes render; the remove button routes its command", async () => {
    let removed = 0;
    const r = mount(
      <>
        <Chip label="alpha" tone="success" size="sm" />
        <Chip
          label="beta"
          tone="danger"
          removeCommandId="chip.remove"
          partStyles={{ label: { className: "bold" } }}
        />
      </>,
      { "chip.remove": () => removed++ },
    );
    const frame = captureFrameText(r.frame);
    expect(frame).toContain("alpha");
    expect(frame).toContain("×");
    await r.user.clickTarget(r.screen.getByRole("button", { name: "Remove beta" }));
    await r.user.idle();
    expect(removed).toBe(1);
    r.dispose();
  });

  it("NavList exposes one selected row, routes per-item commands and marks selection with the glyph", async () => {
    const seen: string[] = [];
    const items = [
      { id: "a", label: "Inbox", icon: "folder", iconFallback: "#", count: 12, commandId: "n.a" },
      { id: "b", label: "Files", commandId: "n.b", badge: <Chip label="new" size="sm" /> },
    ];
    const handlers = { "n.a": () => seen.push("a"), "n.b": () => seen.push("b") };
    const r = mount(<NavList items={items} selectedId="a" />, handlers);
    const frame = captureFrameText(r.frame);
    expect(frame).toContain("▸");
    expect(frame).toContain("12");
    expect(frame).toContain("new");
    await r.user.clickTarget(r.screen.getByRole("button", { name: "Files" }));
    await r.user.idle();
    expect(seen).toEqual(["b"]);
    r.dispose();
    const ascii = mount(<NavList items={items} selectedId="a" />, handlers, ASCII_ENVIRONMENT);
    const asciiFrame = captureFrameText(ascii.frame);
    expect(asciiFrame).not.toContain("▸");
    expect(asciiFrame).toContain(">");
    ascii.dispose();
  });

  it("SearchField is a button with its placeholder and shortcut", async () => {
    let opened = 0;
    const r = mount(
      <SearchField placeholder="Find anything" keys={["Ctrl", "K"]} commandId="s.open" />,
      {
        "s.open": () => opened++,
      },
    );
    const frame = captureFrameText(r.frame);
    expect(frame).toContain("Find anything");
    expect(frame).toContain("Ctrl");
    await r.user.clickTarget(r.screen.getByRole("button", { name: "Find anything" }));
    await r.user.idle();
    expect(opened).toBe(1);
    r.dispose();
  });

  it("ActionBar places the start slot and routes every action", async () => {
    const seen: string[] = [];
    const r = mount(
      <ActionBar
        columns={50}
        start={<>unsaved</>}
        actions={[
          { id: "r", label: "Reset", variant: "ghost", commandId: "a.reset" },
          { id: "s", label: "Save", variant: "primary", commandId: "a.save" },
        ]}
      />,
      { "a.reset": () => seen.push("reset"), "a.save": () => seen.push("save") },
    );
    expect(captureFrameText(r.frame)).toContain("unsaved");
    await r.user.clickTarget(r.screen.getByRole("button", { name: "Save" }));
    await r.user.clickTarget(r.screen.getByRole("button", { name: "Reset" }));
    await r.user.idle();
    expect(seen).toEqual(["save", "reset"]);
    r.dispose();
  });

  it("Steps marks done, current and upcoming steps, and degrades the check on ASCII", () => {
    const steps = [
      { id: "a", label: "Profile" },
      { id: "b", label: "Model" },
      { id: "c", label: "Review" },
    ];
    const r = mount(<Steps steps={steps} current={1} />);
    const frame = captureFrameText(r.frame);
    expect(frame).toContain("✓ Profile");
    expect(frame).toContain("02 Model");
    expect(frame).toContain("03 Review");
    r.dispose();
    const ascii = mount(<Steps steps={steps} current={2} ascii />);
    expect(captureFrameText(ascii.frame)).toContain("x Model");
    ascii.dispose();
  });

  it("StatusLine separates segments with a bullet, skips empty ones and keeps the right side", () => {
    const r = mount(<StatusLine left={["SyPi", "", "model", null]} right={["usage"]} />);
    const frame = captureFrameText(r.frame);
    expect(frame).toContain("SyPi • model");
    expect(frame).toContain("usage");
    r.dispose();
    const narrow = createRoot();
    narrow.render(
      <StatusLine left={["a-very-long-model-name-that-cannot-fit"]} right={["usage"]} />,
    );
    const cramped = testRender(narrow, {
      viewport: { columns: 24, rows: 2 },
      theme: SHOWCASE_THEME,
    });
    // The left side truncates before the right side loses a cell.
    expect(captureFrameText(cramped.frame)).toContain("usage");
    cramped.dispose();
  });

  describe("StatusLine priorities", () => {
    const usage = "Usage unavailable · unsupported peer";
    const line = (columns: number) => (
      <StatusLine
        columns={columns}
        left={["SyP", "Wor", { content: "context 90%", priority: 10, minWidth: 11 }]}
        right={[
          { content: usage, priority: 1 },
          { content: "esc interrupt", priority: 5 },
        ]}
      />
    );
    const frameAt = (columns: number): string => {
      const root = createRoot();
      root.render(line(columns));
      const r = testRender(root, { viewport: { columns, rows: 2 }, theme: SHOWCASE_THEME });
      const text = captureFrameText(r.frame);
      r.dispose();
      return text;
    };

    it("shows everything when it fits", () => {
      const frame = frameAt(80);
      expect(frame).toContain("SyP • Wor • context 90%");
      expect(frame).toContain(`${usage} • esc interrupt`);
    });

    it("truncates the lowest priority with an ellipsis before touching the rest", () => {
      const frame = frameAt(60);
      expect(frame).toContain("SyP • Wor • context 90%");
      expect(frame).toContain("esc interrupt");
      expect(frame).toContain("Usage unavailable…");
      expect(frame).not.toContain(usage);
    });

    it("keeps context 90% and drops the weakest segments when narrow", () => {
      const mid = frameAt(40);
      expect(mid).toContain("context 90%");
      expect(mid).toContain("Usa… • esc");
      const tight = frameAt(20);
      expect(tight).toContain("context 90%");
      expect(tight).not.toContain("Usage");
      expect(tight).not.toContain("Wor");
    });

    it("honours minWidth and shrink: false", () => {
      const root = createRoot();
      root.render(
        <StatusLine
          columns={26}
          left={[{ content: "workspace-name", minWidth: 10 }]}
          right={[{ content: "esc interrupt", shrink: false, priority: 5 }]}
        />,
      );
      const r = testRender(root, { viewport: { columns: 26, rows: 2 }, theme: SHOWCASE_THEME });
      const frame = captureFrameText(r.frame);
      expect(frame).toContain("esc interrupt");
      expect(frame).toContain("workspace…");
      r.dispose();
    });
  });
});
