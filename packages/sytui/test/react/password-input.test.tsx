import { createElement as h } from "react";
import { describe, expect, it } from "vitest";
import { Input } from "../../src/components/index.ts";
import { render } from "../../src/testing.ts";

describe("password inputs", () => {
  it.each([
    ["Input", h(Input, { type: "password", defaultValue: "hunter2", "aria-label": "Secret" })],
    ["input", h("input", { type: "password", defaultValue: "hunter2" })],
  ])("refuses %s instead of drawing the value in clear text", async (_name, element) => {
    await expect(render(element)).rejects.toThrow(/password/u);
  });
});
