/** @jsxImportSource sytui */
import { describe, expect, it } from "vitest";
import type { ReactElement } from "react";
import type { NativeCommitContext } from "../src/host/index.ts";
import type { MarkdownNode } from "../src/jsx/index.ts";
import { isSafeHyperlinkUri } from "../src/core/link-policy.ts";
import {
  MARKDOWN_CLASSES,
  MARKDOWN_DEFAULTS,
} from "../src/components/markdown/index.ts";
import { renderBlock } from "../src/components/markdown/markdown-render.ts";
import { createNativeTestHarness } from "./support/conformance/index.ts";
import { createHarness } from "./react/direct-helpers.ts";

const OPEN = (url: string): string => `\u001b]8;;${url}\u001b\\`;
const CLOSE = "\u001b]8;;\u001b\\";
const URL = "https://example.test/docs";

const evidence = (state: "observed" | "unsupported") => ({
  feature: "osc-8",
  state,
  source: "probe" as const,
  routeGeneration: "1",
  recognition: "confirmed" as const,
  conflict: false,
});

function context(frame: string, revision: number, osc8: boolean): NativeCommitContext {
  return {
    sessionGeneration: "1",
    sceneRevision: String(revision),
    rootEpoch: "1",
    columns: 40,
    rows: 4,
    frame,
    colorDepth: "truecolor",
    noColor: false,
    profile: { kind: "ansi", colorDepth: "truecolor", noColor: false, osc8 },
    capabilitySnapshot: {
      routeGeneration: "1",
      evidence: [evidence(osc8 ? "observed" : "unsupported")],
    },
  };
}

const text = (value: string): MarkdownNode => node("text", value, []);
const node = (kind: MarkdownNode["kind"], value: string, children: MarkdownNode[]): MarkdownNode => ({
  kind,
  text: value,
  info: "",
  level: 0,
  flag: false,
  start: 0,
  end: 0,
  children,
});

function markdownLink(destination: string): ReactElement {
  const link = node("link", destination, [text("docs")]);
  const paragraph = node("paragraph", "", [text("see "), link, text(" now")]);
  const rendered = renderBlock(paragraph, 0, {
    classes: MARKDOWN_CLASSES,
    markers: MARKDOWN_DEFAULTS.markers,
    imageLabel: MARKDOWN_DEFAULTS.imageLabel,
    alertTitle: MARKDOWN_DEFAULTS.alertTitle,
    codeBlock: {},
  });
  if (rendered === null) throw new Error("the paragraph rendered nothing");
  return rendered;
}

/** Render each element in turn into one native session and return the bytes of every commit. */
async function outputs(
  elements: readonly ReactElement[],
  osc8 = true,
): Promise<readonly string[]> {
  const h = createHarness();
  const native = createNativeTestHarness({ viewport: { columns: 40, rows: 4 } });
  const decoder = new TextDecoder();
  const out: string[] = [];
  try {
    for (const [index, element] of elements.entries()) {
      h.root.render(element);
      const commit = h.take();
      if (commit === null) throw new Error("the render produced no commit");
      const receipt = native.commit({
        bytes: commit.encoded,
        context: context(`link-${String(index)}`, commit.revision, osc8),
      });
      expect(receipt.accepted).toBe(true);
      out.push(decoder.decode((await native.flush()).output));
    }
    expect(h.errors).toEqual([]);
  } finally {
    h.root.unmount();
    native.dispose();
  }
  return out;
}

describe("OSC 8 hyperlinks", () => {
  it("an <a href> wraps its label and closes before the following text", async () => {
    const [first] = await outputs([
      <div>
        <a href={URL}>docs</a>
        <span>tail</span>
      </div>,
    ]);
    expect(first).toContain(`${OPEN(URL)}docs${CLOSE}`);
    expect(first?.split(OPEN(URL))).toHaveLength(2);
  });

  it("a Markdown link carries its destination and shows its label", async () => {
    const [first] = await outputs([markdownLink(URL)]);
    expect(first).toContain(`${OPEN(URL)}docs${CLOSE}`);
    expect(first).toContain("see ");
    expect(first).not.toContain(`${OPEN(URL)}see`);
  });

  it("a frame that edits text inside a link reopens and closes it", async () => {
    const view = (label: string) => (
      <div>
        <a href={URL}>{label}</a>
      </div>
    );
    const [first, second] = await outputs([view("home"), view("hXme")]);
    expect(first).toContain(`${OPEN(URL)}home${CLOSE}`);
    const patch = second ?? "";
    expect(patch).toContain(OPEN(URL));
    expect(patch).toContain("X");
    expect(patch.lastIndexOf(CLOSE)).toBeGreaterThan(patch.lastIndexOf(OPEN(URL)));
  });

  it("changing the href writes the new target, and dropping it unlinks the text", async () => {
    const other = "mailto:docs@example.test";
    const view = (href?: string) => (
      <div>
        <a href={href}>docs</a>
      </div>
    );
    const [, changed, removed] = await outputs([view(URL), view(other), view()]);
    expect(changed).toContain(`${OPEN(other)}docs${CLOSE}`);
    expect(removed).not.toContain("\u001b]8;;http");
    expect(removed).not.toContain(OPEN(other));
  });

  it("writes no link bytes when the terminal does not take OSC 8", async () => {
    const [first] = await outputs([markdownLink(URL)], false);
    expect(first).toContain("docs");
    expect(first).not.toContain("\u001b]8;");
  });

  it("refuses an unsafe scheme or a control character in the address", async () => {
    for (const bad of ["javascript:alert(1)", "https://example.test/\u001b]8;;x", "ssh://host/x"]) {
      expect(isSafeHyperlinkUri(bad)).toBe(false);
    }
    expect(isSafeHyperlinkUri("file:///tmp/notes.txt")).toBe(true);
    const [first] = await outputs([
      <div>
        <a href="https://example.test/bad&#7;x">docs</a>
        <a href={"https://example.test/\u0007x"}>more</a>
      </div>,
    ]);
    expect(first).toContain("docs");
    expect(first).not.toContain("\u001b]8;");
  });
});
