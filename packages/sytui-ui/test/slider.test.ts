import { describe, expect, it } from "vitest";
import { renderComponent } from "@sytui/testing";
import { createActionRegistry, type UIActionContext } from "@sytui/jsx";
import { nodeForCommand, projectUi } from "./helpers.ts";
import { Slider, normalizeSliderValue } from "../src/index.ts";

describe("@sytui/ui slider", () => {
  it("normalizes values to a bounded deterministic step", () => {
    expect(normalizeSliderValue(-1, 10, 20, 2)).toBe(10);
    expect(normalizeSliderValue(13, 10, 20, 2)).toBe(14);
    expect(normalizeSliderValue(99, 10, 20, 2)).toBe(20);
    expect(normalizeSliderValue(0.3, 0, 1, 0.1)).toBe(0.3);
    expect(normalizeSliderValue(0.4, 0, 0.5, 1)).toBe(0.5);
  });

  it("keeps the thumb and segments inside the track at both ends", () => {
    const minimum = Slider({ value: 0, min: 0, max: 100, columns: 20, width: 6 });
    const minimumTrack = minimum.children[0];
    expect(minimumTrack?.children).toHaveLength(2);
    expect(minimumTrack?.children[0]?.props.style).toMatchObject({
      layout: { width: { kind: "cells", value: 1 } },
    });
    expect(minimumTrack?.children[1]?.props.style).toMatchObject({
      layout: { width: { kind: "cells", value: 5 } },
    });

    const maximum = Slider({ value: 100, min: 0, max: 100, columns: 20, width: 6 });
    const maximumTrack = maximum.children[0];
    expect(maximumTrack?.children).toHaveLength(2);
    expect(maximumTrack?.children[0]?.props.style).toMatchObject({
      layout: { width: { kind: "cells", value: 5 } },
    });
    expect(maximumTrack?.children[1]?.props.style).toMatchObject({
      layout: { width: { kind: "cells", value: 1 } },
    });
  });

  it("keeps a one-cell track safe with long status text", () => {
    const slider = Slider({
      columns: 20,
      width: 1,
      error: "x".repeat(4_096),
    });
    const track = slider.children[0];
    expect(track?.props.style).toMatchObject({ layout: { width: { kind: "cells", value: 1 } } });
    expect(track?.children).toHaveLength(1);
    expect(track?.children[0]?.props.style).toMatchObject({
      layout: { width: { kind: "cells", value: 1 } },
    });
  });

  it("omits default colour classes and paints without dropping caller classes", () => {
    const slider = Slider({
      columns: 20,
      value: 50,
      noColor: true,
      className: "caller-root",
      partStyles: {
        root: { className: "caller-root-part" },
        track: { className: "caller-track" },
        thumb: { className: "caller-thumb" },
      },
    });
    const track = slider.children[0];
    const fill = track?.children[0];
    const thumb = track?.children[1];
    expect(slider.props.className).toContain("caller-root");
    expect(slider.props.className).toContain("caller-root-part");
    expect(slider.props.className).not.toContain("bg-surface");
    expect(slider.props.className).not.toContain("fg-text");
    expect(slider.props.style).not.toHaveProperty("paint");
    expect(track?.props.className).toBe("caller-track");
    expect(track?.props.style).not.toHaveProperty("paint");
    expect(fill?.props.style).not.toHaveProperty("paint");
    expect(thumb?.props.className).toBe("caller-thumb");
    expect(thumb?.props.style).not.toHaveProperty("paint");

    const disabled = Slider({ columns: 20, noColor: true, disabled: true });
    expect(disabled.props.className).not.toContain("fg-muted");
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

  it.each(["fill-drag", "thumb-drag", "track-click", "disabled", "loading"] as const)(
    "routes painted track glyphs without selecting chrome: %s",
    async (journey) => {
      const callbacks: UIActionContext[] = [];
      const action = (context: UIActionContext): void => {
        callbacks.push(context);
      };
      const renderer = renderComponent(
        () =>
          Slider({
            id: 3067,
            label: "Volume",
            value: 50,
            columns: 80,
            disabled: journey === "disabled",
            loading: journey === "loading",
          }),
        {
          viewport: { columns: 80, rows: 24 },
          actions: { "slider.set": action, "slider.drag": action },
        },
      );
      try {
        const glyphPoint = (glyph: string): { column: number; row: number } => {
          const native = renderer.output.native;
          expect(native.acknowledgement.accepted).toBe(true);
          const spans = native.applied.nativeFrame?.spans.filter((span) =>
            span.text.includes(glyph),
          );
          const span = spans?.[0];
          if (span === undefined) throw new Error("slider glyph missing from native frame");
          return { column: span.column + span.text.indexOf(glyph), row: span.row };
        };
        const track = renderer.scene.nodes.find(
          (node) => "label" in node.props && node.props.label === "Volume track",
        );
        const thumb = renderer.scene.nodes.find(
          (node) => "label" in node.props && node.props.label === "Volume thumb",
        );
        if (track === undefined || thumb === undefined) throw new Error("slider owner missing");
        const unavailable = journey === "disabled" || journey === "loading";
        const startGlyph = journey === "thumb-drag" ? "|" : "=";
        const owner = journey === "thumb-drag" ? thumb.id : track.id;
        const phases =
          journey === "track-click"
            ? (["press", "release"] as const)
            : (["press", "move", "move", "release"] as const);
        let captured = false;
        let activated = false;
        for (const [index, phase] of phases.entries()) {
          const glyph =
            index === 0 || journey === "track-click" ? startGlyph : index === 1 ? "|" : "-";
          const before = callbacks.length;
          const result = await renderer.dispatchPointer({
            ...glyphPoint(glyph),
            action: phase,
            button: "primary",
          });
          expect(result.ok).toBe(true);
          if (!result.ok) throw new Error("slider pointer dispatch failed");
          expect(renderer.output.textSelection).toMatchObject({
            hasSelection: false,
            selectedText: "",
          });
          const expectedCommand =
            unavailable || phase === "press"
              ? null
              : journey === "track-click"
                ? "slider.set"
                : "slider.drag";
          expect(callbacks.slice(before)).toMatchObject(
            expectedCommand === null
              ? []
              : [
                  {
                    commandId: expectedCommand,
                    nodeId: owner,
                    inputRoute: "pointer",
                    gesture: journey === "track-click" ? "activate" : "drag",
                    pointer: { phase },
                  },
                ],
          );
          expect(callbacks.length - before).toBe(expectedCommand === null ? 0 : 1);
          captured ||= result.value.pointer?.captured === true;
          activated ||= result.value.pointer?.activated === true;
        }
        expect(captured).toBe(!unavailable && journey !== "track-click");
        expect(activated).toBe(!unavailable && journey === "track-click");
      } finally {
        expect(renderer.dispose()).toMatchObject({ ok: true });
      }
    },
  );
});
