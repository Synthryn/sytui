import { expect } from "vitest";

import {
  createComponentTestRenderer,
  type ComponentTestOutput,
  type ComponentTestRendererOptions,
} from "@sytui/testing";
import { type UIActionContext } from "@sytui/ui";
import {
  lowerSemanticTree,
  type UIActionRegistry,
  type UIElement,
  type UIPropValue,
} from "@sytui/jsx";
import type { SceneSnapshot } from "@sytui/spec";

export interface NativeRendered extends ComponentTestOutput {
  readonly result: ComponentTestOutput["rendered"];
}

export interface NativeRenderOptions extends ComponentTestRendererOptions {
  readonly baseRevision?: bigint | null;
  readonly revision?: bigint;
}

export function childAt(element: UIElement, index: number): UIElement {
  const child = element.children[index];
  if (child === undefined) throw new Error(`missing child ${index}`);
  return child;
}

function isPropRecord(value: UIPropValue): value is Readonly<Record<string, UIPropValue>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function propRecord(value: UIPropValue | undefined): Readonly<Record<string, UIPropValue>> | null {
  return value !== undefined && isPropRecord(value) ? value : null;
}

function isPropArray(value: UIPropValue | undefined): value is readonly UIPropValue[] {
  return Array.isArray(value);
}

export function semanticRole(element: UIElement): string | null {
  const semantics = propRecord(element.props.semantics);
  const role = semantics?.role;
  return typeof role === "string" ? role : null;
}

export function semanticName(element: UIElement): string | null {
  const semantics = propRecord(element.props.semantics);
  const name = semantics?.name;
  return typeof name === "string" ? name : null;
}

export function semanticValue(element: UIElement): string | null {
  const semantics = propRecord(element.props.semantics);
  const value = semantics?.value;
  return typeof value === "string" ? value : null;
}

export function propArrayItem(
  element: UIElement,
  prop: string,
  index: number,
): UIPropValue | undefined {
  const value = element.props[prop];
  return isPropArray(value) ? value[index] : undefined;
}

export function projectUi(element: UIElement): SceneSnapshot {
  const result = lowerSemanticTree(element, {
    sessionGeneration: 1n,
    revision: 1n,
    baseRevision: null,
    viewport: { columns: 80, rows: 24 },
  });
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

export function renderNative(
  element: UIElement,
  options: NativeRenderOptions = {},
): { readonly ok: true; readonly value: NativeRendered } {
  const { baseRevision: _baseRevision, revision: _revision, ...rendererOptions } = options;
  const renderer = createComponentTestRenderer(element, rendererOptions);
  const output = renderer.output;
  const value = Object.freeze({ ...output, result: output.rendered });
  const disposed = renderer.dispose();
  if (!disposed.ok) throw new Error(disposed.error.code);
  return { ok: true, value };
}

export function requireRender<Value>(result: {
  readonly ok: boolean;
  readonly value?: Value;
}): Value {
  if (!result.ok || result.value === undefined) throw new Error("render failed");
  return result.value;
}

export function nodeForCommand(
  scene: SceneSnapshot,
  commandId: string,
): SceneSnapshot["nodes"][number] {
  const node = scene.nodes.find((candidate) =>
    candidate.bindings.some((binding) => binding.commandId === commandId),
  );
  if (node === undefined) throw new Error(`missing action node ${commandId}`);
  return node;
}

export function nodeForRole(
  scene: SceneSnapshot,
  role: "button" | "menu",
): SceneSnapshot["nodes"][number] {
  const node = scene.nodes.find((candidate) => candidate.semantics?.role === role);
  if (node === undefined) throw new Error(`missing semantic node ${role}`);
  return node;
}

export function scrollDelta(context: UIActionContext): number {
  if (context.inputRoute === "pointer") return 3;
  return context.key === "ArrowDown" ? 1 : -1;
}

export async function dispatchPair(
  registry: UIActionRegistry,
  scene: SceneSnapshot,
  commandId: string,
  key: string,
  gesture: "activate" | "context",
  button: "primary" | "secondary",
): Promise<void> {
  const node = nodeForCommand(scene, commandId);
  await expect(registry.dispatch(scene, node.id, { kind: "keyboard", key })).resolves.toMatchObject(
    {
      ok: true,
      value: { commandId, inputRoute: "keyboard" },
    },
  );
  await expect(
    registry.dispatch(scene, node.id, { kind: "pointer", gesture, button }),
  ).resolves.toMatchObject({
    ok: true,
    value: { commandId, inputRoute: "pointer" },
  });
}
