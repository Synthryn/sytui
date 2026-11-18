import { createElement as h } from "react";
import { describe, expect, it } from "vitest";
import { Label } from "../../src/components/label/label.ts";
import { Meter } from "../../src/components/meter/index.ts";
import doc from "../../../../showcase/src/docs/meter/meter.doc.tsx";
import { defineLeafCells } from "./matrix.ts";
import { mount } from "./support.ts";

const node = (view: Awaited<ReturnType<typeof mount>>) =>
  view.accessibility().nodes.find((entry) => entry.role === "meter");

describe("Meter", () => {
  defineLeafCells({
    doc,
    docFile: new URL("../../../../showcase/src/docs/meter/meter.doc.tsx", import.meta.url).pathname,
    // Stacked so the value text is a run of its own (a row's equally styled cells form one run).
    element: h(Meter, { "aria-label": "M", value: 50, locale: "en-US", className: "flex-col" }),
    text: "50%",
    token: "primary",
    themeLabel: "█",
    long: h(Meter, { "aria-label": "M", value: 50, barWidth: 200 }),
  });

  it("publishes role, name and the value text", async () => {
    const view = await mount(h(Meter, { "aria-label": "Disk", value: 72, locale: "en-US" }));
    expect(view.getByRole("meter", { name: "Disk" })).toBeDefined();
    expect(node(view)?.value).toBe("72%");
  });

  it("maps a custom range to a percentage and formats the value itself for non-percent styles", async () => {
    let percentage: number | undefined;
    const view = await mount(
      h(Meter, {
        "aria-label": "Temp",
        value: 15,
        minValue: -10,
        maxValue: 40,
        formatOptions: { style: "unit", unit: "celsius" },
        locale: "en-US",
        className: (values) => ((percentage = values.percentage), "flex"),
      }),
    );
    expect(percentage).toBe(50);
    expect(node(view)?.value).toBe("15°C");
  });

  it("is named by a rendered Label and takes a valueLabel", async () => {
    const view = await mount(
      h(Meter, {
        value: 3,
        maxValue: 4,
        valueLabel: "3 of 4",
        children: h(Label, null, "Steps"),
      }),
    );
    expect(view.getByRole("meter", { name: "Steps" })).toBeDefined();
    expect(node(view)?.value).toBe("3 of 4");
  });

  it("clamps and survives a degenerate range", async () => {
    const view = await mount(h(Meter, { "aria-label": "D", value: 5, minValue: 3, maxValue: 3 }));
    expect(node(view)?.value).toBe("0%");
  });
});
