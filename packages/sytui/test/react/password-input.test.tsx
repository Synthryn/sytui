import { createElement as h, type ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { Input } from "../../src/components/index.ts";
import { render } from "../../src/testing.ts";

describe("password inputs", () => {
  // Untyped on purpose: `Input` declares no `type`, and plain JavaScript can still pass one.
  const secret: Record<string, string> = {
    type: "password",
    defaultValue: "hunter2",
    "aria-label": "Secret",
  };
  const cases: readonly (readonly [string, ReactNode])[] = [
    ["Input", h(Input, secret)],
    ["input", h("input" as string, { type: "password", defaultValue: "hunter2" })],
  ];

  it.each(cases)(
    "refuses %s instead of drawing the value in clear text",
    async (_name, element) => {
      await expect(render(element)).rejects.toThrow(/password/u);
    },
  );
});
