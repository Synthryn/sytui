import { createElement as h } from "react";
import { describe, expect, it } from "vitest";
import { TextArea, TextField } from "../src/index.ts";
import { render } from "../src/testing.ts";

const rows = ["one", "two", "three", "four", "five"];

describe("a text area that mounts focused with more rows than it shows", () => {
  it("shows the rows around its caret before any key", async () => {
    const view = await render(
      h(
        TextField,
        { "aria-label": "notes", autoFocus: true, defaultValue: rows.join("\n") },
        h(TextArea, { className: "h-[3lh]" }),
      ),
      { columns: 30, rows: 10 },
    );
    try {
      expect(view.queryByText("five")).not.toBeNull();
      expect(view.queryByText("one")).toBeNull();
    } finally {
      await view.unmount();
    }
  });
});
