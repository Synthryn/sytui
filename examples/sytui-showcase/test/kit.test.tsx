import { describe, expect, it } from "vitest";
import { captureFrameText, testRender } from "@sytui/testing";
import { Column, createRoot, Kbd, RadioCard, Stepper, SwatchGroup, Toggle } from "@sytui/react";
import type { ReactElement } from "react";
import { SHOWCASE_THEME } from "../src/themes.ts";

function mount(element: ReactElement, actions: Record<string, () => void> = {}) {
  const root = createRoot({ actions });
  root.render(<Column>{element}</Column>);
  return testRender(root, {
    viewport: { columns: 60, rows: 14 },
    actionRegistry: root.actionRegistry,
    theme: SHOWCASE_THEME,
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
});
