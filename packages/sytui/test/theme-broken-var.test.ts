import { describe, expect, it } from "vitest";

import { dropBrokenTokens } from "../src/theme-provider/web-stylesheet.ts";

describe("a plain @theme with a broken var()", () => {
  it("drops a component token whose reference is missing or comes back to itself", () => {
    const css = dropBrokenTokens(`@theme {
      --color-primary: var(--color-primary);
      --color-card: var(--nowhere);
      --color-accent: var(--color-loop);
      --color-loop: var(--color-accent);
      --color-ring: var(--color-red-500);
      --color-border: var(--brand);
      --brand: #09f;
      --color-muted: var(--nowhere, #111111);
    }`);
    expect([...css.matchAll(/(--color-[\w-]+):/gu)].map(([, name]) => name)).toEqual([
      "--color-loop",
      "--color-ring",
      "--color-border",
      "--color-muted",
    ]);
  });
});
