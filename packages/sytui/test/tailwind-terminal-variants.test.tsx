import { createElement as h, type ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { render } from "../src/testing.ts";

const indented = (mounted: Awaited<ReturnType<typeof render>>): boolean =>
  (
    mounted
      .frame()
      .split("\n")
      .find((row) => row.includes("P")) ?? ""
  ).indexOf("P") > 0;
const probe = (variant: string, props: Record<string, unknown> = {}): ReactElement =>
  h("view", { className: `${variant}:pl-8`, ...props }, h("text", null, "P"));

async function active(
  tree: ReactElement,
  size: { columns: number; rows: number } = { columns: 40, rows: 6 },
): Promise<boolean> {
  const mounted = await render(tree, size);
  const result = indented(mounted);
  await mounted.unmount();
  return result;
}

const checkedCard = (checked: boolean): ReactElement =>
  h("view", { className: "has-[:checked]:pl-8" }, h("text", null, "P"), h("view", { checked }));

describe("terminal user agent variants", () => {
  it("min-[60ch] activates at exactly 60 columns", async () => {
    expect(await active(probe("min-[60ch]"), { columns: 59, rows: 6 })).toBe(false);
    expect(await active(probe("min-[60ch]"), { columns: 60, rows: 6 })).toBe(true);
    expect(await active(probe("max-[60ch]"), { columns: 59, rows: 6 })).toBe(true);
    expect(await active(probe("max-[60ch]"), { columns: 60, rows: 6 })).toBe(false);
  });

  it("portrait and landscape follow the viewport orientation", async () => {
    expect(await active(probe("portrait"), { columns: 20, rows: 24 })).toBe(true);
    expect(await active(probe("landscape"), { columns: 20, rows: 24 })).toBe(false);
    expect(await active(probe("portrait"), { columns: 80, rows: 24 })).toBe(false);
    expect(await active(probe("landscape"), { columns: 80, rows: 24 })).toBe(true);
  });

  it("supports-[...] is decided by the supported-property catalogue", async () => {
    expect(await active(probe("supports-[display:grid]"))).toBe(true);
    expect(await active(probe("supports-[display:nope]"))).toBe(false);
    expect(await active(probe("supports-[no-such-property:1]"))).toBe(false);
    expect(
      await active(
        probe("supports-[display:grid]", { className: "not-supports-[display:grid]:pl-8" }),
      ),
    ).toBe(false);
  });

  it("ltr: and rtl: follow the nearest dir attribute, ltr by default", async () => {
    expect(await active(probe("ltr"))).toBe(true);
    expect(await active(probe("rtl"))).toBe(false);
    const inside = (dir: string, variant: string): ReactElement =>
      h("view", { dir }, h("view", null, probe(variant)));
    expect(await active(inside("rtl", "rtl"))).toBe(true);
    expect(await active(inside("rtl", "ltr"))).toBe(false);
    const nested = h("view", { dir: "rtl" }, h("view", { dir: "ltr" }, probe("ltr")));
    expect(await active(nested)).toBe(true);
  });

  it("has-[:checked] holds while a descendant is checked, and tracks it", async () => {
    expect(await active(checkedCard(false))).toBe(false);
    expect(await active(checkedCard(true))).toBe(true);
  });

  it("contrast-more and forced-colors follow the host; contrast-less never applies", async () => {
    const env = { styleEnvironment: { noColor: true } };
    for (const [variant, expected] of [
      ["contrast-more", true],
      ["forced-colors", true],
      ["contrast-less", false],
      ["not-forced-colors", false],
    ] as const) {
      const mounted = await render(probe(variant), { columns: 40, rows: 6, ...env });
      expect(indented(mounted), variant).toBe(expected);
      await mounted.unmount();
    }
  });
});
