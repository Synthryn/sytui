import { describe, expect, it } from "vitest";
import { SYTUI_CORE_CONTRACT_ID, SYTUI_CORE_REVISION, type SceneNode } from "@sytui/spec";

import { componentIdentityFor } from "../src/elements.ts";
import {
  CustomSurface,
  collectSceneNodeIds,
  createViewportElement,
  createElement,
  createElementFallback,
  Fragment,
  Input,
  Overlay,
  Portal,
  ScrollArea,
  Text,
  View,
  jsx,
  jsxDEV,
  jsxs,
  mount,
  lowerSemanticTree,
  lowerSemanticTreeWithMetadata,
  type UIThemeGlyphName,
  type UIChild,
  type AppSource,
  type RenderContext,
  type UIElement,
} from "../src/index.ts";

type TestResult<Value> =
  | Readonly<{ readonly ok: true; readonly value: Value }>
  | Readonly<{ readonly ok: false; readonly error: Readonly<{ readonly code: string }> }>;
type ProbeProps = Readonly<{ readonly label?: string; readonly children?: UIChild }>;

function requireResult<Value>(result: TestResult<Value>): Value {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function sourceWithState(initial: Readonly<{ readonly value: string }>): {
  readonly source: AppSource<Readonly<{ readonly value: string }>>;
  readonly update: (value: Readonly<{ readonly value: string }>) => void;
} {
  let state = initial;
  let listener: (() => void) | null = null;
  const source: AppSource<Readonly<{ readonly value: string }>> = {
    getSnapshot: () => state,
    subscribe: (next) => {
      listener = next;
      return () => {
        if (listener === next) listener = null;
      };
    },
    render: (next) =>
      jsxs(View, {
        label: "shell",
        children: [
          jsx(Text, { text: next.value }, "value"),
          jsx(Input, { value: next.value }, "input"),
        ],
      }),
    dispose: () => undefined,
  };
  return {
    source,
    update: (next) => {
      state = next;
      listener?.();
    },
  };
}

function unsafeElement(): UIElement {
  return jsx("text", { value: () => "not serializable" });
}

function requireRenderContext(context: RenderContext | undefined): RenderContext {
  if (context === undefined) throw new Error("source render context missing");
  return context;
}

function requireElement(element: UIElement | undefined): UIElement {
  if (element === undefined) throw new Error("viewport source was not initialized");
  return element;
}

function requireInputNode(nodes: readonly SceneNode[]): SceneNode {
  const input = nodes.find((node) => node.props.kind === "input");
  if (input === undefined) throw new Error("input node missing");
  return input;
}

function createKeyProbe(): Readonly<{
  readonly component: (props: ProbeProps) => UIElement;
  readonly received: { readonly current: ProbeProps | null };
}> {
  const received: { current: ProbeProps | null } = { current: null };
  const component = (props: ProbeProps): UIElement => {
    received.current = props;
    return View({ label: "probe", children: props.children });
  };
  return { component, received };
}

function isTextNode(node: SceneNode): node is SceneNode & {
  readonly props: Extract<SceneNode["props"], { readonly kind: "text" }>;
} {
  return node.props.kind === "text";
}

function hasTextNode(nodes: readonly SceneNode[], text: string): boolean {
  return nodes.some((node) => isTextNode(node) && node.props.text === text);
}

function keyedView(label: string): UIElement {
  return jsx(View, { children: jsx(View, { children: Text({ text: label }) }, "repeated") }, label);
}

function keyedText(key: string, label: string): UIElement {
  return jsx(Text, { text: label }, key);
}

function requireChild(element: UIElement, index: number): UIElement {
  const child = element.children[index];
  if (child === undefined) throw new Error("stable tail is missing");
  return child;
}

function firstSceneNodeId(scene: { readonly nodes: readonly SceneNode[] }): bigint {
  const node = scene.nodes[0];
  if (node === undefined) throw new Error("rendered scene root is missing");
  return BigInt(node.id);
}

describe("SyTUI native JSX runtime", () => {
  it("lowers intrinsic and component text children to childless text nodes", () => {
    const intrinsic = jsx("text", { children: "intrinsic" });
    const component = jsx(Text, { children: "component" });

    expect(intrinsic).toMatchObject({ kind: "text", props: { text: "intrinsic" }, children: [] });
    expect(component).toMatchObject({ kind: "text", props: { text: "component" }, children: [] });

    const projected = requireResult(
      lowerSemanticTreeWithMetadata(jsxs("view", { children: [intrinsic, component] }), {
        baseRevision: null,
        revision: 1n,
        sessionGeneration: 1n,
        viewport: { columns: 20, rows: 2 },
      }),
    );
    expect(projected.nativeRoot.children).toMatchObject([
      { props: { text: "intrinsic" } },
      { props: { text: "component" } },
    ]);
    expect(
      projected.scene.nodes.filter(isTextNode).every((node) => node.children.length === 0),
    ).toBe(true);
  });

  it("keeps semantic identities across revisions and reflects content changes", () => {
    const fixedStyle = {
      layout: {
        height: { kind: "cells" as const, value: 1 },
        width: { kind: "cells" as const, value: 20 },
      },
    };
    const stable = View({
      children: [
        Text({ style: fixedStyle, text: "stable" }),
        Text({ style: fixedStyle, text: "tail" }),
      ],
    });
    const first = requireResult(
      lowerSemanticTreeWithMetadata(stable, {
        baseRevision: null,
        revision: 1n,
        sessionGeneration: 4n,
        viewport: { columns: 20, rows: 4 },
      }),
    );
    const rebased = requireResult(
      lowerSemanticTreeWithMetadata(stable, {
        baseRevision: 1n,
        revision: 2n,
        sessionGeneration: 4n,
        viewport: { columns: 20, rows: 4 },
      }),
    );

    expect(rebased.scene.nodes.map((node) => node.id)).toEqual(
      first.scene.nodes.map((node) => node.id),
    );
    expect(rebased.scene.revision).toBe("2");

    const tail = requireChild(stable, 1);
    const changed = View({
      children: [Text({ style: fixedStyle, text: "changed" }), tail],
    });
    const updated = requireResult(
      lowerSemanticTreeWithMetadata(changed, {
        baseRevision: 2n,
        revision: 3n,
        sessionGeneration: 4n,
        viewport: { columns: 20, rows: 4 },
      }),
    );
    expect(updated.scene.nodes.map((node) => node.id)).toEqual(
      first.scene.nodes.map((node) => node.id),
    );
    expect(hasTextNode(updated.scene.nodes, "changed")).toBe(true);
    expect(updated.nativeRoot.children[0]).toMatchObject({ props: { text: "changed" } });
  });

  it("reprojects semantic state inputs when focus changes", () => {
    const element = View({ children: Text({ text: "focus me" }) });
    const first = requireResult(
      lowerSemanticTreeWithMetadata(element, {
        baseRevision: null,
        revision: 1n,
        sessionGeneration: 9n,
        viewport: { columns: 20, rows: 4 },
      }),
    );
    const focused = requireResult(
      lowerSemanticTreeWithMetadata(element, {
        baseRevision: 1n,
        focusedNodeId: firstSceneNodeId(first.scene),
        revision: 2n,
        sessionGeneration: 9n,
        viewport: { columns: 20, rows: 4 },
      }),
    );

    expect(focused.scene.nodes).not.toBe(first.scene.nodes);
    expect(focused.scene.revision).toBe("2");
  });

  it("resolves viewport elements from the renderer-owned dimensions", () => {
    const element = createViewportElement(({ viewport }) =>
      Text({ text: `${String(viewport.columns)}x${String(viewport.rows)}` }),
    );
    const rendered = requireResult(
      lowerSemanticTreeWithMetadata(element, {
        baseRevision: null,
        revision: 1n,
        sessionGeneration: 1n,
        viewport: { columns: 20, rows: 4 },
      }),
    );

    expect(rendered.scene.nodes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ props: { kind: "text", text: "20x4", selectable: false } }),
      ]),
    );
  });

  it("enumerates the same portal and synthetic IDs as semantic projection", () => {
    const element = Portal({
      target: "popup",
      children: View({ id: "anchor", children: Text({ text: "menu" }) }),
    });
    const projected = requireResult(
      lowerSemanticTreeWithMetadata(element, {
        baseRevision: null,
        revision: 1n,
        sessionGeneration: 1n,
        viewport: { columns: 20, rows: 4 },
      }),
    );

    expect(new Set(projected.scene.nodes.map((node) => node.id))).toEqual(
      collectSceneNodeIds(element),
    );
  });

  it("does not silently truncate deep identity enumeration", () => {
    let element: UIElement = Text({ text: "leaf" });
    for (let depth = 0; depth < 300; depth += 1) element = View({ children: element });

    expect(collectSceneNodeIds(element)).toHaveProperty("size", 301);
  });

  it("skips cyclic back-edges while preserving authored IDs outside the cycle", () => {
    const children: UIElement[] = [];
    const root = {
      kind: "view" as const,
      key: null,
      props: Object.freeze({}),
      children,
    } satisfies UIElement;
    const authored = View({ id: "outside-cycle" });
    children.push(root, authored);

    const ids = collectSceneNodeIds(root);
    expect(ids).toHaveProperty("size", 2);
    for (const id of collectSceneNodeIds(authored)) expect(ids).toContain(id);

    const projected = lowerSemanticTreeWithMetadata(root, {
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: { columns: 20, rows: 4 },
    });
    expect(projected.ok).toBe(false);
  });

  it("rejects a viewport factory that recreates its own source", () => {
    const sourceRef: { current: UIElement | undefined } = { current: undefined };
    const source = createViewportElement(() =>
      View({ children: requireElement(sourceRef.current) }),
    );
    sourceRef.current = source;

    const result = lowerSemanticTreeWithMetadata(source, {
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: { columns: 20, rows: 4 },
    });
    expect(result.ok).toBe(false);
  });

  it("retains viewport factories when a component result receives a key", () => {
    const responsive = jsx(
      (_props: Readonly<object>) =>
        createViewportElement(({ viewport }) =>
          Text({ text: `${String(viewport.columns)} columns` }),
        ),
      {},
      "responsive",
    );
    const options = {
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: { columns: 20, rows: 4 },
    } as const;
    const narrow = requireResult(lowerSemanticTreeWithMetadata(responsive, options));
    const wide = requireResult(
      lowerSemanticTreeWithMetadata(responsive, {
        ...options,
        baseRevision: 1n,
        revision: 2n,
        viewport: { columns: 40, rows: 4 },
      }),
    );

    expect(hasTextNode(narrow.scene.nodes, "20 columns")).toBe(true);
    expect(hasTextNode(wide.scene.nodes, "40 columns")).toBe(true);
  });

  it("scopes repeated keyed descendants by their parent path", () => {
    const element = View({ children: [keyedView("one"), keyedView("two")] });
    const result = lowerSemanticTreeWithMetadata(element, {
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: { columns: 40, rows: 8 },
    });
    expect(result.ok).toBe(true);
  });

  it("retains keyed node identity when siblings reorder", () => {
    const options = {
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: { columns: 40, rows: 8 },
    } as const;
    const first = requireResult(
      lowerSemanticTreeWithMetadata(
        View({ children: [keyedText("a", "A"), keyedText("b", "B")] }),
        options,
      ),
    );
    const second = requireResult(
      lowerSemanticTreeWithMetadata(
        View({ children: [keyedText("b", "B"), keyedText("a", "A")] }),
        options,
      ),
    );
    const firstIds = new Map(
      first.scene.nodes.filter(isTextNode).map((node) => [node.props.text, node.id]),
    );
    const secondIds = new Map(
      second.scene.nodes.filter(isTextNode).map((node) => [node.props.text, node.id]),
    );
    expect(secondIds.get("A")).toBe(firstIds.get("A"));
    expect(secondIds.get("B")).toBe(firstIds.get("B"));
  });

  it("creates immutable keyed semantic elements for the reference shell", () => {
    const shell = jsxs(
      View,
      {
        label: "app shell",
        children: [
          jsx(Text, { text: "navbar" }, "navbar"),
          jsx(
            ScrollArea,
            { offsetRow: 2, children: jsx(Text, { text: "list" }, "list") },
            "list-area",
          ),
          jsx(
            Portal,
            { target: "modal-layer", children: jsx(Overlay, { layer: "modal" }) },
            "modal",
          ),
        ],
      },
      "shell",
    );
    const chart = jsx(CustomSurface, { protocol: "chart/0.1", alt: "chart summary" }, "chart");

    expect(shell).toMatchObject({ kind: "view", key: "shell", props: { label: "app shell" } });
    expect(shell.children.map((child) => child.key)).toEqual(["navbar", "list-area", "modal"]);
    expect(chart).toMatchObject({ kind: "custom-surface", props: { protocol: "chart/0.1" } });
    expect(Object.isFrozen(shell)).toBe(true);
    expect(Object.isFrozen(shell.children)).toBe(true);
    expect(jsxDEV(Text, { text: "dev" }, "dev", true).key).toBe("dev");
  });

  it("supports compiler fallback children and keys without changing legacy factory calls", () => {
    const { component: Probe, received } = createKeyProbe();
    const child = jsx(Text, { text: "fallback child" });
    const secondChild = jsx(Text, { text: "second fallback child" });
    const spread = { label: "spread", children: child, key: "spread" };
    const keyed = createElementFallback(Probe, { ...spread, key: "after" }, child, secondChild);

    expect(keyed).toMatchObject({
      kind: "view",
      key: "after",
      props: { label: "probe" },
      children: [child, secondChild],
    });
    expect(received.current).toMatchObject({ label: "spread", children: [child, secondChild] });
    expect(received.current).not.toHaveProperty("key");
    expect(componentIdentityFor(keyed)).toBe(Probe);

    const propsChildren = createElementFallback(Probe, { label: "props child", children: child });
    expect(propsChildren.children).toEqual([child]);

    const opaqueSpread: Readonly<object> = spread;
    const beforeSpread = createElementFallback(
      Probe,
      { key: "before", ...opaqueSpread },
      secondChild,
    );
    expect(beforeSpread.key).toBe("spread");
    expect(beforeSpread.children).toEqual([secondChild]);

    const nullProps = createElementFallback(Probe, null, child, secondChild);
    expect(nullProps).toMatchObject({ key: null, children: [child, secondChild] });

    const fragment = createElementFallback(Fragment, { key: 0 }, child, secondChild);
    expect(fragment).toMatchObject({
      kind: "fragment",
      key: "0",
      props: {},
      children: [child, secondChild],
    });
    expect(fragment.props).not.toHaveProperty("key");

    const intrinsic = createElementFallback(
      "view",
      { label: "intrinsic", key: "intrinsic" },
      "one",
      "two",
    );
    expect(intrinsic).toMatchObject({
      kind: "view",
      key: "intrinsic",
      props: { label: "intrinsic" },
      children: [
        { kind: "text", props: { text: "one" } },
        { kind: "text", props: { text: "two" } },
      ],
    });

    const customPaint = createElementFallback("custom-paint", { node: null, key: "paint" });
    expect(customPaint).toMatchObject({ kind: "custom-paint", key: "paint" });
    expect(customPaint.props).not.toHaveProperty("key");

    const legacy = createElement(
      "view",
      { label: "legacy", key: "user-key" },
      child,
      "legacy-identity",
    );
    expect(legacy).toMatchObject({
      kind: "view",
      key: "legacy-identity",
      props: { label: "legacy", key: "user-key" },
      children: [child],
    });

    const legacyArray = createElement("view", { key: "user-key" }, [child, secondChild], "legacy");
    expect(legacyArray).toMatchObject({
      kind: "view",
      key: "legacy",
      props: { key: "user-key" },
      children: [child, secondChild],
    });
  });

  it("rejects over-limit explicit variadic children before calling a component", () => {
    let invoked = false;
    const IgnoreChildren = (): UIElement => {
      invoked = true;
      return View({ label: "ignored children" });
    };
    const overLimitChildren = Array.from({ length: 65_537 }, () => "child");

    expect(() => createElementFallback(IgnoreChildren, {}, overLimitChildren)).toThrow(
      "children must be text, UIElements, or bounded child arrays",
    );
    expect(invoked).toBe(false);
  });

  it.each([
    { name: "numeric zero", props: { label: "zero", key: 0 }, expectedKey: "0" },
    { name: "null", props: { label: "null", key: null }, expectedKey: null },
    { name: "absent", props: { label: "unkeyed" }, expectedKey: null },
  ])("normalizes compiler key identity ($name)", ({ props, expectedKey }) => {
    const { component, received } = createKeyProbe();
    const element = createElementFallback(component, props);

    expect(element.key).toBe(expectedKey);
    expect(received.current).not.toHaveProperty("key");
  });

  it.each([
    { name: "string", key: "legacy", expectedKey: "legacy" },
    { name: "number", key: 0, expectedKey: "0" },
    { name: "bigint", key: 12n, expectedKey: "12" },
  ])("preserves legacy fourth-key coercion for $name", ({ key, expectedKey }) => {
    expect(createElement("view", {}, undefined, key).key).toBe(expectedKey);
  });

  it("preserves legacy object-key coercion and props-before-key error precedence", () => {
    const objectKey = { toString: () => "legacy-object-key" };
    const objectKeyed: unknown = Reflect.apply(createElement, undefined, [
      "view",
      {},
      undefined,
      objectKey,
    ]);
    expect(objectKeyed).toMatchObject({ key: "legacy-object-key" });

    const invalidProps = { invalid: () => undefined };
    const throwingKey = {
      toString: () => {
        throw new Error("legacy key coercion");
      },
    };
    expect(() => {
      Reflect.apply(createElement, undefined, ["view", {}, undefined, throwingKey]);
    }).toThrow("legacy key coercion");
    expect(() => {
      Reflect.apply(createElement, undefined, ["view", invalidProps, undefined, throwingKey]);
    }).toThrow("props must contain bounded terminal-safe values");
  });

  const circularSelf: { self?: unknown } = {};
  circularSelf.self = circularSelf;

  it.each([
    { name: "undefined ESM this", self: undefined },
    { name: "circular this", self: circularSelf },
  ])("strips Oxc development metadata ($name)", ({ self }) => {
    const received: { current: Readonly<object> | null } = { current: null };
    const forwarder = (props: Readonly<object>): UIElement => {
      received.current = props;
      return createElement("view", props);
    };
    const source = {
      fileName: "/private/tmp/sytui-jsx-fallback.tsx",
      lineNumber: 1,
      columnNumber: 1,
    };
    const element = createElementFallback(forwarder, {
      label: "forwarded",
      key: "dev",
      __self: self,
      __source: source,
    });

    expect(element).toMatchObject({ kind: "view", key: "dev", props: { label: "forwarded" } });
    expect(received.current).not.toHaveProperty("key");
    expect(received.current).not.toHaveProperty("__self");
    expect(received.current).not.toHaveProperty("__source");
    expect(JSON.stringify(element)).not.toContain(source.fileName);
  });

  it("mounts complete revisions and keeps handles semantic and backend-free", () => {
    const state = sourceWithState({ value: "first" });
    const app = mount(state.source, { sessionGeneration: 7n });
    const handle = app.handle("input");

    expect(app.snapshot).toMatchObject({ sessionGeneration: 7n, revision: 1n, status: "active" });
    expect(handle.focus()).toEqual({ ok: true, value: null });
    expect(handle.scrollTo(2, 1)).toEqual({ ok: true, value: null });
    expect(handle.command("input.focus")).toEqual({ ok: true, value: null });
    expect(state.source.render(state.source.getSnapshot())).toMatchObject({ kind: "view" });
    state.update({ value: "second" });
    expect(app.snapshot).toMatchObject({ revision: 2n, state: { value: "second" } });
    const projected = requireResult(
      lowerSemanticTreeWithMetadata(app.element, {
        baseRevision: 1n,
        revision: app.revision,
        sessionGeneration: app.sessionGeneration,
        viewport: { columns: 20, rows: 4 },
      }),
    );
    expect(projected.scene).toMatchObject({ baseRevision: "1", revision: "2" });
    expect(projected.scene.nodes).toHaveLength(3);
    expect(projected.nativeRoot.children).toMatchObject([
      { props: { text: "second" } },
      { props: { value: "second", text: "second" } },
    ]);
    expect(app.drainRequests().map((request) => request.kind)).toEqual([
      "focus",
      "scroll",
      "command",
    ]);
    expect(app.dispose()).toEqual({ ok: true, value: null });
    expect(handle.focus()).toMatchObject({ ok: false, error: { code: "mount-disposed" } });
  });

  it("supplies the configured viewport to initial and refreshed source renders", () => {
    const viewports: Array<Readonly<{ readonly columns: number; readonly rows: number }>> = [];
    let state = "first";
    const subscription: { listener: (() => void) | null } = { listener: null };
    const source: AppSource<string> = {
      getSnapshot: () => state,
      subscribe: (next) => {
        subscription.listener = next;
        return () => {
          subscription.listener = null;
        };
      },
      render: (value, context) => {
        viewports.push(requireRenderContext(context).viewport);
        return jsx(Text, { text: value });
      },
      dispose: () => undefined,
    };
    const app = mount(source, { viewport: { columns: 20, rows: 4 } });

    state = "second";
    subscription.listener?.();

    expect(viewports).toEqual([
      { columns: 20, rows: 4 },
      { columns: 20, rows: 4 },
    ]);
    expect(app.snapshot.state).toBe("second");
    app.dispose();
  });

  it("rejects unsafe semantic props and supports keyed editor input", () => {
    expect(unsafeElement).toThrowError("props must contain bounded terminal-safe values");
    const editor = jsx(Input, { value: "draft", placeholder: "write", multiline: true }, "editor");
    expect(editor).toMatchObject({
      kind: "input",
      key: "editor",
      props: { value: "draft", placeholder: "write", multiline: true },
    });
  });

  it("rejects unknown and over-limit symbol props", () => {
    const unknown = Symbol("unknown");
    expect(() => jsx("view", { [unknown]: () => undefined })).toThrowError(
      "props contain an unsupported symbol property",
    );
    const overLimit: Record<PropertyKey, unknown> = {};
    overLimit[Symbol("first")] = true;
    overLimit[Symbol("second")] = true;
    expect(() => jsx("view", overLimit)).toThrowError(
      "props contain too many internal symbol properties",
    );
  });

  it("admits checkbox, radio, and switch semantic roles with state", () => {
    const checkbox = jsx(Text, {
      text: "[x] Use cache",
      semantics: { role: "checkbox", state: { checked: true, disabled: true } },
    });
    const radio = jsx(Text, {
      text: "(*) Fast",
      semantics: { role: "radio", state: { checked: true, selected: true } },
    });
    const switchControl = jsx(Text, {
      text: "[on] Notifications",
      semantics: { role: "switch", state: { checked: true } },
    });

    expect(checkbox.props).toMatchObject({
      semantics: { role: "checkbox", state: { checked: true, disabled: true } },
    });
    const scene = requireResult(
      lowerSemanticTree(jsxs(View, { children: [checkbox, radio, switchControl] }), {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 40, rows: 4 },
      }),
    );
    expect(scene.spec.revision).toBe(SYTUI_CORE_REVISION);
    expect(scene.nodes.slice(1).map((node) => node.semantics)).toMatchObject([
      { role: "checkbox", state: { checked: true, disabled: true } },
      { role: "radio", state: { checked: true, selected: true } },
      { role: "switch", state: { checked: true } },
    ]);
  });

  it("projects named semantic props into a validated SceneSnapshot", () => {
    const result = lowerSemanticTree(
      jsxs(View, {
        id: "shell",
        children: [
          jsx(Text, {
            id: "heading",
            text: "SyTUI",
            semantics: { role: "heading", name: "SyTUI" },
          }),
          jsx(Text, { id: "rule", text: "────", glyph: "horizontal" }),
          jsx(Input, {
            id: "editor",
            value: "draft",
            style: { interaction: { focusable: true } },
            semantics: { role: "textbox", name: "editor" },
            bindings: [
              {
                commandId: "editor.focus",
                keyboardRoutes: [{ keys: ["Tab"] }],
                pointerRoutes: [{ gesture: "activate", button: "primary" }],
              },
            ],
          }),
        ],
      }),
      {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 40, rows: 8 },
      },
    );

    const scene = requireResult(result);
    expect(scene.spec).toEqual({
      contractId: SYTUI_CORE_CONTRACT_ID,
      revision: SYTUI_CORE_REVISION,
    });
    expect(scene.nodes.map((node) => node.kind)).toEqual(["View", "Text", "Text", "Input"]);
    expect(scene.nodes[2]?.props).toMatchObject({ kind: "text", glyph: "horizontal" });
    expect(scene.nodes[1]?.semantics).toMatchObject({ role: "heading", name: "SyTUI" });
    expect(scene.nodes[3]?.bindings).toMatchObject([
      {
        commandId: "editor.focus",
        keyboardRoutes: [{ keys: ["Tab"] }],
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      },
    ]);
  });

  it("projects JSX through semantic metadata and the native-ready tree", () => {
    const result = lowerSemanticTreeWithMetadata(
      jsxs(View, {
        children: [jsx(Text, { text: "hello" }), jsx(Input, { placeholder: "name" })],
      }),
      {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows: 4 },
      },
    );

    const projected = requireResult(result);
    expect(projected.scene.nodes).toHaveLength(3);
    expect(projected.nativeRoot.children).toMatchObject([
      { props: { text: "hello" } },
      { props: { value: "", text: "name" } },
    ]);
  });

  it("projects input value and selection offsets into semantic metadata", () => {
    const element = jsx(Input, {
      id: "editor",
      selectionStart: 1,
      selectionEnd: 2,
      value: "a界b",
    });
    const projected = requireResult(
      lowerSemanticTreeWithMetadata(element, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows: 3 },
      }),
    );
    const input = requireInputNode(projected.scene.nodes);
    expect(projected.inputSelections.get(input.id)).toEqual({
      selectionStart: 1,
      selectionEnd: 2,
    });
    expect(projected.nativeRoot.props).toMatchObject({ value: "a界b", text: "a界b" });
  });

  it("preserves empty, wide, fixed, and multiline input metadata for native layout", () => {
    const empty = jsx(Input, { id: "empty", value: "" });
    const emptyProjected = requireResult(
      lowerSemanticTreeWithMetadata(empty, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows: 3 },
      }),
    );
    expect(emptyProjected.inputSelections.size).toBe(0);
    expect(emptyProjected.nativeRoot.props).toMatchObject({ value: "", text: "" });

    const adjacent = jsxs(View, {
      style: { layout: { direction: "row" } },
      children: [jsx(Input, { id: "wide", value: "界" }), jsx(Text, { text: "next" })],
    });
    const adjacentProjected = requireResult(
      lowerSemanticTreeWithMetadata(adjacent, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows: 3 },
      }),
    );
    expect(adjacentProjected.nativeRoot.children).toMatchObject([
      { props: { value: "界", text: "界" } },
      { props: { text: "next" } },
    ]);
    expect(adjacentProjected.scene.nodes[1]?.style.layout.width).toEqual({ kind: "auto" });

    const fixed = jsx(Input, {
      id: "fixed",
      value: "abcdef",
      cursor: 6,
      style: { layout: { width: { kind: "cells", value: 4 } } },
    });
    const fixedProjected = requireResult(
      lowerSemanticTreeWithMetadata(fixed, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows: 3 },
      }),
    );
    const fixedNode = requireInputNode(fixedProjected.scene.nodes);
    expect(fixedProjected.inputSelections.get(fixedNode.id)).toEqual({ cursor: 6 });
    expect(fixedProjected.nativeRoot.props).toMatchObject({ value: "abcdef", text: "abcdef" });
    expect(fixedProjected.scene.nodes[0]?.style.layout.width).toEqual({ kind: "cells", value: 4 });

    const pasted = jsx(Input, { id: "pasted", value: "a\nb", cursor: 3 });
    const pastedProjected = requireResult(
      lowerSemanticTreeWithMetadata(pasted, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows: 3 },
      }),
    );
    const pastedNode = requireInputNode(pastedProjected.scene.nodes);
    expect(pastedProjected.inputSelections.get(pastedNode.id)).toEqual({ cursor: 3 });
    expect(pastedProjected.nativeRoot.props).toMatchObject({ value: "a\nb", text: "a\nb" });
  });

  it("rejects malformed input selection metadata at the JSX boundary", () => {
    const result = lowerSemanticTree(
      jsx(Input, { selectionStart: 3, selectionEnd: 1, value: "abc" }),
      {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows: 3 },
      },
    );
    expect(result.ok).toBe(false);
  });

  it("keeps a fixed-width wide-input native projection adjacent to a sibling", () => {
    const element = jsxs(View, {
      style: { layout: { direction: "row" } },
      children: [
        jsx(Input, {
          id: "wide-fixed",
          value: "界",
          cursor: 1,
          style: { layout: { width: { kind: "cells", value: 2 } } },
        }),
        jsx(Text, { text: "next" }),
      ],
    });
    const projected = requireResult(
      lowerSemanticTreeWithMetadata(element, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows: 3 },
      }),
    );
    expect(projected.nativeRoot.children).toMatchObject([
      { props: { value: "界", text: "界" } },
      { props: { text: "next" } },
    ]);
    expect(projected.scene.nodes[1]?.style.layout.width).toEqual({ kind: "cells", value: 2 });
  });

  it("carries a typed style environment into semantic style metadata", () => {
    const element = jsx(Text, {
      text: "styled",
      style: {
        paint: { background: "surface", emphasis: ["bold"], foreground: "cyan" },
      },
    });
    const options = {
      sessionGeneration: 1n,
      revision: 1n,
      baseRevision: null,
      viewport: { columns: 20, rows: 4 },
    } as const;
    const normal = requireResult(lowerSemanticTreeWithMetadata(element, options));
    const plain = requireResult(
      lowerSemanticTreeWithMetadata(element, {
        ...options,
        styleEnvironment: { ascii: true, noColor: true },
      }),
    );

    expect(normal.scene.nodes[0]?.style).toMatchObject({
      paint: { background: "surface", emphasis: ["bold"], foreground: "cyan" },
    });
    expect(plain.scene.nodes[0]?.style).toMatchObject({
      paint: { background: "default", emphasis: ["bold"], foreground: "default" },
    });
  });

  it("keeps named glyph roles separate from authored Unicode text", () => {
    const authored = jsx(Text, { text: "────" });
    const semantic = jsx(Text, { text: "────", glyph: "horizontal" });
    const customName: UIThemeGlyphName = "brand-divider";
    const custom = jsx(Text, { text: "╞", glyph: customName });

    const authoredScene = requireResult(
      lowerSemanticTree(authored, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows: 2 },
      }),
    );
    const semanticScene = requireResult(
      lowerSemanticTree(semantic, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows: 2 },
      }),
    );
    const customScene = requireResult(
      lowerSemanticTree(custom, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows: 2 },
      }),
    );

    expect(authoredScene.nodes[0]?.props).toEqual({
      kind: "text",
      selectable: false,
      text: "────",
    });
    expect(semanticScene.nodes[0]?.props).toMatchObject({
      glyph: "horizontal",
      text: "────",
    });
    expect(customScene.nodes[0]?.props).toMatchObject({ glyph: "brand-divider", text: "╞" });
  });

  it("accepts an immutable custom theme registry in semantic options", () => {
    const theme = {
      id: "test-theme",
      mode: "dark",
      colorDepth: "truecolor",
      tokens: { default: "default" },
      glyphs: {
        horizontal: { unicode: "╴", ascii: "-" },
        brandDivider: { unicode: "╞", ascii: "=" },
      },
    } as const;
    const rendered = requireResult(
      lowerSemanticTreeWithMetadata(jsx(Text, { text: "╞", glyph: "brandDivider" }), {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows: 2 },
        theme,
      }),
    );
    const ascii = requireResult(
      lowerSemanticTreeWithMetadata(jsx(Text, { text: "╞", glyph: "brandDivider" }), {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows: 2 },
        styleEnvironment: { ascii: true },
        theme,
      }),
    );
    const authoredAscii = requireResult(
      lowerSemanticTreeWithMetadata(jsx(Text, { text: "╞" }), {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows: 2 },
        styleEnvironment: { ascii: true },
        theme,
      }),
    );

    expect(rendered.scene.nodes[0]?.props).toMatchObject({ glyph: "brandDivider", text: "╞" });
    expect(rendered.nativeRoot.props).toMatchObject({ glyph: "brandDivider", text: "╞" });
    expect(ascii.scene.nodes[0]?.props).toMatchObject({ glyph: "brandDivider", text: "╞" });
    expect(ascii.nativeRoot.props).toMatchObject({ glyph: "brandDivider", text: "╞" });
    expect(authoredAscii.scene.nodes[0]?.props).toEqual({
      kind: "text",
      selectable: false,
      text: "╞",
    });
  });
});
