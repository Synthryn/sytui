/** @jsxImportSource @synthryn/sytui */
import { describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import type { NativeCommitContext } from "../src/host/index.ts";
import type { MarkdownNode } from "../src/jsx/index.ts";
import { isSafeHyperlinkUri } from "../src/core/link-policy.ts";
import { Link } from "../src/components/link/link.ts";
import { MARKDOWN_CLASSES, MARKDOWN_DEFAULTS } from "../src/components/markdown/index.ts";
import { renderBlock } from "../src/components/markdown/markdown-render.ts";
import { createNativeTestHarness } from "./support/conformance/native-harness.ts";
import { createHarness } from "./react/direct-helpers.ts";

const OPEN = (url: string): string => `\u001b]8;;${url}\u001b\\`;
const CLOSE = "\u001b]8;;\u001b\\";
/** `output` with the ids the engine numbers its links by left out. */
const withoutLinkIds = (output: string): string => output.replaceAll(/\]8;id=\d+;/gu, "]8;;");
const URL = "https://example.test/docs";
const UNSAFE = ["javascript", "alert(1)"].join(":");

const evidence = (state: "observed" | "unsupported") => ({
  feature: "osc-8",
  state,
  source: "probe" as const,
  routeGeneration: "1",
  recognition: "confirmed" as const,
  conflict: false,
});

function context(frame: string, revision: bigint, osc8: boolean): NativeCommitContext {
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
const node = (
  kind: MarkdownNode["kind"],
  value: string,
  children: MarkdownNode[],
): MarkdownNode => ({
  kind,
  text: value,
  info: "",
  level: 0,
  flag: false,
  start: 0,
  end: 0,
  children,
});

function markdownLink(destination: string, appLinkSchemes?: readonly string[]): ReactElement {
  const link = node("link", destination, [text("docs")]);
  const paragraph = node("paragraph", "", [text("see "), link, text(" now")]);
  const rendered = renderBlock(paragraph, 0, {
    classes: MARKDOWN_CLASSES,
    markers: MARKDOWN_DEFAULTS.markers,
    imageLabel: MARKDOWN_DEFAULTS.imageLabel,
    alertTitle: MARKDOWN_DEFAULTS.alertTitle,
    ...(appLinkSchemes === undefined ? {} : { appLinkSchemes }),
    codeBlock: {},
    taskCells: 3,
  });
  if (rendered === null) throw new Error("the paragraph rendered nothing");
  return rendered;
}

/** Render each element in turn into one native session and return the bytes of every commit. */
async function outputs(elements: readonly ReactElement[], osc8 = true): Promise<readonly string[]> {
  const h = createHarness();
  const native = createNativeTestHarness({ viewport: { columns: 40, rows: 4 } });
  const decoder = new TextDecoder();
  const out: string[] = [];
  let seen = 0;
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
      // Every drained byte since the last commit: flush() alone returns only the last drain's output.
      const { output } = await native.capture();
      out.push(withoutLinkIds(decoder.decode(output.subarray(seen))));
      seen = output.length;
    }
    expect(h.errors).toEqual([]);
  } finally {
    h.root.unmount();
    native.dispose();
  }
  return out;
}

function pick(list: readonly string[], index: number): string {
  const value = list[index];
  if (value === undefined) throw new Error(`commit ${String(index)} produced no output`);
  return value;
}

const labelled = (label: string, href?: string) => (
  <div>
    <a {...(href === undefined ? {} : { href })}>{label}</a>
  </div>
);

