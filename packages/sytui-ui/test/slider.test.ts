import { describe, expect, it } from "vitest";
import { renderComponent } from "@sytui/testing";
import { createActionRegistry, type UIActionContext } from "@sytui/jsx";
import { nodeForCommand, projectUi } from "./helpers.ts";
import { Slider, normalizeSliderValue } from "../src/index.ts";

type SliderRenderer = ReturnType<typeof renderComponent>;

function sliderGlyphPoint(renderer: SliderRenderer, glyph: string) {
  const native = renderer.output.native;
  if (!native.acknowledgement.accepted) throw new Error("slider frame was not acknowledged");
  const spans = native.applied.nativeFrame?.spans.filter((span) => span.text.includes(glyph));
  const span = spans?.[0];
  if (span === undefined) throw new Error("slider glyph missing from native frame");
  return { column: span.column + span.text.indexOf(glyph), row: span.row };
}

function sliderOwnerIds(renderer: SliderRenderer) {
  const track = renderer.scene.nodes.find(
    (node) => "label" in node.props && node.props.label === "Volume track",
  );
  const thumb = renderer.scene.nodes.find(
    (node) => "label" in node.props && node.props.label === "Volume thumb",
  );
  if (track === undefined || thumb === undefined) throw new Error("slider owner missing");
  return { track: track.id, thumb: thumb.id };
}

type SliderStep = { action: "press" | "move" | "release"; glyph: string };

async function dispatchSliderJourney(
  renderer: SliderRenderer,
  callbacks: UIActionContext[],
  steps: readonly SliderStep[],
) {
  const observations = [];
  for (const step of steps) {
    const before = callbacks.length;
    const result = await renderer.dispatchPointer({
      ...sliderGlyphPoint(renderer, step.glyph),
      action: step.action,
      button: "primary",
    });
    observations.push({
      resultOk: result.ok,
      selection: {
        hasSelection: renderer.output.textSelection?.hasSelection,
        selectedText: renderer.output.textSelection?.selectedText,
      },
      callbacks: callbacks.slice(before),
      captured: result.ok && result.value.pointer?.captured === true,
      activated: result.ok && result.value.pointer?.activated === true,
    });
  }
  return observations;
}

const unselected = { hasSelection: false, selectedText: "" } as const;

