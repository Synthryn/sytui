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
import { nativeTextWrap } from "./native-wrap.ts";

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

/** Concatenate descriptor `text` props in document order. */
export function textOf(element: UIElement): string {
  const own = element.props.text;
  return (typeof own === "string" ? own : "") + element.children.map(textOf).join("");
}

/** Split a className into utility tokens so `bold` does not match `active:bold`. */
export function classTokens(element: UIElement): readonly string[] {
  const className = element.props.className;
  return typeof className === "string" ? className.split(" ").filter(Boolean) : [];
}

/** Return the element and every descendant in document order. */
export function descendants(element: UIElement): readonly UIElement[] {
  return [element, ...element.children.flatMap((child) => descendants(child))];
}

export function queryElements(
  root: UIElement,
  predicate: (candidate: UIElement) => boolean,
): readonly UIElement[] {
  return descendants(root).filter(predicate);
}

/** Find exactly one matching descriptor so ambiguous queries fail instead of picking a position. */
export function getElement(
  root: UIElement,
  predicate: (candidate: UIElement) => boolean,
  description: string,
): UIElement {
  const matches = queryElements(root, predicate);
  const match = matches[0];
  if (matches.length !== 1 || match === undefined) {
    throw new Error(`expected one ${description}, found ${String(matches.length)}`);
  }
  return match;
}

export function getElementByRole(root: UIElement, role: string, name?: string): UIElement {
  return getElement(
    root,
    (candidate) =>
      semanticRole(candidate) === role && (name === undefined || semanticName(candidate) === name),
    name === undefined ? `${role} element` : `${role} element named ${JSON.stringify(name)}`,
  );
}

export function getElementById(root: UIElement, id: string): UIElement {
  return getElement(
    root,
    (candidate) => candidate.props.id === id,
    `element with id ${JSON.stringify(id)}`,
  );
}

export function getElementByText(root: UIElement, text: string): UIElement {
  return getElement(
    root,
    (candidate) => candidate.props.text === text,
    `text element ${JSON.stringify(text)}`,
  );
}

export function isBackdrop(element: UIElement): boolean {
  return element.props.stacking === "backdrop";
}

export function bindingCommandIds(element: UIElement): readonly string[] {
  const bindings = element.props.bindings;
  if (!isPropArray(bindings)) return [];
  return bindings.flatMap((binding) => {
    const commandId = isPropRecord(binding) ? binding.commandId : undefined;
    return typeof commandId === "string" ? [commandId] : [];
  });
}

export function sceneNodeByRole(
  scene: SceneSnapshot,
  role: string,
  name?: string,
): SceneSnapshot["nodes"][number] {
  const matches = scene.nodes.filter(
    (candidate) =>
      candidate.semantics?.role === role &&
      (name === undefined || candidate.semantics.name === name),
  );
  const match = matches[0];
  if (matches.length !== 1 || match === undefined) {
    const label = name === undefined ? role : `${role} ${JSON.stringify(name)}`;
    throw new Error(`expected one ${label} scene node, found ${String(matches.length)}`);
  }
  return match;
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
    textWrap: nativeTextWrap,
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

/** Whether a cell-frame span is a border line (box-drawing glyphs) rather than content. */
export function isBorderLine(span: { readonly text: string }): boolean {
  return /^[─│╭╮╰╯]+$/u.test(span.text);
}