describe("OSC 8 hyperlinks", () => {
  it("an <a href> wraps its label and closes before the following text", async () => {
    const first = pick(
      await outputs([
        <div key="a">
          <a href={URL}>docs</a>
          <span>tail</span>
        </div>,
      ]),
      0,
    );
    expect(first).toContain(`${OPEN(URL)}docs${CLOSE}`);
    expect(first.split(OPEN(URL))).toHaveLength(2);
  });

  it("a Markdown link carries its destination and shows its label", async () => {
    const first = pick(await outputs([markdownLink(URL)]), 0);
    expect(first).toContain(`${OPEN(URL)}docs${CLOSE}`);
    expect(first).toContain("see ");
    expect(first).not.toContain(`${OPEN(URL)}see`);
  });

  it("an app scheme link is drawn but never written as a hyperlink", async () => {
    const app = "app-address:abc123";
    const first = pick(await outputs([markdownLink(app, ["app-address"])]), 0);
    expect(first).toContain("docs");
    expect(first).not.toContain("\u001b]8;");
    expect(first).not.toContain("abc123");
    const web = pick(await outputs([markdownLink(URL, ["app-address"])]), 0);
    expect(web).toContain(`${OPEN(URL)}docs${CLOSE}`);
  });

  it("a frame that edits text inside a link reopens and closes it", async () => {
    const list = await outputs([labelled("home", URL), labelled("hXme", URL)]);
    expect(pick(list, 0)).toContain(`${OPEN(URL)}home${CLOSE}`);
    const patch = pick(list, 1);
    expect(patch).toContain(OPEN(URL));
    expect(patch).toContain("X");
    expect(patch.lastIndexOf(CLOSE)).toBeGreaterThan(patch.lastIndexOf(OPEN(URL)));
  });

  it("changing the href writes the new target, and dropping it unlinks the text", async () => {
    const other = "mailto:docs@example.test";
    const list = await outputs([labelled("docs", URL), labelled("docs", other), labelled("docs")]);
    expect(pick(list, 1)).toContain(`${OPEN(other)}docs${CLOSE}`);
    expect(pick(list, 2)).toContain("docs");
    expect(pick(list, 2)).not.toContain("\u001b]8;;http");
    expect(pick(list, 2)).not.toContain(OPEN(other));
  });

  it("writes no link bytes when the terminal does not take OSC 8", async () => {
    const first = pick(await outputs([markdownLink(URL)], false), 0);
    expect(first).toContain("docs");
    expect(first).not.toContain("\u001b]8;");
  });

  it("refuses an unsafe scheme or a control character in the address", async () => {
    for (const bad of ["javascript:alert(1)", "https://example.test/\u001b]8;;x", "ssh://host/x"]) {
      expect(isSafeHyperlinkUri(bad)).toBe(false);
    }
    for (const disguised of [
      "file://other.example/x",
      "https://exa\u200bmple.test/",
      "https://exa\u061cmple.test/",
      "https://example.test/\u{e0041}",
    ]) {
      expect(isSafeHyperlinkUri(disguised)).toBe(false);
    }
    expect(isSafeHyperlinkUri("file:///tmp/notes.txt")).toBe(false);
    vi.stubEnv("SYTUI_FILE_LINKS", "1");
    expect(isSafeHyperlinkUri("file:///tmp/notes.txt")).toBe(true);
    expect(isSafeHyperlinkUri("file://other.example/x")).toBe(false);
    vi.unstubAllEnvs();
    expect(isSafeHyperlinkUri("https://example.test/\u{1f469}\u200d\u{1f4bb}")).toBe(true);
    const first = pick(
      await outputs([
        <div key="a">
          <a href={"https://example.test/\u0007x"}>docs</a>
          <a href={UNSAFE}>more</a>
        </div>,
      ]),
      0,
    );
    expect(first).toContain("docs");
    expect(first).not.toContain("\u001b]8;");
  });
});

describe("Link with an address", () => {
  it("writes the address around the label, and none while disabled", async () => {
    const enabled = pick(
      await outputs([
        <Link key="a" href={URL}>
          docs
        </Link>,
      ]),
      0,
    );
    expect(enabled).toContain(OPEN(URL));
    const disabled = pick(
      await outputs([
        <Link key="a" href={URL} isDisabled>
          docs
        </Link>,
      ]),
      0,
    );
    expect(disabled).toContain("docs");
    expect(disabled).not.toContain(OPEN(URL));
  });
});