const sliderPointerJourneys = [
  {
    name: "fill-drag",
    root: () => Slider({ id: 3067, label: "Volume", value: 50, columns: 80 }),
    steps: [
      { action: "press", glyph: "=" },
      { action: "move", glyph: "|" },
      { action: "move", glyph: "-" },
      { action: "release", glyph: "-" },
    ],
    expectedResultsOk: [true, true, true, true],
    expectedCallbackCounts: [0, 1, 1, 1],
    expectedCallbacks: [
      [],
      [
        {
          commandId: "slider.drag",
          owner: "track",
          inputRoute: "pointer",
          gesture: "drag",
          pointer: { phase: "move" },
        },
      ],
      [
        {
          commandId: "slider.drag",
          owner: "track",
          inputRoute: "pointer",
          gesture: "drag",
          pointer: { phase: "move" },
        },
      ],
      [
        {
          commandId: "slider.drag",
          owner: "track",
          inputRoute: "pointer",
          gesture: "drag",
          pointer: { phase: "release" },
        },
      ],
    ],
    expectedSelection: [unselected, unselected, unselected, unselected],
    captured: true,
    activated: false,
  },
  {
    name: "thumb-drag",
    root: () => Slider({ id: 3067, label: "Volume", value: 50, columns: 80 }),
    steps: [
      { action: "press", glyph: "|" },
      { action: "move", glyph: "|" },
      { action: "move", glyph: "-" },
      { action: "release", glyph: "-" },
    ],
    expectedResultsOk: [true, true, true, true],
    expectedCallbackCounts: [0, 1, 1, 1],
    expectedCallbacks: [
      [],
      [
        {
          commandId: "slider.drag",
          owner: "thumb",
          inputRoute: "pointer",
          gesture: "drag",
          pointer: { phase: "move" },
        },
      ],
      [
        {
          commandId: "slider.drag",
          owner: "thumb",
          inputRoute: "pointer",
          gesture: "drag",
          pointer: { phase: "move" },
        },
      ],
      [
        {
          commandId: "slider.drag",
          owner: "thumb",
          inputRoute: "pointer",
          gesture: "drag",
          pointer: { phase: "release" },
        },
      ],
    ],
    expectedSelection: [unselected, unselected, unselected, unselected],
    captured: true,
    activated: false,
  },
  {
    name: "track-click",
    root: () => Slider({ id: 3067, label: "Volume", value: 50, columns: 80 }),
    steps: [
      { action: "press", glyph: "=" },
      { action: "release", glyph: "=" },
    ],
    expectedResultsOk: [true, true],
    expectedCallbackCounts: [0, 1],
    expectedCallbacks: [
      [],
      [
        {
          commandId: "slider.set",
          owner: "track",
          inputRoute: "pointer",
          gesture: "activate",
          pointer: { phase: "release" },
        },
      ],
    ],
    expectedSelection: [unselected, unselected],
    captured: false,
    activated: true,
  },
  {
    name: "disabled",
    root: () => Slider({ id: 3067, label: "Volume", value: 50, columns: 80, disabled: true }),
    steps: [
      { action: "press", glyph: "=" },
      { action: "move", glyph: "|" },
      { action: "move", glyph: "-" },
      { action: "release", glyph: "-" },
    ],
    expectedResultsOk: [true, true, true, true],
    expectedCallbackCounts: [0, 0, 0, 0],
    expectedCallbacks: [[], [], [], []],
    expectedSelection: [unselected, unselected, unselected, unselected],
    captured: false,
    activated: false,
  },
  {
    name: "loading",
    root: () => Slider({ id: 3067, label: "Volume", value: 50, columns: 80, loading: true }),
    steps: [
      { action: "press", glyph: "=" },
      { action: "move", glyph: "|" },
      { action: "move", glyph: "-" },
      { action: "release", glyph: "-" },
    ],
    expectedResultsOk: [true, true, true, true],
    expectedCallbackCounts: [0, 0, 0, 0],
    expectedCallbacks: [[], [], [], []],
    expectedSelection: [unselected, unselected, unselected, unselected],
    captured: false,
    activated: false,
  },
] as const;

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

  it.each(sliderPointerJourneys)(
    "routes painted track glyphs without selecting chrome: $name",
    async (journey) => {
      const callbacks: UIActionContext[] = [];
      const action = (context: UIActionContext): void => {
        callbacks.push(context);
      };
      const renderer = renderComponent(journey.root, {
        viewport: { columns: 80, rows: 24 },
        actions: { "slider.set": action, "slider.drag": action },
      });
      try {
        const ownerIds = sliderOwnerIds(renderer);
        const observations = await dispatchSliderJourney(renderer, callbacks, journey.steps);
        expect(observations.map(({ resultOk }) => resultOk)).toEqual(journey.expectedResultsOk);
        expect(observations.map(({ selection }) => selection)).toEqual(journey.expectedSelection);
        expect(observations.map(({ callbacks: calls }) => calls.length)).toEqual(
          journey.expectedCallbackCounts,
        );
        const expectedCallbacks = journey.expectedCallbacks.map((events) =>
          events.map(({ owner, ...event }) => ({ ...event, nodeId: ownerIds[owner] })),
        );
        expect(observations.map(({ callbacks: calls }) => calls)).toMatchObject(expectedCallbacks);
        expect(observations.some(({ captured }) => captured)).toBe(journey.captured);
        expect(observations.some(({ activated }) => activated)).toBe(journey.activated);
      } finally {
        expect(renderer.dispose()).toMatchObject({ ok: true });
      }
    },
  );
});
