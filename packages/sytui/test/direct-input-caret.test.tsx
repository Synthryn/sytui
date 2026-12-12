import { createElement, useState, type ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { createFixture, h, type DirectFixture } from "./direct-events-helpers.ts";
import { decode } from "./react/direct-helpers.ts";

const seen = new WeakMap<DirectFixture, Map<bigint, Map<string, unknown>>>();

/** The native `input*` properties of the input `id` as of the operations pending now. */
function caretProps(fixture: DirectFixture, id: string): Map<string, unknown> {
  const nodes = seen.get(fixture) ?? new Map<bigint, Map<string, unknown>>();
  seen.set(fixture, nodes);
  const commit = fixture.root.take();
  if (commit !== null) {
    for (const operation of decode(commit)) {
      if (operation.kind !== "set-property" && operation.kind !== "remove-property") continue;
      if (!operation.name.startsWith("input")) continue;
      const props = nodes.get(operation.handle.node) ?? new Map<string, unknown>();
      nodes.set(operation.handle.node, props);
      if (operation.kind === "set-property") props.set(operation.name, operation.value.value);
      else props.delete(operation.name);
    }
  }
  const node = fixture.node(id);
  const props = nodes.get(node) ?? new Map<string, unknown>();
  nodes.set(node, props);
  return props;
}

function Field(props: { readonly initial: string }): ReactElement {
  const [value, setValue] = useState(props.initial);
  return h("input", { id: "in", value, onChange: setValue });
}

/** The field under test first (it takes the initial focus), a second input after it. */
function page(initial: string): ReactElement {
  return h("view", null, createElement(Field, { initial }), h("input", { id: "other", value: "" }));
}

describe("direct input caret", () => {
  it("is hidden while an input is not focused and sends nothing when idle", () => {
    const fixture = createFixture();
    fixture.render(page("abc"));
    const other = caretProps(fixture, "other");
    expect(other.has("inputCursor")).toBe(false);
    expect(other.get("inputFocused")).not.toBe(true);
    expect(fixture.root.take()).toBeNull();
  });

  it("shows in the input that has focus, counting bytes, and hides on blur", async () => {
    const fixture = createFixture();
    fixture.render(page("héllo"));
    const props = caretProps(fixture, "in");
    expect(props.get("inputFocused")).toBe(true);
    // "héllo" is six UTF-8 bytes: native offsets are bytes, the controller counts UTF-16 units.
    expect(props.get("inputCursor")).toBe(6n);
    await fixture.key("Home");
    expect(caretProps(fixture, "in").get("inputCursor")).toBe(0n);
    await fixture.key("Tab");
    caretProps(fixture, "in");
    expect(props.get("inputFocused")).toBe(false);
    expect(props.has("inputCursor")).toBe(false);
    expect(props.has("inputSelectionStart")).toBe(false);
    const other = caretProps(fixture, "other");
    expect(other.get("inputFocused")).toBe(true);
    expect(other.get("inputCursor")).toBe(0n);
    expect(fixture.root.take()).toBeNull();
  });

  it("follows typing and moving", async () => {
    const fixture = createFixture();
    fixture.render(page(""));
    const props = caretProps(fixture, "in");
    expect(props.get("inputCursor")).toBe(0n);
    await fixture.key("é");
    expect(caretProps(fixture, "in").get("inputCursor")).toBe(2n);
    await fixture.key("x");
    expect(caretProps(fixture, "in").get("inputCursor")).toBe(3n);
    await fixture.key("ArrowLeft");
    expect(caretProps(fixture, "in").get("inputCursor")).toBe(2n);
    await fixture.key("Home");
    expect(caretProps(fixture, "in").get("inputCursor")).toBe(0n);
  });

  it("carries the selection", async () => {
    const fixture = createFixture();
    fixture.render(page("abcd"));
    const props = caretProps(fixture, "in");
    await fixture.key("ArrowLeft", "press", ["shift"]);
    await fixture.key("ArrowLeft", "press", ["shift"]);
    caretProps(fixture, "in");
    expect(props.get("inputCursor")).toBe(2n);
    expect(props.get("inputSelectionStart")).toBe(2n);
    expect(props.get("inputSelectionEnd")).toBe(4n);
  });

  it("stays inside the text when the app shortens it", () => {
    const fixture = createFixture();
    const setter: { current: (value: string) => void } = { current: () => undefined };
    const Shrinking = (): ReactElement => {
      const [value, setValue] = useState("abcdef");
      setter.current = setValue;
      return h("input", { id: "in", value });
    };
    fixture.render(createElement(Shrinking));
    const props = caretProps(fixture, "in");
    expect(props.get("inputCursor")).toBe(6n);
    fixture.root.flushSync(() => setter.current("ab"));
    expect(caretProps(fixture, "in").get("inputCursor")).toBe(2n);
  });

  it("moves to the end when the app replaces the text, like a DOM value assignment", async () => {
    const fixture = createFixture();
    const setter: { current: (value: string) => void } = { current: () => undefined };
    const Replaced = (): ReactElement => {
      const [value, setValue] = useState("see @alp");
      setter.current = setValue;
      return h("input", { id: "in", value, onChange: setValue });
    };
    fixture.render(createElement(Replaced));
    caretProps(fixture, "in");
    await fixture.key("Home");
    expect(caretProps(fixture, "in").get("inputCursor")).toBe(0n);
    fixture.root.flushSync(() => setter.current("see @alpha.txt "));
    // The commit that carries the new text carries the caret too: no later frame moves it.
    expect(caretProps(fixture, "in").get("inputCursor")).toBe(15n);
    // The next keystroke goes at the new caret, and an ordinary edit is not mistaken for a replacement.
    await fixture.key("!");
    expect(caretProps(fixture, "in").get("inputCursor")).toBe(16n);
    await fixture.key("Home");
    await fixture.key("x");
    expect(caretProps(fixture, "in").get("inputCursor")).toBe(1n);
  });

  it("shows no caret in a read-only input, which still takes focus and keys but is not edited", async () => {
    const fixture = createFixture();
    const changes: string[] = [];
    const keys: string[] = [];
    fixture.render(
      h("input", {
        id: "ro",
        readOnly: true,
        value: "abc",
        onChange: (value: string) => changes.push(value),
        onKeyDown: (event: { key: string }) => keys.push(event.key),
      }),
    );
    const props = caretProps(fixture, "ro");
    expect(props.get("inputFocused")).not.toBe(true);
    expect(props.has("inputCursor")).toBe(false);
    await fixture.key("ArrowRight");
    await fixture.key("x");
    expect(keys).toEqual(["ArrowRight", "x"]);
    expect(changes).toEqual([]);
    expect(caretProps(fixture, "ro").has("inputCursor")).toBe(false);
  });
});
