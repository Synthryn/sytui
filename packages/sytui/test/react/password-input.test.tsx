import { createElement as h, type ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { Input } from "../../src/components/index.ts";
import { TextInputController } from "../../src/controllers/index.ts";
import { render } from "../../src/testing.ts";

describe("password inputs", () => {
  const typed: readonly (readonly [string, ReactNode])[] = [
    [
      "Input",
      h(Input, { type: "password", defaultValue: "hunter2", autoFocus: true, "aria-label": "S" }),
    ],
    [
      "input",
      h("input" as string, {
        type: "password",
        defaultValue: "hunter2",
        autoFocus: true,
        "aria-label": "S",
      }),
    ],
  ];

  it.each(typed)("%s draws bullets for the value", async (_name, element) => {
    const app = await render(element);
    expect(app.frame()).toContain("•••••••");
    expect(app.frame()).not.toContain("hunter2");
    await app.unmount();
  });

  it("copies and cuts nothing, and counts one cell per grapheme", () => {
    const field = new TextInputController({ value: "漢é7", masked: true });
    field.setSelection(0, field.snapshot.value.length);
    expect(field.copy()).toEqual({ ok: true, value: "" });
    const written: string[] = [];
    field.cut((text) => written.push(text) > 0);
    expect(written).toEqual([]);
    expect(field.snapshot.value).toBe("漢é7");
    field.setCaret(field.snapshot.value.length);
    expect(field.snapshot.caret.column).toBe(3);
  });
});
