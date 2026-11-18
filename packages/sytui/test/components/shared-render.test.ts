import { createElement, createRef, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  chain,
  dataAttrs,
  mergeProps,
  mergeRefs,
  toIntrinsicProps,
  useRenderProps,
  type RenderValues,
  type ResolvedRenderProps,
  type UseRenderPropsInput,
} from "../../src/components/shared/index.ts";
import { mount, unmountAll } from "./support.ts";
import { omitUndefined } from "../../src/runtime/optional.ts";

describe("dataAttrs", () => {
  it('emits "true" for a set flag and nothing for an unset one', () => {
    expect(
      dataAttrs(omitUndefined({ isHovered: true, isPressed: false, isFocused: undefined })),
    ).toEqual({
      "data-hovered": "true",
    });
  });

  it("names every flag after its render prop", () => {
    const all = dataAttrs({
      isHovered: true,
      isPressed: true,
      isFocused: true,
      isFocusVisible: true,
      isFocusWithin: true,
      isDisabled: true,
      isSelected: true,
      isIndeterminate: true,
      isInvalid: true,
      isReadOnly: true,
      isRequired: true,
      isEmpty: true,
      isDragging: true,
      isPending: true,
    });
    expect(Object.keys(all).toSorted()).toEqual(
      [
        "data-disabled",
        "data-dragging",
        "data-empty",
        "data-focus-visible",
        "data-focus-within",
        "data-focused",
        "data-hovered",
        "data-indeterminate",
        "data-invalid",
        "data-pending",
        "data-pressed",
        "data-readonly",
        "data-required",
        "data-selected",
      ].toSorted(),
    );
    expect(Object.values(all).every((value) => value === "true")).toBe(true);
  });

  it("carries the value of orientation and state, and omits an empty state", () => {
    expect(dataAttrs({ orientation: "vertical", state: "open" })).toEqual({
      "data-orientation": "vertical",
      "data-state": "open",
    });
    expect(dataAttrs({ state: "" })).toEqual({});
  });
});

/** `useRenderProps` is a hook: run it in the render of a mounted component. */
async function resolve(input: UseRenderPropsInput<RenderValues>): Promise<ResolvedRenderProps> {
  let resolved: ResolvedRenderProps | undefined;
  const Probe = (): ReactElement => {
    resolved = useRenderProps(input);
    return createElement("text", null, "x");
  };
  await mount(createElement(Probe));
  if (resolved === undefined) throw new Error("the probe did not render");
  return resolved;
}

describe("useRenderProps", () => {
  afterEach(unmountAll);

  it("lets the default className stand and replaces it with a string", async () => {
    expect((await resolve({ values: {}, defaultClassName: "a" })).className).toBe("a");
    expect((await resolve({ values: {}, defaultClassName: "a", className: "b" })).className).toBe(
      "b",
    );
  });

  it("calls function className, style and children with the render values and the defaults", async () => {
    const resolved = await resolve({
      values: { isHovered: true },
      defaultClassName: "base",
      defaultStyle: { width: 3 },
      defaultChildren: "default",
      className: ({ isHovered, defaultClassName }) =>
        [defaultClassName, String(isHovered)].join(" "),
      style: ({ isHovered, defaultStyle }) => ({ ...defaultStyle, flexGrow: Number(isHovered) }),
      children: ({ isHovered, defaultChildren }) => [defaultChildren, String(isHovered)],
    });
    expect(resolved.className).toBe("base true");
    expect(resolved.style).toEqual({ width: 3, flexGrow: 1 });
    expect(resolved.children).toEqual(["default", "true"]);
    expect(resolved["data-hovered"]).toBe("true");
  });

  it("falls back to the defaults for undefined props", async () => {
    const resolved = await resolve({
      values: {},
      defaultChildren: "kid",
      defaultStyle: { width: 1 },
    });
    expect(resolved.children).toBe("kid");
    expect(resolved.style).toEqual({ width: 1 });
    expect(resolved.className).toBeUndefined();
  });
});

describe("toIntrinsicProps", () => {
  it("keeps the allow-listed host props and drops everything else", () => {
    const ref = createRef<unknown>();
    const onPress = vi.fn<() => void>();
    expect(
      toIntrinsicProps({
        id: "x",
        role: "group",
        className: "c",
        ref,
        onPress,
        isDisabled: true,
        excludeFromTabOrder: true,
        value: 0.5,
        slot: "description",
        orientation: "vertical",
        validate: () => null,
      }),
    ).toEqual({
      id: "x",
      role: "group",
      className: "c",
      ref,
      onPress,
      isDisabled: true,
      excludeFromTabOrder: true,
    });
  });

  it("stringifies numeric aria and data values and drops fractions, arrays and objects", () => {
    expect(
      toIntrinsicProps({
        "aria-valuenow": 3,
        "aria-valuemax": 0.5,
        "aria-label": "x",
        "aria-describedby": ["a"],
        "data-n": 2,
        "data-obj": {},
        "aria-busy": true,
      }),
    ).toEqual({
      "aria-valuenow": "3",
      "aria-valuemax": "0.5",
      "aria-label": "x",
      "aria-busy": true,
      "data-n": "2",
    });
  });

  it('never emits data-x="false": an unset data attribute is absent', () => {
    expect(toIntrinsicProps({ "data-pressed": false, "data-hovered": "true" })).toEqual({
      "data-hovered": "true",
    });
  });

  it("drops function children and handlers that are not functions, accepts extras by name", () => {
    expect(
      toIntrinsicProps({ children: () => "x", onPress: "no", placeholder: "p" }, ["placeholder"]),
    ).toEqual({
      placeholder: "p",
    });
    expect(toIntrinsicProps({ children: "kid" })).toEqual({ children: "kid" });
  });
});

describe("prop helpers", () => {
  it("chain runs every defined callback in order with the same arguments", () => {
    const order: string[] = [];
    chain<[string]>(
      (value) => order.push(`a${value}`),
      undefined,
      (value) => order.push(`b${value}`),
    )("1");
    expect(order).toEqual(["a1", "b1"]);
  });

  it("mergeProps chains handlers, joins className, merges style and lets b win otherwise", () => {
    const calls: string[] = [];
    type Bag = {
      onPress?: () => void;
      className?: string;
      style?: { width?: number; height?: number };
      id?: string;
      title?: string | undefined;
    };
    const merged = mergeProps<Bag, Bag>(
      {
        onPress: () => calls.push("a"),
        className: "x",
        style: { width: 1 },
        id: "a",
        title: "keep",
      },
      {
        onPress: () => calls.push("b"),
        className: "y",
        style: { height: 2 },
        id: "b",
        title: undefined,
      },
    );
    merged.onPress?.();
    expect(calls).toEqual(["a", "b"]);
    expect(merged).toMatchObject({
      className: "x y",
      style: { width: 1, height: 2 },
      id: "b",
      title: "keep",
    });
  });

  it("mergeRefs fills function and object refs, and is undefined without refs", () => {
    const object = createRef<string>();
    const fn = vi.fn<(value: string | null) => void>();
    mergeRefs<string>(object, fn, undefined)?.("v");
    expect(object.current).toBe("v");
    expect(fn).toHaveBeenCalledWith("v");
    expect(mergeRefs<string>(undefined)).toBeUndefined();
    expect(mergeRefs<string>(fn)).toBe(fn);
  });
});
