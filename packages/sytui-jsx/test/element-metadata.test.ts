import { describe, expect, it, vi } from "vitest";
import {
  copyElementMetadata,
  createElement,
  createViewportElement,
  hasViewportElementFactory,
  resolveViewportElement,
} from "../src/elements.ts";
import { inputControllerMetadataFor, retainInputController } from "../src/input-controller.ts";
import { elementLifecycleMetadataFor, retainElementLifecycle } from "../src/element-lifecycle.ts";
import { retainElementActionResolver } from "../src/element-actions.ts";
import { lowerSemanticTreeWithMetadata, type SemanticProjection } from "../src/semantic.ts";
import type { ContractResult } from "@sytui/spec";
import type { UIElement } from "../src/types.ts";

function projectionValue(result: ContractResult<SemanticProjection>): SemanticProjection {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function resolveCommand(_index: number, disabled: boolean): string {
  return disabled ? "retired" : "committed";
}

describe("restyled element metadata", () => {
  it("preserves controller identity and lifecycle ownership without serializing callbacks", () => {
    const controller = {};
    const onFocus = vi.fn<() => void>();
    const source = retainElementLifecycle(
      retainInputController(createElement("input"), controller, true),
      { onFocus },
    );
    const target = copyElementMetadata(source, createElement("input", { className: "fg-muted" }));
    expect(inputControllerMetadataFor(target)).toEqual({ controller, multiline: true });
    expect(inputControllerMetadataFor(target)?.controller).toBe(controller);
    elementLifecycleMetadataFor(target)?.onFocus?.();
    expect(onFocus).toHaveBeenCalledTimes(1);
    expect(target.props).toEqual({ className: "fg-muted" });
  });

  it("keeps live viewport factories", () => {
    const factory = vi.fn<() => UIElement>(() => createElement("view", { id: 1n }));
    const source = createViewportElement(factory);
    const target = copyElementMetadata(source, createElement("fragment"));
    expect(hasViewportElementFactory(target)).toBe(true);
    expect(resolveViewportElement(target, { viewport: { columns: 80, rows: 24 } }).props.id).toBe(
      1n,
    );
    expect(factory).toHaveBeenCalledWith({ viewport: { columns: 80, rows: 24 } });
  });

  it("prefers freshly resolved viewport actions over the fallback across key replacement", () => {
    const fallbackResolver = vi.fn<typeof resolveCommand>(() => "fallback");
    const liveResolver = vi.fn<typeof resolveCommand>(() => "live");
    const fallback = retainElementActionResolver(
      createElement("view", { bindings: [{ commandId: "authored" }] }, undefined, "retained"),
      fallbackResolver,
    );
    const source = createViewportElement(
      () =>
        retainElementActionResolver(
          createElement("view", { bindings: [{ commandId: "authored" }] }, undefined, "native"),
          liveResolver,
        ),
      undefined,
      "retained",
      fallback,
    );
    const result = projectionValue(
      lowerSemanticTreeWithMetadata(source, {
        baseRevision: null,
        revision: 1n,
        sessionGeneration: 1n,
        viewport: { columns: 20, rows: 24 },
      }),
    );
    expect(result.scene.nodes[0]?.bindings[0]?.commandId).toBe("live");
    expect(liveResolver).toHaveBeenCalledWith(0, false);
    expect(fallbackResolver).not.toHaveBeenCalled();
  });

  it("preserves post-style semantic action admission", () => {
    const resolver = vi.fn<typeof resolveCommand>(resolveCommand);
    const source = retainElementActionResolver(
      createElement("view", {
        id: 1n,
        bindings: [{ commandId: "authored", keyboardRoutes: [{ keys: ["Enter"] }] }],
      }),
      resolver,
    );
    const target = copyElementMetadata(
      source,
      createElement("view", {
        ...source.props,
        style: { interaction: { disabled: true } },
      }),
    );
    const projection = lowerSemanticTreeWithMetadata(target, {
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: { columns: 80, rows: 24 },
    });
    expect(
      projectionValue(projection).scene.nodes.find((node) => node.id === "1")?.bindings[0],
    ).toMatchObject({
      commandId: "retired",
      disabled: false,
    });
    expect(resolver).toHaveBeenCalledWith(0, true);
  });
});
