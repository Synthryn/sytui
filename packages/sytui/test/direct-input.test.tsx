import type { InputPasteEvent, InputTextEvent } from "../src/host/index.ts";
import { createElement, useState, type ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { createFixture, h, type DirectFixture } from "./direct-events-helpers.ts";

/** The native text of the input with this id. */
function textOf(fixture: DirectFixture, id: string): string {
  const instance = fixture.graph.resolve(fixture.node(id));
  if (instance === undefined) throw new Error(`no instance for ${id}`);
  return instance.text ?? "";
}

/** Routes a parser record (text, paste, composition) the way the facade's record path does. */
function record(
  fixture: DirectFixture,
  event: Omit<InputTextEvent, "routeGeneration"> | Omit<InputPasteEvent, "routeGeneration">,
): boolean {
  return fixture.events.preRouteRecord({
    sequence: "1",
    routeGeneration: "native-1",
    event: { routeGeneration: "native-1", ...event },
    target: null,
  });
}

/** A controlled input whose state setter only takes the edits `accept` allows. */
function field(
  changes: string[],
  initial: string,
  accept: (next: string) => boolean = () => true,
): ReactElement {
  const Field = (): ReactElement => {
    const [value, setValue] = useState(initial);
    return h("input", {
      id: "in",
      value,
      placeholder: "type",
      onChange: (next: string) => {
        changes.push(next);
        if (accept(next)) setValue(next);
      },
    });
  };
  return h("view", null, createElement(Field));
}

async function setup(initial: string, accept?: (next: string) => boolean) {
  const fixture = createFixture();
  const changes: string[] = [];
  fixture.render(field(changes, initial, accept));
  await fixture.key("Tab");
  return { fixture, changes };
}

describe("direct input", () => {
  it("shows the placeholder while empty", () => {
    const fixture = createFixture();
    fixture.render(h("view", null, h("input", { id: "in", value: "", placeholder: "type" })));
    expect(textOf(fixture, "in")).toBe("type");
  });

  it("reports each typed character and shows the re-rendered value", async () => {
    const { fixture, changes } = await setup("");
    await fixture.key("a");
    await fixture.key("b");
    expect(changes).toEqual(["a", "ab"]);
    expect(textOf(fixture, "in")).toBe("ab");
  });

  it("keeps the old text when onChange does not accept the edit", async () => {
    const { fixture, changes } = await setup("ab", () => false);
    await fixture.key("c");
    expect(changes).toEqual(["abc"]);
    expect(textOf(fixture, "in")).toBe("ab");
    await fixture.key("Backspace");
    expect(changes).toEqual(["abc", "a"]);
    expect(textOf(fixture, "in")).toBe("ab");
  });

  it("inserts pasted text at the caret", async () => {
    const { fixture, changes } = await setup("");
    expect(record(fixture, { type: "paste", text: "hello" })).toBe(true);
    expect(changes).toEqual(["hello"]);
    expect(textOf(fixture, "in")).toBe("hello");
  });

  it("moves the caret with arrows, Home and End before editing", async () => {
    const { fixture, changes } = await setup("ac");
    await fixture.key("End");
    await fixture.key("ArrowLeft");
    await fixture.key("b");
    expect(changes).toEqual(["abc"]);
    await fixture.key("Home");
    await fixture.key("x");
    await fixture.key("ArrowRight");
    await fixture.key("Delete");
    expect(changes).toEqual(["abc", "xabc", "xac"]);
    expect(textOf(fixture, "in")).toBe("xac");
  });

  it("changes nothing for Backspace at the start", async () => {
    const { fixture, changes } = await setup("ab");
    await fixture.key("Home");
    await fixture.key("Backspace");
    expect(changes).toEqual([]);
    expect(textOf(fixture, "in")).toBe("ab");
  });

  it("routes IME composition and reports the committed text", async () => {
    const { fixture, changes } = await setup("");
    record(fixture, { type: "text", text: "に", composition: "start" });
    record(fixture, { type: "text", text: "にほ", composition: "update" });
    record(fixture, { type: "text", text: "日本", composition: "end" });
    expect(changes.at(-1)).toBe("日本");
    expect(textOf(fixture, "in")).toBe("日本");
  });

  it("ends an IME composition when the app replaces the value under it", async () => {
    const fixture = createFixture();
    const changes: string[] = [];
    const onChange = (next: string): void => void changes.push(next);
    const show = (value: string): void => {
      fixture.render(h("input", { id: "in", value, onChange }));
    };
    show("old");
    await fixture.key("Tab");
    record(fixture, { type: "text", text: "に", composition: "start" });
    show("");
    await fixture.key("a");
    expect(changes.at(-1)).toBe("a");
  });

  it("ignores input for a disabled input", async () => {
    const changes: string[] = [];
    const fixture = createFixture();
    fixture.render(
      h(
        "view",
        null,
        h("input", {
          id: "in",
          value: "x",
          isDisabled: true,
          onChange: (next: string) => changes.push(next),
        }),
      ),
    );
    await fixture.key("Tab");
    await fixture.key("a");
    record(fixture, { type: "paste", text: "p" });
    expect(changes).toEqual([]);
    expect(textOf(fixture, "in")).toBe("x");
  });

  it("edits an uncontrolled input from its defaultValue", async () => {
    const changes: string[] = [];
    const tree = h(
      "view",
      null,
      h("input", { id: "in", defaultValue: "ab", onChange: (next: string) => changes.push(next) }),
    );
    const fixture = createFixture();
    fixture.render(tree);
    expect(textOf(fixture, "in")).toBe("ab");
    await fixture.key("Tab");
    await fixture.key("c");
    expect(changes).toEqual(["abc"]);
    expect(textOf(fixture, "in")).toBe("abc");
    fixture.render(
      h(
        "view",
        null,
        h("input", { id: "in", defaultValue: "ab", placeholder: "p", onChange: () => undefined }),
      ),
    );
    expect(textOf(fixture, "in")).toBe("abc");
  });

  it("leaves keys alone when no input has focus", async () => {
    const changes: string[] = [];
    const fixture = createFixture();
    fixture.render(
      h(
        "view",
        null,
        h("input", { id: "in", value: "", onChange: (n: string) => changes.push(n) }),
      ),
    );
    void fixture.host.focusNode(null);
    await fixture.key("a");
    expect(changes).toEqual([]);
  });
});
