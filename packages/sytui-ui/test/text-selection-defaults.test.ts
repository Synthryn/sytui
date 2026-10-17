import { describe, expect, it } from "vitest";
import { renderComponent } from "@sytui/testing";
import { View } from "@sytui/jsx";
import { Button, FormField, Text } from "../src/index.ts";
import { applyPartStyle, scopedElement } from "../src/component-utils.ts";

type SelectionRenderer = ReturnType<typeof renderComponent>;

function paintedTextRange(renderer: SelectionRenderer, text: RegExp) {
  const spans = renderer.native.applied.nativeFrame?.spans.filter((span) => text.test(span.text));
  const first = spans?.[0];
  const last = spans?.at(-1);
  if (spans === undefined || first === undefined || last === undefined)
    throw new Error("painted text label missing");
  return {
    text: spans.map((span) => span.text).join(""),
    first: { column: first.column, row: first.row },
    last: { column: last.column + last.width - 1, row: last.row },
  };
}

async function selectPaintedText(renderer: SelectionRenderer, text: RegExp) {
  const pressRange = paintedTextRange(renderer, text);
  const acceptedBeforePress = renderer.native.acknowledgement.accepted;
  const press = await renderer.dispatchPointer({
    ...pressRange.first,
    action: "press",
    button: "primary",
  });
  const pressSelection = renderer.output.textSelection?.hasSelection;

  const moveRange = paintedTextRange(renderer, text);
  const acceptedBeforeMove = renderer.native.acknowledgement.accepted;
  const move = await renderer.dispatchPointer({
    ...moveRange.last,
    action: "move",
    button: "primary",
  });
  const moveSelection = renderer.output.textSelection?.hasSelection;

  const releaseRange = paintedTextRange(renderer, text);
  const acceptedBeforeRelease = renderer.native.acknowledgement.accepted;
  const release = await renderer.dispatchPointer({
    ...releaseRange.last,
    action: "release",
    button: "primary",
  });

  return {
    acceptedBeforeDispatch: [acceptedBeforePress, acceptedBeforeMove, acceptedBeforeRelease],
    resultsOk: [press.ok, move.ok, release.ok],
    hasSelection: [pressSelection, moveSelection, renderer.output.textSelection?.hasSelection],
    paintedText: [pressRange.text, moveRange.text, releaseRange.text],
  };
}

const activate = [{ commandId: "activate", title: "Activate" }];

const selectionCases = [
  {
    name: "button-default",
    root: () =>
      Button({
        label: "Copy",
        commandId: "activate",
        disabled: false,
        children: Text({ text: "Copy" }),
      }),
    selected: false,
    selectedText: "",
    activations: 1,
  },
  {
    name: "field-default",
    root: () =>
      FormField({
        id: "field",
        label: "Field",
        disabled: false,
        bindings: activate,
        children: Text({ text: "Copy" }),
      }),
    selected: false,
    selectedText: "",
    activations: 1,
  },
  {
    name: "field-explicit-true",
    root: () =>
      FormField({
        id: "field",
        label: "Field",
        disabled: false,
        bindings: activate,
        children: Text({ text: "Copy", selectable: true }),
      }),
    selected: true,
    selectedText: "Copy",
    activations: 1,
  },
  {
    name: "field-explicit-false",
    root: () =>
      FormField({
        id: "field",
        label: "Field",
        disabled: false,
        bindings: activate,
        children: Text({ text: "Copy", selectable: false }),
      }),
    selected: false,
    selectedText: "",
    activations: 1,
  },
  {
    name: "field-disabled-default",
    root: () =>
      FormField({
        id: "field",
        label: "Field",
        disabled: true,
        bindings: activate,
        children: Text({ text: "Copy" }),
      }),
    selected: false,
    selectedText: "",
    activations: 0,
  },
  {
    name: "field-disabled-explicit-true",
    root: () =>
      FormField({
        id: "field",
        label: "Field",
        disabled: true,
        bindings: activate,
        children: Text({ text: "Copy", selectable: true }),
      }),
    selected: true,
    selectedText: "Copy",
    activations: 0,
  },
  {
    name: "field-disabled-explicit-false",
    root: () =>
      FormField({
        id: "field",
        label: "Field",
        disabled: true,
        bindings: activate,
        children: Text({ text: "Copy", selectable: false }),
      }),
    selected: false,
    selectedText: "",
    activations: 0,
  },
  {
    name: "plain-default",
    root: () => Text({ text: "Copy" }),
    selected: true,
    selectedText: "Copy",
    activations: 0,
  },
  {
    name: "plain-false",
    root: () => Text({ text: "Copy", selectable: false }),
    selected: false,
    selectedText: "",
    activations: 0,
  },
  {
    name: "generic-default",
    root: () => View({ bindings: activate, children: Text({ text: "Copy" }) }),
    selected: false,
    selectedText: "",
    activations: 1,
  },
  {
    name: "explicit-true",
    root: () =>
      Button({
        label: "Copy",
        commandId: "activate",
        disabled: false,
        children: Text({ text: "Copy", selectable: true }),
      }),
    selected: true,
    selectedText: "Copy",
    activations: 1,
  },
  {
    name: "explicit-false",
    root: () =>
      Button({
        label: "Copy",
        commandId: "activate",
        disabled: false,
        children: Text({ text: "Copy", selectable: false }),
      }),
    selected: false,
    selectedText: "",
    activations: 1,
  },
  {
    name: "styled-default",
    root: () =>
      Button({
        label: "Copy",
        commandId: "activate",
        disabled: false,
        children: scopedElement(
          applyPartStyle(Text({ text: "Copy" }), { className: "bold" }),
          15,
          "labels",
          "copy",
          0,
        ),
      }),
    selected: false,
    selectedText: "",
    activations: 1,
  },
  {
    name: "disabled-default",
    root: () =>
      Button({
        label: "Copy",
        commandId: "activate",
        disabled: true,
        children: Text({ text: "Copy" }),
      }),
    selected: false,
    selectedText: "",
    activations: 0,
  },
] as const;

