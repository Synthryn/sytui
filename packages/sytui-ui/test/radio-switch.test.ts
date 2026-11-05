import { dispatchPair, projectUi, renderNative } from "./helpers.ts";
import { createActionRegistry, type UIElement } from "@sytui/jsx";
import { describe, expect, it } from "vitest";

import { Radio } from "../src/controls.ts";
import { Switch } from "../src/index.ts";

function renderAtTwenty(element: UIElement): string {
  const result = renderNative(element, {
    sessionGeneration: 1n,
    revision: 1n,
    baseRevision: null,
    viewport: { columns: 20, rows: 4 },
  });
  return result.value.cellFrame.spans.map((span) => span.text).join("");
}

describe("@sytui/ui radio and switch", () => {
  it("exposes a selected radio with equal keyboard and pointer activation", async () => {
    const radio = Radio({ id: "mode-fast", label: "Fast", selected: true });

    expect(radio).toMatchObject({
      props: {
        semantics: {
          role: "radio",
          name: "Fast",
          state: { checked: true, selected: true, disabled: false },
        },
        style: { interaction: { focusable: true, disabled: false } },
        bindings: [
          {
            commandId: "radio.select",
            keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
            pointerRoutes: [{ gesture: "activate", button: "primary" }],
          },
        ],
      },
    });
    expect(radio.children[0]?.props).toMatchObject({ text: "(*) Fast" });

    const registry = createActionRegistry();
    expect(registry.register("radio.select", () => undefined)).toMatchObject({ ok: true });
    const scene = projectUi(radio);
    expect(scene.nodes.find((node) => node.semantics?.name === "Fast")).toMatchObject({
      semantics: { role: "radio", state: { checked: true, disabled: false, selected: true } },
    });
    await dispatchPair(registry, scene, "radio.select", "Enter", "activate", "primary");
  });

  it("keeps a loading radio bounded and exposes its validation state", () => {
    const radio = Radio({
      id: "mode-safe",
      label: "safe\nmode",
      selected: true,
      loading: true,
      error: "unable to apply mode",
      columns: 20,
      bindings: [{ commandId: "mode.select" }],
    });

    expect(radio).toMatchObject({
      props: {
        label: "safe mode",
        semantics: {
          role: "radio",
          name: "safe mode",
          description: "loading; error: unable to apply mode",
          state: { checked: true, selected: true, disabled: true },
        },
        style: {
          layout: { direction: "row", width: { kind: "fraction", weight: 1 } },
          interaction: { focusable: true, disabled: true },
        },
        bindings: [{ commandId: "mode.select", disabled: true }],
      },
    });
    expect(renderAtTwenty(radio)).toBe("(~) safe mode loadin");
  });

  it("keeps a loading switch readable while making custom bindings inert", () => {
    const switchControl = Switch({
      id: "notifications",
      label: "Notifications",
      checked: true,
      loading: true,
      forceCell: true,
      bindings: [
        {
          commandId: "notifications.toggle",
          keyboardRoutes: [{ keys: ["Control+N"] }],
          pointerRoutes: [{ gesture: "activate", button: "primary" }],
        },
      ],
    });

    expect(switchControl).toMatchObject({
      props: {
        semantics: {
          role: "switch",
          name: "Notifications",
          value: "loading",
          description: "loading",
          state: { checked: true, disabled: true },
        },
        style: { interaction: { focusable: true, disabled: true } },
        bindings: [{ commandId: "notifications.toggle", disabled: true }],
      },
    });
    expect(switchControl.children[0]?.props).toMatchObject({
      text: "[loading] Notifications",
    });
    const scene = projectUi(switchControl);
    expect(scene.nodes.find((node) => node.semantics?.name === "Notifications")).toMatchObject({
      semantics: { role: "switch", state: { checked: true, disabled: true } },
    });
  });

  it("clips switch validation text to the requested terminal width", () => {
    const switchControl = Switch({
      id: "updates",
      label: "live updates",
      checked: false,
      error: "the subscription could not be refreshed",
      columns: 20,
      forceCell: true,
    });

    expect(switchControl).toMatchObject({
      props: {
        semantics: {
          role: "switch",
          name: "live updates",
          value: "off",
          description: "error: the subscription could not be refreshed",
          state: { checked: false, disabled: false },
        },
        style: {
          layout: { direction: "row", width: { kind: "fraction", weight: 1 } },
        },
      },
    });
    expect(renderAtTwenty(switchControl)).toBe("[off] live updates e");
  });

  it("projects controlled and default state with separate track and thumb parts", async () => {
    const off = Switch({ id: "power-off", label: "Power", columns: 20 });
    const on = Switch({
      id: "power-on",
      label: "Power",
      checked: true,
      columns: 20,
      partStyles: { track: { className: "bold" }, thumb: { className: "fg-accent" } },
    });
    const track = on.children[0];

    expect(off.props).toMatchObject({
      semantics: { role: "switch", value: "off", state: { checked: false, disabled: false } },
    });
    expect(on.props).toMatchObject({
      semantics: { role: "switch", value: "on", state: { checked: true, disabled: false } },
    });
    expect(track).toMatchObject({
      props: {
        id: "power-on:track",
        label: "Power track",
        className: "rounded-full bold",
        style: {
          layout: { direction: "row", width: { kind: "cells", value: 5 } },
          interaction: { disabled: true, focusable: false, pointerEvents: "none" },
        },
      },
    });
    const thumb = track?.children.find((child) => child.props.id === "power-on:thumb");
    expect(thumb).toMatchObject({ props: { className: "rounded-full fg-accent" } });

    const registry = createActionRegistry();
    expect(registry.register("switch.toggle", () => undefined)).toMatchObject({ ok: true });
    await dispatchPair(registry, projectUi(on), "switch.toggle", "Enter", "activate", "primary");
  });

  it("keeps no-colour and forced-cell output explicit while honoring part styles", () => {
    const switchControl = Switch({
      label: "Notifications",
      checked: true,
      noColor: true,
      forceCell: true,
      columns: 20,
      partStyles: {
        root: { className: "bg-surface", style: { layout: { gap: 2 } } },
        label: { className: "underline" },
        track: { className: "bold" },
        thumb: { className: "fg-accent" },
      },
    });

    expect(switchControl.children).toHaveLength(1);
    expect(switchControl.props).toMatchObject({
      className: "row p-0 bold focus:inverse hover:inverse disabled:dim bg-surface",
      style: { layout: { direction: "row", gap: 2 } },
    });
    expect(switchControl.props.className).not.toContain("fg-text");
    expect(switchControl.children[0]?.props).toMatchObject({
      text: "[on] Notifications",
      className: "underline",
    });
  });

  it("keeps the track and thumb static when reduced motion is requested", () => {
    const switchControl = Switch({ label: "Sync", checked: true, reducedMotion: true });

    expect(switchControl.props.semantics).toMatchObject({
      live: "off",
      value: "on",
      state: { checked: true, disabled: false },
    });
    expect(switchControl.children[0]?.props.style).toMatchObject({
      layout: { width: { kind: "cells", value: 5 }, height: { kind: "cells", value: 1 } },
    });
  });
});
