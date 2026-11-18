import { describe, expect, it } from "vitest";

import { componentIdentityFor } from "../../src/jsx/elements.ts";
import {
  CustomSurface,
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
  type UIChild,
  type UIElement,
} from "../../src/jsx/index.ts";
import { omitUndefined } from "../../src/runtime/optional.ts";

type ProbeProps = Readonly<{ readonly label?: string; readonly children?: UIChild }>;

function unsafeElement(): UIElement {
  return jsx("text", { value: () => "not serializable" });
}

function createKeyProbe(): Readonly<{
  readonly component: (props: ProbeProps) => UIElement;
  readonly received: { readonly current: ProbeProps | null };
}> {
  const received: { current: ProbeProps | null } = { current: null };
  const component = (props: ProbeProps): UIElement => {
    received.current = props;
    return View(omitUndefined({ label: "probe", children: props.children }));
  };
  return { component, received };
}

describe("SyTUI native JSX runtime", () => {
  it("creates immutable keyed semantic elements for the reference shell", () => {
    const shell = jsx(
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

    const fallbackKeyed = createElementFallback("view", { key: "keyed" });
    expect(fallbackKeyed).toMatchObject({ kind: "view", key: "keyed" });
    expect(fallbackKeyed.props).not.toHaveProperty("key");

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
});
