import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { ColorField } from "../../src/components/color-field/index.ts";
import doc from "../../../../showcase/src/docs/color-field/color-field.doc.tsx";
import type { Color } from "../../src/components/shared/color.ts";
import { Input } from "../../src/components/text-field/index.ts";
import { boxOf } from "./layout-support.ts";
import { mount, unmountAll } from "./support.ts";

const hexText = (color: Color | null): string => (color === null ? "" : color.toString("hex"));
const isNamedGroup = (node: { role: string; name?: string }): boolean =>
  node.role === "group" && (node.name ?? "") !== "";

const clear = "{Backspace}".repeat(12);

const field = (onChange: (color: Color | null) => void) =>
  h(ColorField, { "aria-label": "Accent", defaultValue: "#e5484d", onChange }, h(Input));

const textbox = (view: Awaited<ReturnType<typeof mount>>) =>
  view.accessibility().nodes.find((node) => node.role === "textbox");

describe("ColorField names", () => {
  afterEach(unmountAll);

  it("commits a CSS colour name as its hex on Enter and on blur", async () => {
    const changes: string[] = [];
    const view = await mount(
      h(
        "view",
        null,
        field((color) => changes.push(hexText(color))),
        h("text", null, "x"),
      ),
      { columns: 40, rows: 6 },
    );
    await view.user.keyboard(`{Tab}${clear}Tomato{Enter}`);
    expect(changes).toEqual(["#FF6347"]);
    expect(textbox(view)?.value).toBe("#FF6347");
    await view.user.keyboard(`${clear}rebeccapurple{Enter}`);
    expect(changes.at(-1)).toBe("#663399");
  });

  it("holds a half-typed name apart from the colour and drops it on commit", async () => {
    const changes: string[] = [];
    const view = await mount(
      field((color) => changes.push(hexText(color))),
      {
        columns: 40,
        rows: 4,
      },
    );
    await view.user.keyboard(`{Tab}${clear}gre`);
    expect(textbox(view)?.value).toBe("gre");
    await view.user.keyboard("{Enter}");
    expect(changes).toEqual([]);
    expect(textbox(view)?.value).toBe("#E5484D");
  });

  it("rejects text that is neither hex nor the start of a colour name", async () => {
    const view = await mount(
      field(() => undefined),
      { columns: 40, rows: 4 },
    );
    await view.user.keyboard(`{Tab}${clear}zzq`);
    expect(textbox(view)?.value).toBe("");
  });

  it("the demo shows a swatch of the typed colour beside the field", async () => {
    const view = await mount(h(doc.Demo), { columns: 60, rows: 12 });
    const swatches = () => view.accessibility().nodes.filter(isNamedGroup);
    expect(swatches().map((node) => node.name)).toEqual(["vibrant red"]);
    await view.user.keyboard(`{Tab}${clear}blue{Enter}`);
    expect(textbox(view)?.value).toBe("#0000FF");
    expect(swatches()[0]?.name).toContain("blue");
  });
});

describe("ColorField swatch", () => {
  afterEach(unmountAll);

  it("sits inside the field box, centred on its row", async () => {
    await mount(h(doc.Demo), { columns: 60, rows: 16, painted: true });
    const group = boxOf("group");
    const swatch = boxOf("img");
    expect(swatch.column).toBeGreaterThan(group.column);
    expect(swatch.column + swatch.width).toBeLessThan(group.column + group.width);
    expect(swatch.row).toBeGreaterThanOrEqual(group.row);
    expect(swatch.row + swatch.height).toBeLessThanOrEqual(group.row + group.height);
    expect(swatch.row - group.row).toBe(group.row + group.height - (swatch.row + swatch.height));
  });
});
