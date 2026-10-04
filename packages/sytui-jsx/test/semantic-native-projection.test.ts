import { describe, expect, it } from "vitest";

import {
  CustomSurface,
  HostIdentityReconciler,
  Input,
  Overlay,
  Portal,
  Text,
  View,
  createElement,
  createViewportElement,
  lowerSemanticTreeWithMetadata,
  projectNativeTree,
  semanticArtifactsForScene,
} from "../src/index.ts";
import type { SliceMutation } from "../src/mutation-slice.ts";
import type { UIElement } from "../src/types.ts";

function project(root: Parameters<typeof lowerSemanticTreeWithMetadata>[0]) {
  const result = lowerSemanticTreeWithMetadata(root, {
    baseRevision: null,
    revision: 1n,
    sessionGeneration: 1n,
    viewport: { columns: 20, rows: 4 },
  });
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requiredProjection(result: ReturnType<typeof lowerSemanticTreeWithMetadata>) {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function required<Value>(value: Value | undefined, label: string): Value {
  if (value === undefined) throw new Error(`${label} is missing`);
  return value;
}

function artifactsFor(projected: ReturnType<typeof project>) {
  const result = semanticArtifactsForScene(projected.scene, null, projected.syntheticNodeIds);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function inputWithSemantics(value: string): UIElement {
  return Input({
    id: "query",
    value,
    semantics: {
      role: "textbox",
      name: "query",
      value,
      state: { disabled: false },
    },
  });
}

function expectTextProperty(
  operations: readonly SliceMutation[],
  name: string,
  value: string,
): void {
  expect(operations).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: "set-property",
        name,
        value: { kind: "text", value },
      }),
    ]),
  );
}

function expectBooleanProperty(
  operations: readonly SliceMutation[],
  name: string,
  value: boolean,
): void {
  expect(operations).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: "set-property",
        name,
        value: { kind: "bool", value },
      }),
    ]),
  );
}

function assertNativeInputMetadataUpdates(buildRoot: (value: string) => UIElement): void {
  const reconciler = new HostIdentityReconciler();
  const firstProjection = project(buildRoot("Profiles"));
  const firstCommit = reconciler.reconcile(firstProjection.nativeRoot);

  expectTextProperty(firstCommit.batch.operations, "semanticRole", "textbox");
  expectTextProperty(firstCommit.batch.operations, "semanticName", "query");
  expectTextProperty(firstCommit.batch.operations, "semanticValue", "Profiles");
  expectBooleanProperty(firstCommit.batch.operations, "semanticDisabled", false);

  const nextProjection = requiredProjection(
    lowerSemanticTreeWithMetadata(buildRoot("Search"), {
      baseRevision: 1n,
      revision: 2n,
      sessionGeneration: 1n,
      viewport: { columns: 20, rows: 4 },
    }),
  );
  const nextCommit = reconciler.reconcile(nextProjection.nativeRoot);

  expectTextProperty(nextCommit.batch.operations, "semanticValue", "Search");
}

