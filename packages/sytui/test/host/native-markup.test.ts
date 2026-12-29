import { describe, expect, it } from "vitest";
import {
  HIGHLIGHT_MAX_BYTES,
  HIGHLIGHT_MAX_WINDOW_LINES,
  MARKDOWN_MAX_BYTES,
  type MarkupProvider,
} from "../../src/jsx/index.ts";

import { loadNativeMarkup } from "../../src/host/index.ts";
import { NativeLoaderError } from "../../src/host/native-loader-error.ts";
import { nativeMarkupProvider } from "../../src/host/native-markup.ts";

type Exports = Parameters<typeof nativeMarkupProvider>[0];

function shim(exports: Partial<Exports>): { provider: MarkupProvider; calls: unknown[] } {
  const calls: unknown[] = [];
  const provider = nativeMarkupProvider(
    {
      markdownParse: (...args) => {
        calls.push(args[0]);
        return exports.markdownParse === undefined ? [] : exports.markdownParse(...args);
      },
      diffText: (...args) => {
        calls.push(args[0]);
        return exports.diffText === undefined ? "" : exports.diffText(...args);
      },
      ...(exports.imageError === undefined ? {} : { imageError: exports.imageError }),
      highlightCode: (...args) => {
        calls.push(args[0]);
        return exports.highlightCode === undefined
          ? { language: "", totalLines: 0, complete: true, lines: [] }
          : exports.highlightCode(...args);
      },
    },
    "/test/artifact",
  );
  return { provider, calls };
}

const node = {
  kind: "paragraph",
  text: "",
  info: "",
  level: 0,
  flag: false,
  start: 0,
  end: 3,
  children: [
    { kind: "text", text: "abc", info: "", level: 0, flag: false, start: 0, end: 0, children: [] },
  ],
};

const request = { language: "ts", code: "a\nb", firstLine: 0, lineLimit: 2, parseBudget: 10 };

describe("native markup shim", () => {
  it("refuses requests before any string crosses the boundary", () => {
    const { provider, calls } = shim({});
    expect(() => provider.parseMarkdown("x".repeat(MARKDOWN_MAX_BYTES + 1))).toThrow(RangeError);
    expect(() => provider.highlight({ ...request, firstLine: -1 })).toThrow(RangeError);
    expect(() => provider.highlight({ ...request, lineLimit: 0 })).toThrow(RangeError);
    expect(() =>
      provider.highlight({ ...request, lineLimit: HIGHLIGHT_MAX_WINDOW_LINES + 1 }),
    ).toThrow(RangeError);
    expect(() => provider.highlight({ ...request, parseBudget: 1.5 })).toThrow(RangeError);
    expect(calls).toEqual([]);
  });

  it("sends a string cut through an emoji with U+FFFD in place of the half", () => {
    const { provider, calls } = shim({});
    provider.parseMarkdown("a\ud800b");
    expect(calls).toEqual([{ source: "a\ufffdb" }]);
  });

  it("counts the limit in UTF-8 bytes, not UTF-16 units", () => {
    const { provider, calls } = shim({});
    provider.parseMarkdown("x".repeat(MARKDOWN_MAX_BYTES));
    expect(calls).toHaveLength(1);
    // Four-byte scalars: a quarter of the limit in units is the whole limit in bytes, plus one.
    expect(() => provider.parseMarkdown("\u{1f600}".repeat(MARKDOWN_MAX_BYTES / 4 + 1))).toThrow(
      RangeError,
    );
  });

  it("returns the validated tree and refuses a malformed or out-of-source one", () => {
    expect(
      shim({ markdownParse: () => [node] }).provider.parseMarkdown("abc")[0]?.children[0]?.text,
    ).toBe("abc");
    const bad = (tree: unknown, source = "abc"): void => {
      expect(() => shim({ markdownParse: () => tree }).provider.parseMarkdown(source)).toThrow(
        NativeLoaderError,
      );
    };
    bad("not a tree");
    bad([{ ...node, kind: "script" }]);
    bad([{ ...node, level: -1 }]);
    bad([{ ...node, children: "x" }]);
    bad([{ ...node, end: 99 }]);
    bad([
      { ...node, start: 2, end: 3 },
      { ...node, start: 0, end: 1 },
    ]);
  });

  it("refuses diff texts before they cross the boundary and a non-string result", () => {
    const { provider, calls } = shim({});
    expect(() => provider.diff("", "x".repeat(HIGHLIGHT_MAX_BYTES + 1))).toThrow(RangeError);
    expect(calls).toEqual([]);
    expect(() => shim({ diffText: () => 1 }).provider.diff("a", "b")).toThrow(NativeLoaderError);
  });

  it("returns why an image cannot be drawn, and nothing for one that can", () => {
    const reasons = ["corrupt image", null];
    const { provider } = shim({ imageError: () => reasons.shift() });
    expect(provider.imageError?.(new Uint8Array(4))).toBe("corrupt image");
    expect(provider.imageError?.(new Uint8Array(4))).toBeUndefined();
    expect(typeof shim({}).provider.imageError).toBe("undefined");
  });

  it("returns the validated window and refuses a wrong line count or an unknown class", () => {
    const window = {
      language: "TypeScript",
      totalLines: 2,
      complete: true,
      lines: [{ tokens: [{ text: "a", class: "keyword" }] }, { tokens: [] }],
    };
    expect(shim({ highlightCode: () => window }).provider.highlight(request).lines[0]).toEqual([
      { text: "a", class: "keyword" },
    ]);
    const bad = (output: unknown): void => {
      expect(() => shim({ highlightCode: () => output }).provider.highlight(request)).toThrow(
        NativeLoaderError,
      );
    };
    bad(null);
    bad({ ...window, lines: [window.lines[0]] });
    bad({ ...window, complete: "yes" });
    bad({ ...window, lines: [{ tokens: [{ text: "a", class: "sparkle" }] }, { tokens: [] }] });
    bad({ ...window, lines: [{ tokens: [{ text: 1, class: "keyword" }] }, { tokens: [] }] });
  });
});

function requireNativeMarkup(): NonNullable<ReturnType<typeof loadNativeMarkup>> {
  const provider = loadNativeMarkup();
  if (provider === undefined) throw new Error("the native artifact has no markup provider");
  return provider;
}

describe("loaded native markup", () => {
  it("parses, highlights and diffs with the real engine", () => {
    const provider = requireNativeMarkup();
    const [heading] = provider.parseMarkdown("# Hi");
    expect(heading).toMatchObject({ kind: "heading", level: 1, start: 0 });
    const result = provider.highlight({
      language: "rust",
      code: "fn main() {}",
      firstLine: 0,
      lineLimit: 4,
      parseBudget: 100,
    });
    expect(result.language).toBe("Rust");
    expect(result.lines[0]?.[0]).toEqual({ text: "fn", class: "keyword" });
    expect(provider.diff("a\nb\n", "a\nc\n")).toBe("@@ -1,2 +1,2 @@\n a\n-b\n+c\n");
  });
});
