import { createElement as h, useState, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ErrorBoundary } from "../src/components/error-boundary/index.ts";
import { Markdown } from "../src/components/markdown/index.ts";
import { latestFocusHost, type DirectInstance } from "../src/react/index.ts";
import { mount, unmountAll } from "./components/support.ts";

const LIMIT = 1_280;
/** What each boundary keeps free of it. */
const RESERVE = LIMIT / 64;

vi.mock(import("../src/react/host-props.ts"), async (load) => ({
  ...(await load()),
  MAX_ELEMENTS: 1_280,
  MAX_TEXT_BYTES: 200_000,
}));

const size = (instance: DirectInstance): number =>
  instance.children.reduce((sum, child) => sum + size(child), 1);
const mounted = (): number =>
  (latestFocusHost()?.roots() ?? []).reduce((sum, root) => sum + size(root), 0);

const rows = (count: number, name = "row"): ReactElement[] =>
  Array.from({ length: count }, (_, index) => h("span", { key: index }, `${name} ${index}`));

/** A field above `content`, which shows what was typed: the app beside the content lives on. */
function Beside({ children }: { readonly children?: ReactNode }): ReactElement {
  const [typed, setTyped] = useState("");
  return h(
    "div",
    { className: "flex h-full flex-col" },
    h("input", {
      autoFocus: true,
      className: "w-full shrink-0",
      onChange: setTyped,
    }),
    h("p", { className: "shrink-0" }, `typed ${typed}.`),
    h("div", { className: "min-h-0 grow overflow-y-auto" }, children),
  );
}

const failed = (error: unknown): string => `too much: ${String(error)}`;
const guarded = (children: ReactNode, key: unknown = 0): ReactElement =>
  h(ErrorBoundary, { fallback: failed, resetKeys: [key] }, children);

const document = (lines: number): string =>
  Array.from({ length: lines }, (_, index) => `Line ${index} is **bold**.`).join("\n\n");

/** Every text in the tree: a notice at the end is not in view. */
function texts(): string {
  const all: string[] = [];
  const read = (instance: DirectInstance): void => {
    if (instance.text !== null) all.push(instance.text);
    instance.children.forEach(read);
  };
  latestFocusHost()?.roots().forEach(read);
  return all.join("\n");
}

const CUT = /Lines shown: ([\d,]+)/u;
const linesShown = (): number => Number(CUT.exec(texts())?.[1]?.replace(",", ""));

function Broken(): ReactElement {
  throw new Error("broken");
}

const streamed = (source: string): ReactElement =>
  h(Beside, null, h(Markdown, { source, streaming: true, copyable: false }));

describe("more elements than an app can hold", () => {
  afterEach(unmountAll);

  it("is an error for the boundary around a list, in the first render and in a later one", async () => {
    const view = await mount(h(Beside, null, guarded(rows(LIMIT), LIMIT)));
    expect(view.frame()).toContain(`exceeds ${LIMIT - RESERVE} elements`);
    await view.user.keyboard("x");
    expect(view.frame()).toContain("typed x.");

    await view.rerender(h(Beside, null, guarded(rows(3), 3)));
    expect(view.frame()).toContain("row 2");

    await view.rerender(h(Beside, null, guarded(rows(LIMIT), LIMIT)));
    expect(view.frame()).toContain("too much");
    await view.user.keyboard("y");
    expect(view.frame()).toContain("typed xy.");
  });

  it.each([
    ["text", () => rows(300, "x".repeat(900)), /exceeds \d+ bytes of text/u],
    [
      "depth",
      () => Array.from({ length: 260 }).reduce<ReactNode>((inside) => h("div", null, inside), "in"),
      /depth exceeds the limit/u,
    ],
  ])("gives too much %s to the boundary as well", async (_name, content, reason) => {
    const view = await mount(h(Beside, null, guarded(content())));
    expect(view.frame()).toMatch(reason);
    await view.user.keyboard("x");
    expect(view.frame()).toContain("typed x.");
  });

  it("ends an app without a boundary with a message that says what to do", async () => {
    await expect(mount(h(Beside, null, rows(LIMIT)))).rejects.toThrow(
      /exceeds 1280 elements; mount less at once: use VirtualFeed/u,
    );
  });

  it("leaves room beside content that fills its boundary", async () => {
    const view = await mount(h(Beside, null, guarded(rows(LIMIT - RESERVE - 10)), rows(0)));
    expect(view.frame()).toContain("row 0");
    await view.rerender(h(Beside, null, guarded(rows(LIMIT - RESERVE - 10)), rows(15, "after")));
    expect(view.frame()).toContain("typed .");
    expect(mounted()).toBeGreaterThan(LIMIT - RESERVE);
  });

  it("counts neither what an update takes away nor what React throws away", async () => {
    const half = Math.floor(LIMIT * 0.6);
    const view = await mount(h(Beside, null, h("div", { key: "a" }, rows(half, "a"))));
    for (const name of ["b", "c", "d"]) {
      await view.rerender(h(Beside, null, h("div", { key: name }, rows(half, name))));
      expect(view.frame()).toContain(`${name} 0`);
    }
    const broken = (key: number): ReactElement =>
      h(ErrorBoundary, { key, fallback: `part ${key} failed` }, rows(half), h(Broken));
    await view.rerender(h(Beside, null, [broken(0), broken(1), broken(2), ...rows(half, "e")]));
    expect(view.frame()).toContain("part 2 failed");
    expect(view.frame()).toContain("e 0");
  });
});