describe("semantic native projection", () => {
  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])(
    "rejects a non-finite or unsafe numeric overlay anchor key %j",
    (anchorKey) => {
      const result = lowerSemanticTreeWithMetadata(
        View({ children: Overlay({ anchorKey, children: Text({ text: "tooltip" }) }) }),
        {
          baseRevision: null,
          revision: 1n,
          sessionGeneration: 1n,
          viewport: { columns: 20, rows: 4 },
        },
      );
      expect(result.ok).toBe(false);
    },
  );

  it("carries an overlay layer to its interactive descendants", () => {
    const projected = project(
      View({
        children: Overlay({
          id: "dialog",
          layer: "modal",
          children: Input({ id: "field", style: { interaction: { focusable: true } } }),
        }),
      }),
    );
    const artifacts = artifactsFor(projected);
    const field = required(
      projected.scene.nodes.find((node) => node.props.kind === "input"),
      "dialog input",
    );
    expect(
      artifacts.interaction.targets.find((target) => target.nodeId === BigInt(field.id)),
    ).toMatchObject({ layer: "modal" });
  });

  it.each([
    { name: "truecolor", foreground: "cyan", styleEnvironment: {} },
    { name: "NO_COLOR", foreground: "default", styleEnvironment: { noColor: true } },
  ])("inherits text paint but keeps absent overlay background absent ($name)", (profile) => {
    const projected = project(
      View({
        style: {
          paint: { foreground: "accent", background: "surface", emphasis: ["bold"] },
        },
        children: Overlay({ children: Text({ text: "modal" }) }),
      }),
    );

    const native = projectNativeTree(projected.nativeRoot, undefined, profile.styleEnvironment, {
      columns: 20,
      rows: 4,
    });
    const overlay = required(native.children[0], "native overlay");
    const child = required(overlay.children[0], "native overlay child");

    for (const element of [overlay, child]) {
      expect(element.props.style).toMatchObject({
        paint: { foreground: profile.foreground, emphasis: ["bold"] },
      });
      expect(element.props.style).not.toHaveProperty("paint.background");
    }
  });

  it("does not synthesize an opaque background for an ordinary unstyled view", () => {
    const projected = project(View({ children: Text({ text: "plain" }) }));
    const native = projectNativeTree(projected.nativeRoot);

    expect(native.props.style).not.toHaveProperty("paint.background");
  });

  it("lowers each authored color channel without adding its omitted counterpart", () => {
    const foregroundOnly = projectNativeTree(View({ style: { paint: { foreground: "danger" } } }));
    expect(foregroundOnly.props.style).toMatchObject({ paint: { foreground: "red" } });
    expect(foregroundOnly.props.style).not.toHaveProperty("paint.background");

    const backgroundOnly = projectNativeTree(View({ style: { paint: { background: "danger" } } }));
    expect(backgroundOnly.props.style).toMatchObject({ paint: { background: "red" } });
    expect(backgroundOnly.props.style).not.toHaveProperty("paint.foreground");
  });

  it("keeps an unstyled popover transparent when its parent has no background", () => {
    const projected = project(
      View({
        style: { layout: { height: { kind: "cells", value: 2 } } },
        children: Overlay({
          layer: "popover",
          style: {
            layout: {
              height: { kind: "cells", value: 1 },
              width: { kind: "cells", value: 13 },
            },
          },
          children: Text({ text: "popover" }),
        }),
      }),
    );
    const native = projectNativeTree(projected.nativeRoot);
    const overlay = required(native.children[0], "native unstyled popover");
    const child = required(overlay.children[0], "native unstyled popover child");

    expect(overlay.props.style).not.toHaveProperty("paint.background");
    expect(child.props.style).not.toHaveProperty("paint.background");
  });

  it("uses the resolved factory kind for the overlay paint boundary", () => {
    const defaultPaint = {
      paint: { foreground: "default", background: "default", emphasis: [] },
    } as const;
    const source = View({
      style: { paint: { foreground: "red", background: "blue", emphasis: ["bold"] } },
      children: createViewportElement(
        () => Overlay({ style: defaultPaint, children: Text({ text: "modal" }) }),
        undefined,
        undefined,
        View({ style: defaultPaint }),
      ),
    });

    const native = projectNativeTree(source);
    const overlay = required(native.children[0], "factory overlay");

    expect(overlay.kind).toBe("overlay");
    expect(overlay.props.style).toMatchObject({
      paint: { foreground: "red", background: "default", emphasis: ["bold"] },
    });
  });

  it("sanitizes a styleless resolved overlay before inheriting paint into its child", () => {
    const defaultPaint = {
      paint: { foreground: "default", background: "default", emphasis: [] },
    } as const;
    const source = View({
      style: { paint: { foreground: "red", background: "blue", emphasis: ["bold"] } },
      children: createViewportElement(
        () =>
          Overlay({ children: View({ style: defaultPaint, children: Text({ text: "modal" }) }) }),
        undefined,
        undefined,
        View({ style: defaultPaint }),
      ),
    });

    const native = projectNativeTree(source);
    const overlay = required(native.children[0], "styleless overlay");
    const child = required(overlay.children[0], "overlay child");

    expect(overlay.props).not.toHaveProperty("style");
    expect(child.props.style).toMatchObject({
      paint: { foreground: "red", background: "default", emphasis: ["bold"] },
    });
  });

  it("keeps ordinary view background inheritance unchanged", () => {
    const defaultPaint = {
      paint: { foreground: "default", background: "default", emphasis: [] },
    } as const;
    const native = projectNativeTree(
      View({
        style: { paint: { foreground: "red", background: "blue", emphasis: ["bold"] } },
        children: View({ style: defaultPaint }),
      }),
    );
    const child = required(native.children[0], "view child");

    expect(child.props.style).toMatchObject({
      paint: { foreground: "red", background: "blue", emphasis: ["bold"] },
    });
  });

  it("retains rich paint in the native root for the compositor", () => {
    const projected = project(
      View({
        style: {
          layout: { width: { kind: "cells", value: 6 }, height: { kind: "cells", value: 3 } },
          paint: {
            background: "black",
            border: "cyan",
            gradient: {
              stops: [
                { color: "surface", position: 0 },
                { color: "accent", position: 10_000 },
              ],
            },
            opacity: 0.5,
            radius: 2,
            shadow: {
              blurRadius: 2,
              color: "black",
              offset: { x: 1, y: 1 },
              spread: 1,
            },
            truncate: true,
          },
        },
        children: Text({ text: "rich" }),
      }),
    );

    expect(projected.nativeRoot.props.style).toMatchObject({
      paint: {
        background: "black",
        border: "cyan",
        gradient: {
          stops: [
            { color: "black", position: 0 },
            { color: "cyan", position: 10_000 },
          ],
        },
        opacity: 0.5,
        radius: 2,
        shadow: {
          blurRadius: 2,
          color: "black",
          offset: { x: 1, y: 1 },
          spread: 1,
        },
        truncate: true,
      },
    });
  });

  it("retains rich truncation through the host mutation boundary", () => {
    const projected = project(
      View({
        style: { paint: { truncate: true } },
        children: Text({ text: "truncated" }),
      }),
    );
    expect(projected.nativeRoot.props.style).toMatchObject({ paint: { truncate: true } });

    const host = new HostIdentityReconciler();
    const retained = host.reconcile(projected.nativeRoot);
    expect(retained.batch.operations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "set-style",
          name: "truncate",
          value: { kind: "bool", value: true },
        }),
      ]),
    );
  });

  it("shares responsive input and resolved state style with native output", () => {
    const projected = project(
      View({
        responsive: { narrowLabel: "narrow", wideLabel: "wide" },
        children: Input({
          id: "field",
          value: "wide value",
          responsive: { narrowValue: "narrow value", wideValue: "wide value" },
          placeholder: "enter value",
          style: { interaction: { focusable: true } },
        }),
      }),
    );
    const input = required(projected.nativeRoot.children[0], "native input");

    expect(projected.scene.nodes.find((node) => node.props.kind === "input")?.props).toMatchObject({
      value: "narrow value",
      placeholder: "enter value",
    });
    expect(input.props).toMatchObject({
      value: "narrow value",
      placeholder: "enter value",
      text: "narrow value",
      style: { interaction: { focusable: true } },
    });
    expect(projected.nativeRoot.props.label).toBe("narrow");
  });

  it("publishes authored textbox metadata through native mutations for standalone Input", () => {
    expect.hasAssertions();
    assertNativeInputMetadataUpdates(inputWithSemantics);
  });

  it("publishes authored textbox metadata through native mutations for nested Input", () => {
    expect.hasAssertions();
    assertNativeInputMetadataUpdates((value) => View({ children: inputWithSemantics(value) }));
  });

  it("forwards sensitivity while withholding sensitive input values", () => {
    const secret = "s3cr3t-value";
    const projected = project(
      Input({
        value: "*".repeat(secret.length),
        semantics: {
          role: "textbox",
          name: "Password",
          value: secret,
          sensitive: true,
          state: { disabled: false },
        },
      }),
    );
    const operations = new HostIdentityReconciler().reconcile(projected.nativeRoot).batch
      .operations;

    expectTextProperty(operations, "semanticRole", "textbox");
    expectTextProperty(operations, "semanticName", "Password");
    expectBooleanProperty(operations, "semanticSensitive", true);
    expectTextProperty(operations, "value", "*".repeat(secret.length));
    expect(operations).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "set-property", name: "semanticValue" }),
      ]),
    );
  });

  it("clears generated input focus when a previously focused root is explicitly blurred", () => {
    const source = Input({ id: "field", value: "abc", cursor: 2 });
    const initial = project(source);
    const focusedResult = lowerSemanticTreeWithMetadata(source, {
      baseRevision: 1n,
      focusedNodeId: BigInt(required(initial.scene.nodes[0], "input root").id),
      revision: 2n,
      sessionGeneration: 1n,
      viewport: { columns: 20, rows: 4 },
    });
    const focused = requiredProjection(focusedResult);
    expect(focused.nativeRoot.props).toMatchObject({
      inputFocused: true,
      inputCursor: 2,
    });

    const blurredResult = lowerSemanticTreeWithMetadata(focused.nativeRoot, {
      baseRevision: 2n,
      focusedNodeId: null,
      revision: 3n,
      sessionGeneration: 1n,
      viewport: { columns: 20, rows: 4 },
    });
    const blurred = requiredProjection(blurredResult);
    expect(blurred.nativeRoot.props.inputFocused).toBe(false);
    expect(blurred.nativeRoot.props).not.toHaveProperty("inputCursor");
  });

  it("ignores authored native focus metadata while preserving generated focus on a context-free pass", () => {
    const authored = createElement("input", {
      value: "abc",
      inputFocused: true,
      inputCursor: 1,
    });
    const authoredProjection = project(authored);
    expect(authoredProjection.nativeRoot.props.inputFocused).toBe(false);
    expect(authoredProjection.nativeRoot.props).not.toHaveProperty("inputCursor");

    const source = Input({ id: "field", value: "abc", cursor: 2 });
    const initial = project(source);
    const focusedResult = lowerSemanticTreeWithMetadata(source, {
      baseRevision: 1n,
      focusedNodeId: BigInt(required(initial.scene.nodes[0], "input root").id),
      revision: 2n,
      sessionGeneration: 1n,
      viewport: { columns: 20, rows: 4 },
    });
    const focused = requiredProjection(focusedResult);
    const reprojected = projectNativeTree(focused.nativeRoot);
    expect(reprojected.props).toMatchObject({ inputFocused: true, inputCursor: 2 });
  });

  it("retains bounded source mappings for themed glyph replacements", () => {
    const projected = project(Text({ text: "a─😀─", glyph: "horizontal" }));
    const nativeRoot = projectNativeTree(projected.nativeRoot, undefined, { ascii: true });

    expect(nativeRoot.props).toMatchObject({
      text: "a-😀-",
      nativeSourceText: "a─😀─",
      nativeSourceMap: "1,2,1,4;6,7,8,11",
    });
  });

  it("reprojects themed text from renderer-owned source provenance", () => {
    const source = Text({ text: "a─", glyph: "horizontal" });
    const ascii = projectNativeTree(source, undefined, { ascii: true });
    expect(ascii.props).toMatchObject({
      text: "a-",
      nativeSourceText: "a─",
      nativeSourceMap: "1,2,1,4",
    });

    const unicode = projectNativeTree(ascii);
    expect(unicode.props).toMatchObject({ text: "a─" });
    expect(unicode.props).not.toHaveProperty("nativeSourceText");
    expect(unicode.props).not.toHaveProperty("nativeSourceMap");

    const semanticRoundTrip = project(ascii);
    const unicodeFromSemantic = projectNativeTree(semanticRoundTrip.nativeRoot);
    expect(unicodeFromSemantic.props).toMatchObject({ text: "a─" });

    const asciiAgain = projectNativeTree(unicode, undefined, { ascii: true });
    expect(asciiAgain.props).toMatchObject({
      text: "a-",
      nativeSourceText: "a─",
      nativeSourceMap: "1,2,1,4",
    });
  });

  it("ignores authored native source metadata", () => {
    const authored = createElement("text", {
      text: "a-",
      glyph: "horizontal",
      nativeSourceText: "a─",
      nativeSourceMap: "1,2,1,4",
    });
    const projected = projectNativeTree(authored);
    const authoredInput = createElement("input", {
      value: "a-",
      text: "a-",
      nativeSourceText: "a─",
      nativeSourceMap: "1,2,1,4",
      nativeSourceTracked: false,
    });
    const projectedInput = projectNativeTree(authoredInput);

    expect(projected.props).toMatchObject({ text: "a-" });
    expect(projected.props).not.toHaveProperty("nativeSourceText");
    expect(projected.props).not.toHaveProperty("nativeSourceMap");
    expect(projectedInput.props).toMatchObject({ value: "a-", text: "a-" });
    expect(projectedInput.props).not.toHaveProperty("nativeSourceText");
    expect(projectedInput.props).not.toHaveProperty("nativeSourceMap");
    expect(projectedInput.props).not.toHaveProperty("nativeSourceTracked");
  });

  it("does not attribute generated labels or placeholders to authored source", () => {
    const placeholder = project(Input({ placeholder: "enter" }));
    const label = project(View({ label: "status" }));
    const nativePlaceholder = projectNativeTree(placeholder.nativeRoot);
    const nativeLabel = projectNativeTree(label.nativeRoot);

    expect(nativePlaceholder.props).toMatchObject({
      text: "enter",
      nativeSourceTracked: false,
    });
    expect(projectNativeTree(nativePlaceholder).props).toMatchObject({
      text: "enter",
      nativeSourceTracked: false,
    });
    expect(nativeLabel.props).toMatchObject({
      text: "status",
      nativeSourceTracked: false,
    });
    expect(projectNativeTree(nativeLabel).props).toMatchObject({
      text: "status",
      nativeSourceTracked: false,
    });
  });

  it("keeps custom and portal surfaces while excluding synthetic wrappers from bindings", () => {
    const projected = project(
      View({
        children: [
          CustomSurface({ id: "chart", protocol: "chart/0.1", alt: "chart" }),
          Portal({ target: "modal", children: Overlay({ id: "dialog", layer: "modal" }) }),
        ],
      }),
    );
    const artifacts = artifactsFor(projected);
    const chart = required(
      projected.scene.nodes.find((node) => node.kind === "CustomSurface"),
      "custom surface",
    );
    const dialog = required(
      projected.scene.nodes.find((node) => node.kind === "Overlay"),
      "overlay",
    );

    expect(projected.nativeRoot.children).toHaveLength(2);
    expect(projected.targetIdentities.get(chart.id)).toBe("root/index:0");
    const syntheticId = projected.syntheticNodeIds.values().next().value;
    expect(projected.targetIdentities.has(String(syntheticId))).toBe(false);
    expect(artifacts.interaction.targets).toHaveLength(4);
    expect(
      artifacts.interaction.targets.some((target) => target.nodeId === BigInt(dialog.id)),
    ).toBe(true);
  });
});
