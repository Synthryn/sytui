import { describe, expect, it } from "vitest";

import { dropBrokenTokens, readWebStylesheet } from "../src/theme-provider/web-stylesheet.ts";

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

describe("an older shadcn stylesheet", () => {
  it("reads :root inside @layer and wraps bare triplets in hsl()", () => {
    const sheet = readWebStylesheet(`@layer base {
      :root { --primary: 222 47% 11%; }
      .dark { --primary: 210 40% 98%; }
    }`);
    expect(sheet?.css).toContain("--color-primary: hsl(var(--primary));");
    expect(sheet?.dark).toEqual({ "--primary": "210 40% 98%" });
  });
});

describe("a class rule beside :root", () => {
  it("stays in the stylesheet while element rules are skipped", () => {
    const sheet = readWebStylesheet(`:root { --brand: #09f; }
      .card { padding: 1rem; }
      body { margin: 0; }`);
    expect(sheet?.css).toContain(".card");
    expect(sheet?.css).not.toContain("body");
  });
});
