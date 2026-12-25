import { createElement as h, type ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { render } from "../src/testing.ts";

const probe = (variant: string): ReactElement =>
  h("view", { className: `${variant}:pl-8` }, h("text", null, "P"));
const indented = (mounted: Awaited<ReturnType<typeof render>>): boolean =>
  (
    mounted
      .frame()
      .split("\n")
      .find((row) => row.includes("P")) ?? ""
  ).indexOf("P") > 0;

describe("terminal media features", () => {
  it.each([
    ["forced-colors", { noColor: true }, { contrast: "more" as const }],
    ["contrast-more", { contrast: "more" as const }, { noColor: true }],
    ["contrast-less", { contrast: "less" as const }, { contrast: "more" as const }],
    ["dark", { colorScheme: "dark" as const }, { colorScheme: "light" as const }],
    ["motion-reduce", { reducedMotion: true }, { reducedMotion: false }],
  ])("%s follows the host style environment", async (variant, on, off) => {
    const enabled = await render(probe(variant), { columns: 40, rows: 6, styleEnvironment: on });
    expect(indented(enabled)).toBe(true);
    await enabled.unmount();
    const disabled = await render(probe(variant), {
      columns: 40,
      rows: 6,
      styleEnvironment: off,
    });
    expect(indented(disabled)).toBe(false);
    await disabled.unmount();
  });

  it("pointer variants follow mouse reporting; a terminal has no coarse pointer", async () => {
    for (const [variant, mouse, active] of [
      ["pointer-fine", true, true],
      ["any-pointer-fine", true, true],
      ["pointer-none", true, false],
      ["pointer-coarse", true, false],
      ["any-pointer-coarse", true, false],
    ] as const) {
      const mounted = await render(probe(variant), {
        columns: 40,
        rows: 6,
        styleEnvironment: { mouse },
      });
      expect(indented(mounted), `${variant} mouse=${String(mouse)}`).toBe(active);
      await mounted.unmount();
    }
  });

  it("motion-safe is the default; print never applies", async () => {
    const safe = await render(probe("motion-safe"), { columns: 40, rows: 6 });
    expect(indented(safe)).toBe(true);
    await safe.unmount();
    const reduced = await render(probe("motion-safe"), {
      columns: 40,
      rows: 6,
      styleEnvironment: { reducedMotion: true },
    });
    expect(indented(reduced)).toBe(false);
    await reduced.unmount();
    const printed = await render(probe("print"), { columns: 40, rows: 6 });
    expect(indented(printed)).toBe(false);
    await printed.unmount();
  });

  it("orientation compares viewport pixels with the default 1:2 cell", async () => {
    const wide = await render(probe("portrait"), { columns: 80, rows: 24 });
    expect(indented(wide)).toBe(false);
    await wide.user.resize(40, 24);
    expect(indented(wide)).toBe(true);
    await wide.user.resize(48, 24);
    expect(indented(wide)).toBe(false);
    await wide.unmount();
  });
});
