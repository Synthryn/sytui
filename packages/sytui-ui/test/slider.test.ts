import { describe, expect, it } from "vitest";
import { createActionRegistry } from "@sytui/jsx";
import { nodeForCommand, projectUi } from "./helpers.ts";
import { Slider, normalizeSliderValue } from "../src/index.ts";

describe("@sytui/ui slider", () => {
  it("normalizes values to a bounded deterministic step", () => {
    expect(normalizeSliderValue(-1, 10, 20, 2)).toBe(10);
    expect(normalizeSliderValue(13, 10, 20, 2)).toBe(14);
    expect(normalizeSliderValue(99, 10, 20, 2)).toBe(20);
    expect(normalizeSliderValue(0.3, 0, 1, 0.1)).toBe(0.3);
  });

  it("publishes keyboard and pointer commands with accessible value", async () => {
    const slider = Slider({
      id: "volume",
      label: "Volume",
      value: 37,
      min: 0,
      max: 100,
      step: 5,
      columns: 20,
      noColor: true,
      partStyles: {
        track: { className: "bg-surface" },
        fill: { className: "bold" },
        thumb: { className: "underline" },
        value: { className: "fg-accent" },
      },
    });
    expect(slider.props).toMatchObject({
      semantics: {
        role: "region",
        name: "Volume",
        value: "35",
        state: { disabled: false },
      },
      style: { layout: { direction: "row" }, interaction: { disabled: false, focusable: true } },
      bindings: [
        {
          commandId: "slider.decrease",
          keyboardRoutes: [{ keys: ["ArrowLeft"] }, { keys: ["ArrowDown"] }],
        },
        {
          commandId: "slider.increase",
          keyboardRoutes: [{ keys: ["ArrowRight"] }, { keys: ["ArrowUp"] }],
        },
        { commandId: "slider.min", keyboardRoutes: [{ keys: ["Home"] }] },
        { commandId: "slider.max", keyboardRoutes: [{ keys: ["End"] }] },
      ],
    });
    expect(slider.props.className).toContain("bold");
    const track = slider.children[0];
    expect(track?.props.className).toContain("bg-surface");
    expect(track?.children[0]?.props.className).toContain("bold");
    expect(track?.children[1]?.props.className).toContain("underline");
    expect(slider.children[1]?.props.className).toBe("fg-accent");

    const scene = projectUi(slider);
    const registry = createActionRegistry();
    for (const command of [
      "slider.decrease",
      "slider.increase",
      "slider.min",
      "slider.max",
      "slider.set",
      "slider.drag",
    ]) {
      expect(registry.register(command, () => undefined)).toMatchObject({ ok: true });
    }
    const root = nodeForCommand(scene, "slider.decrease");
    await expect(
      registry.dispatch(scene, root.id, { kind: "keyboard", key: "ArrowLeft" }),
    ).resolves.toMatchObject({ ok: true, value: { commandId: "slider.decrease" } });
    await expect(
      registry.dispatch(scene, nodeForCommand(scene, "slider.set").id, {
        kind: "pointer",
        gesture: "activate",
        button: "primary",
      }),
    ).resolves.toMatchObject({ ok: true, value: { commandId: "slider.set" } });
    await expect(
      registry.dispatch(scene, nodeForCommand(scene, "slider.drag").id, {
        kind: "pointer",
        gesture: "drag",
        button: "primary",
      }),
    ).resolves.toMatchObject({ ok: true, value: { commandId: "slider.drag" } });
  });

  it("disables all commands while loading and remains bounded at narrow widths", () => {
    const slider = Slider({
      label: "Brightness",
      value: Number.NaN,
      min: 10,
      max: 20,
      loading: true,
      error: "unavailable",
      columns: 20,
    });
    expect(slider.props).toMatchObject({
      semantics: { value: "10", description: "10 of 10–20; loading; error: unavailable" },
      style: { interaction: { disabled: true } },
      bindings: [
        { commandId: "slider.decrease", disabled: true },
        { commandId: "slider.increase", disabled: true },
        { commandId: "slider.min", disabled: true },
        { commandId: "slider.max", disabled: true },
      ],
    });
  });
});