describe("a Markdown with more elements than the app can hold", () => {
  afterEach(unmountAll);

  it.each([
    ["alone", (text: ReactNode) => text],
    [
      "in a boundary",
      (text: ReactNode, onError: () => void) => h(ErrorBoundary, { onError }, text),
    ],
  ])("shows its beginning and says so, %s", async (_name, wrap) => {
    const onError = vi.fn<() => void>();
    const page = (lines: number): ReactElement => {
      const text = h(Markdown, { source: document(lines), copyable: false });
      return h(Beside, null, wrap(text, onError));
    };
    const view = await mount(page(2_000));
    const shown = linesShown();
    expect(shown).toBeGreaterThan(300);
    expect(texts()).toContain("Line 100 is");
    await view.user.keyboard("x");
    expect(view.frame()).toContain("typed x.");

    await view.rerender(page(50));
    expect(texts()).toContain("Line 49 is");
    expect(texts()).not.toMatch(CUT);
    expect(onError).not.toHaveBeenCalled();
  });

  it("keeps what it shows while the text streams past the limit", async () => {
    const view = await mount(streamed(document(10)));
    let before = 0;
    for (let lines = 50; lines <= 700; lines += 50) {
      await view.rerender(streamed(document(lines)));
      const count = mounted();
      expect(count).toBeGreaterThanOrEqual(before);
      before = count;
    }
    expect(texts()).toMatch(CUT);
    await view.user.keyboard("x");
    expect(view.frame()).toContain("typed x.");
    await view.rerender(streamed(document(20)));
    expect(texts()).toContain("Line 19 is");
    expect(texts()).not.toMatch(CUT);
  });

  it.each([
    ["list", Array.from({ length: 3_000 }, (_, index) => `- item ${index}`).join("\n")],
    ["code", `\`\`\`\n${Array.from({ length: 3_000 }, (_, n) => `code ${n}`).join("\n")}\n\`\`\``],
  ])("shows the beginning of one long %s", async (_name, source) => {
    await mount(h(Beside, null, h(Markdown, { source, copyable: false })));
    expect(linesShown()).toBeGreaterThan(100);
  });

  it("leaves another error in it to the boundary around it", async () => {
    const onError = vi.fn<(error: unknown) => void>();
    const broken = {
      source: "```\ncode\n```",
      codeBlock: {
        copyLabel: () => {
          throw new Error("broken label");
        },
      },
    };
    await mount(h(ErrorBoundary, { onError, fallback: "failed" }, h(Markdown, broken)));
    expect(onError).toHaveBeenCalledTimes(1);
    expect(String(onError.mock.calls[0]?.[0])).toContain("broken label");
  });
});
