import { describe, expect, it } from "vitest";
import { createViewportElement, Text } from "@sytui/jsx";

import { testRender } from "../src/component-renderer.ts";

describe("component renderer authority", () => {
  it("passes one viewport-resolved tree to native and public output", () => {
    const element = createViewportElement(
      ({ viewport }) => Text({ text: viewportText(viewport.columns) }),
      undefined,
      undefined,
      Text({ text: "fallback" }),
    );
    const renderer = testRender(element, { viewport: { columns: 80, rows: 4 } });
    const output = nativeOutputText(renderer.native.output);

    expect(renderer.screen.text).toBe("wide");
    expect(output).toContain("wide");
    expect(output).not.toContain("fallback");
    expect(renderer.native.applied.frame).toBe(renderer.frame.frameId);
    expect(renderer.dispose().ok).toBe(true);
  });
});

function viewportText(columns: number): string {
  return columns >= 40 ? "wide" : "narrow";
}

function nativeOutputText(output: Uint8Array): string {
  const text = new TextDecoder().decode(output);
  let plain = "";
  let index = 0;
  while (index < text.length) {
    if (text.charCodeAt(index) === 0x1b) {
      index = skipEscape(text, index + 1);
      continue;
    }
    const code = text.charCodeAt(index);
    if (code >= 0x20 && code !== 0x7f) plain += text[index];
    index += 1;
  }
  return plain;
}

function skipEscape(text: string, start: number): number {
  if (text[start] === "[") {
    let index = start + 1;
    while (index < text.length) {
      const code = text.charCodeAt(index);
      index += 1;
      if (code >= 0x40 && code <= 0x7e) return index;
    }
    return index;
  }
  if (text[start] === "]") {
    let index = start + 1;
    while (index < text.length) {
      if (text.charCodeAt(index) === 0x07) return index + 1;
      if (text.charCodeAt(index) === 0x1b && text[index + 1] === "\\") return index + 2;
      index += 1;
    }
    return index;
  }
  return Math.min(text.length, start + 1);
}
