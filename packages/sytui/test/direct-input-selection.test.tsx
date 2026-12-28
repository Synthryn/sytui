import { createRef, useState, type ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { createFixture, h } from "./direct-events-helpers.ts";
import type { DirectHandle } from "../src/react/index.ts";

interface FieldProps {
  readonly initial: string;
  readonly field: React.RefObject<DirectHandle | null>;
  readonly seen: unknown[];
  readonly typed: string[];
  readonly disabled?: boolean;
}

function Field({ initial, field, seen, typed, disabled }: FieldProps): ReactElement {
  const [value, setValue] = useState(initial);
  return h("input", {
    id: "in",
    ref: field,
    value,
    isDisabled: disabled,
    onChange: (next: string) => {
      typed.push(next);
      setValue(next);
    },
    onSelectionChange: (event: unknown) => seen.push(event),
  });
}

function mounted(initial: string, disabled = false) {
  const field = createRef<DirectHandle>();
  const seen: unknown[] = [];
  const typed: string[] = [];
  const fixture = createFixture();
  fixture.render(
    <Field initial={initial} field={field} seen={seen} typed={typed} disabled={disabled} />,
  );
  const handle = field.current;
  if (handle === null) throw new Error("the field did not mount");
  return { fixture, handle, seen, typed };
}

describe("selecting a field's text through its ref", () => {
  it("select() takes the whole text, so typing replaces it", async () => {
    const { fixture, handle, seen, typed } = mounted("hello");
    handle.select();
    expect(seen).toEqual([{ cursor: 5, selectionStart: 0, selectionEnd: 5 }]);
    await fixture.key("x");
    expect(typed.at(-1)).toBe("x");
  });

  it("setSelectionRange() takes a range, and reports the same range once", async () => {
    const { fixture, handle, seen, typed } = mounted("hello");
    handle.setSelectionRange(1, 4);
    handle.setSelectionRange(1, 4);
    expect(seen).toEqual([{ cursor: 4, selectionStart: 1, selectionEnd: 4 }]);
    await fixture.key("x");
    expect(typed.at(-1)).toBe("hxo");
  });

  it.each([
    ["past the end", 2, 99, 2, 5],
    ["before the start", -3, 2, 0, 2],
    ["start after end", 4, 2, 2, 2],
    ["not numbers", Number.NaN, Number.POSITIVE_INFINITY, 0, 5],
  ])("clamps a range %s", (_name, start, end, selectionStart, selectionEnd) => {
    const { handle, seen } = mounted("hello");
    handle.setSelectionRange(start, end);
    expect(seen.at(-1)).toEqual({ cursor: selectionEnd, selectionStart, selectionEnd });
  });

  it("widens a range to whole characters", () => {
    const { handle, seen } = mounted("a\u{1f642}b");
    handle.setSelectionRange(0, 2);
    expect(seen.at(-1)).toEqual({ cursor: 3, selectionStart: 0, selectionEnd: 3 });
  });

  it("does nothing on a disabled field", () => {
    const { handle, seen } = mounted("hello", true);
    handle.select();
    expect(seen).toEqual([]);
  });

  it("keeps a selection made before the field takes focus, and does not take focus", async () => {
    const field = createRef<DirectHandle>();
    const seen: unknown[] = [];
    const typed: string[] = [];
    const fixture = createFixture();
    fixture.render(
      h(
        "view",
        null,
        h("input", { id: "first", value: "" }),
        <Field key="field" initial="hello" field={field} seen={seen} typed={typed} />,
      ),
    );
    field.current?.select();
    expect(fixture.graph.focusedNode()).toBe(fixture.node("first"));
    field.current?.focus();
    await fixture.key("x");
    expect(typed.at(-1)).toBe("x");
  });
});
