/** @jsxImportSource @synthryn/sytui */
import { createRef, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Dialog } from "../src/components/dialog/dialog.ts";
import { Modal } from "../src/components/modal/modal.ts";
import { ModalOverlay } from "../src/components/modal/modal-overlay.ts";
import { MAX_DEPTH } from "../src/react/host-props.ts";
import type { DirectHandle } from "../src/react/index.ts";
import { render, type RenderOptions, type RenderResult } from "../src/testing.ts";

let mounted: RenderResult | null = null;

async function open(element: ReactElement, options: RenderOptions): Promise<RenderResult> {
  mounted = await render(element, options);
  return mounted;
}

const SHADES = ["bg-red-800", "bg-green-800", "bg-blue-800"] as const;

/** `count` boxes that fill one another, each with a background of its own. */
function nested(count: number, content: ReactNode): ReactNode {
  return Array.from({ length: count }, (_, depth) => depth).reduceRight<ReactNode>(
    (inner, depth) => <div className={`h-full w-full ${SHADES[depth % 3]}`}>{inner}</div>,
    content,
  );
}

/** A text near the longest one an element takes, in lines. */
const long = (name: string) => `${`${name} says a lot\n`.repeat(2400)}${name} ends`;

describe("a crowded page", () => {
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
  });

  it("draws full-screen boxes with backgrounds in one another, and goes on", async () => {
    const size = { columns: 20, rows: 6, styleEnvironment: { colorDepth: "truecolor" } } as const;
    const plain = await open(
      <div className="h-full w-full bg-blue-800">
        <span>first</span>
      </div>,
      size,
    );
    const expected = plain.ansi();
    await plain.unmount();

    const view = await open(<>{nested(12, <span>first</span>)}</>, size);
    expect(view.ansi()).toBe(expected);
    await view.rerender(<>{nested(40, <span>second</span>)}</>);
    expect(view.frame()).toContain("second");
  });

  it("draws, changes and clicks a button at the bottom of the deepest tree", async () => {
    let presses = 0;
    // Room for the button, its label and what the test renderer puts around a page.
    const levels = MAX_DEPTH - 8;
    const page = (label: string) => (
      <>
        {nested(
          levels,
          <button type="button" onClick={() => (presses += 1)}>
            {label}
          </button>,
        )}
      </>
    );
    const view = await open(page("first"), { columns: 20, rows: 6 });
    expect(view.frame()).toContain("first");
    await view.user.press(view.getByRole("button", { name: "first" }));
    expect(presses).toBe(1);
    await view.rerender(page("second"));
    expect(view.frame()).toContain("second");
  });

  it("shows two long texts at once", async () => {
    const list = createRef<DirectHandle>();
    const view = await open(
      <div ref={list} className="flex h-full flex-col overflow-y-auto">
        <span className="block shrink-0">{long("Anna")}</span>
        <span className="block shrink-0">{long("Ben")}</span>
      </div>,
      { columns: 30, rows: 6 },
    );
    list.current?.scrollTo(2398);
    await view.rerender(
      <div ref={list} className="flex h-full flex-col overflow-y-auto">
        <span className="block shrink-0">{long("Anna")}</span>
        <span className="block shrink-0">{long("Ben")}</span>
      </div>,
    );
    expect(view.frame()).toContain("Anna ends\nBen says a lot");
  });

  it("scrolls to the end of two long texts side by side in a dialog", async () => {
    const body = createRef<DirectHandle>();
    const lines = `${'"a": 1,\n'.repeat(6000)}the end`;
    const page = (
      <ModalOverlay isOpen>
        <Modal className="w-[190ch] max-w-none">
          <Dialog aria-label="Before and after">
            <div ref={body} className="flex h-[10lh] flex-row items-start overflow-y-auto">
              <span className="block w-[90ch] shrink-0">{lines}</span>
              <span className="block w-[90ch] shrink-0">{lines}</span>
            </div>
          </Dialog>
        </Modal>
      </ModalOverlay>
    );
    const view = await open(page, { columns: 200, rows: 30 });
    body.current?.scrollTo(6000);
    await view.rerender(page);
    expect(view.frame()).toMatch(/the end +the end/u);
  });

  it("fills a large screen with a script whose letters take many bytes", async () => {
    const row = "क्षि".repeat(60);
    const view = await open(
      <div className="flex flex-col">
        {Array.from({ length: 100 }, (_, index) => (
          <span key={index} className="block whitespace-pre">{`${String(index)} ${row}`}</span>
        ))}
      </div>,
      { columns: 240, rows: 100 },
    );
    expect(view.frame()).toContain("99 क्षि");
  });

  describe.each(["cells", "kitty"] as const)("with one text that is long (%s)", (renderer) => {
    const size = {
      columns: 40,
      rows: 6,
      ...(renderer === "kitty" ? { renderer } : {}),
    } as const;
    const texts: readonly [name: string, element: () => ReactElement][] = [
      // Wrapping adds a line break to each line, more than the limit of a text leaves room for.
      ["wraps one near the limit", () => <span className="block">{"漢".repeat(21_840)}</span>],
      [
        "breaks one in a narrow column",
        () => <span className="block w-[2ch] break-all">{"x".repeat(65_500)}</span>,
      ],
      ["cuts a line", () => <span className="block whitespace-pre">{"x".repeat(65_000)}</span>],
      [
        "takes many tabs",
        () => <span className="block whitespace-pre">{"\t".repeat(65_000)}x</span>,
      ],
      [
        "wraps many tabs",
        () => <span className="block whitespace-pre-wrap">{"\t".repeat(65_000)}x</span>,
      ],
      [
        "writes letters that grow in upper case",
        () => <span className="block break-all uppercase">{"ΐ".repeat(32_000)}</span>,
      ],
      [
        "shows many short lines beside other text",
        () => (
          <div>
            <b>log</b>
            <span className="whitespace-pre-wrap">{"a\n".repeat(32_000)}</span>
          </div>
        ),
      ],
    ];

    it.each(texts)("%s", async (_name, text) => {
      const page = <div className="h-full w-full overflow-hidden">{text()}</div>;
      const view = await open(page, size);
      const first = view.frame();
      await view.rerender(page);
      expect(view.frame()).toBe(first);
    });
  });
});
