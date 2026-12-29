import { __unstable__loadDesignSystem } from "tailwindcss";
import { describe, expect, it } from "vitest";
import { editorCss } from "../src/editor-css.ts";

describe("sytui editor-css", () => {
  it("offers the app's colours and leaves out classes SyTUI refuses", async () => {
    const css = await editorCss({ theme: "@theme { --color-brand: #ff0000; }" });
    const system = await __unstable__loadDesignSystem(css, { base: "/" });
    expect(system.candidatesToCss(["bg-brand", "dim", "inverse"])).not.toContain(null);
    expect(css).toContain('@source not inline("placeholder-red-500");');
    expect(css).not.toContain('@source not inline("flex");');
    expect(css).not.toContain('@source not inline("bg-red-500");');
  });
});