describe("painted text selection intent", () => {
  it.each(selectionCases)(
    "preserves selection and release activation contracts: $name",
    async (scenario) => {
      let calls = 0;
      const renderer = renderComponent(scenario.root(), {
        viewport: { columns: 40, rows: 8 },
        actions: {
          activate: () => {
            calls += 1;
          },
        },
      });
      try {
        const journey = await selectPaintedText(renderer, /^[Copy]+$/u);
        expect(journey.acceptedBeforeDispatch).toEqual([true, true, true]);
        expect(journey.resultsOk).toEqual([true, true, true]);
        expect(journey.hasSelection).toEqual([
          scenario.selected,
          scenario.selected,
          scenario.selected,
        ]);
        expect(renderer.output.textSelection?.selectedText).toBe(scenario.selectedText);
        expect(calls).toBe(scenario.activations);
      } finally {
        expect(renderer.dispose()).toMatchObject({ ok: true });
      }
    },
  );

  const responsiveCases = [
    {
      name: "default",
      root: () =>
        View({
          bindings: activate,
          children: Text({
            text: "Fallback",
            responsive: { narrowText: "Copy", wideText: "CopyWide" },
          }),
        }),
      selected: false,
      copiedText: "",
      narrowCopiedText: "",
    },
    {
      name: "true",
      root: () =>
        View({
          bindings: activate,
          children: Text({
            text: "Fallback",
            responsive: { narrowText: "Copy", wideText: "CopyWide" },
            selectable: true,
          }),
        }),
      selected: true,
      copiedText: "CopyWide",
      narrowCopiedText: "Copy",
    },
    {
      name: "false",
      root: () =>
        View({
          bindings: activate,
          children: Text({
            text: "Fallback",
            responsive: { narrowText: "Copy", wideText: "CopyWide" },
            selectable: false,
          }),
        }),
      selected: false,
      copiedText: "",
      narrowCopiedText: "",
    },
  ] as const;

  it.each(responsiveCases)(
    "retains responsive text intent across viewport reprojection: $name",
    async (scenario) => {
      let activations = 0;
      const renderer = renderComponent(scenario.root(), {
        viewport: { columns: 80, rows: 8 },
        actions: {
          activate: () => {
            activations += 1;
          },
        },
      });
      try {
        const wideFirstResize = await renderer.dispatchResize({ columns: 80, rows: 8 });
        expect(wideFirstResize.ok).toBe(true);
        const wideFirst = await selectPaintedText(renderer, /^[CopyWide]+$/u);
        expect(wideFirst.paintedText).toEqual(["CopyWide", "CopyWide", "CopyWide"]);
        expect(wideFirst.acceptedBeforeDispatch).toEqual([true, true, true]);
        expect(wideFirst.resultsOk).toEqual([true, true, true]);
        expect(wideFirst.hasSelection).toEqual([
          scenario.selected,
          scenario.selected,
          scenario.selected,
        ]);
        expect(renderer.textSelection.copy()).toBe(scenario.copiedText);
        expect(activations).toBe(1);

        const narrowResize = await renderer.dispatchResize({ columns: 20, rows: 8 });
        expect(narrowResize.ok).toBe(true);
        const narrow = await selectPaintedText(renderer, /^[Copy]+$/u);
        expect(narrow.paintedText).toEqual(["Copy", "Copy", "Copy"]);
        expect(narrow.acceptedBeforeDispatch).toEqual([true, true, true]);
        expect(narrow.resultsOk).toEqual([true, true, true]);
        expect(narrow.hasSelection).toEqual([
          scenario.selected,
          scenario.selected,
          scenario.selected,
        ]);
        expect(renderer.textSelection.copy()).toBe(scenario.narrowCopiedText);
        expect(activations).toBe(2);

        const wideLastResize = await renderer.dispatchResize({ columns: 80, rows: 8 });
        expect(wideLastResize.ok).toBe(true);
        const wideLast = await selectPaintedText(renderer, /^[CopyWide]+$/u);
        expect(wideLast.paintedText).toEqual(["CopyWide", "CopyWide", "CopyWide"]);
        expect(wideLast.acceptedBeforeDispatch).toEqual([true, true, true]);
        expect(wideLast.resultsOk).toEqual([true, true, true]);
        expect(wideLast.hasSelection).toEqual([
          scenario.selected,
          scenario.selected,
          scenario.selected,
        ]);
        expect(renderer.textSelection.copy()).toBe(scenario.copiedText);
        expect(activations).toBe(3);
      } finally {
        expect(renderer.dispose()).toMatchObject({ ok: true });
      }
    },
  );
});
