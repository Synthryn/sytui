import { useEffect, useState } from "react";
import { afterEach, describe, expect, it, vi, type MockInstance } from "vitest";

import { render, waitFor, type RenderResult } from "../src/testing.ts";
import { Input } from "../src/components/text-field/input.ts";
import { Button, type ButtonRenderProps } from "../src/components/button/index.ts";

let view: RenderResult | undefined;

function Later() {
  const [text, setText] = useState("waiting");
  useEffect(() => {
    const timer = setTimeout(() => setText("arrived"), 300);
    return () => clearTimeout(timer);
  }, []);
  return <span>{text}</span>;
}

function Keys() {
  const [log, setLog] = useState<string[]>([]);
  return (
    <Button
      autoFocus
      onKeyDown={(event) =>
        setLog((seen) => [
          ...seen,
          `${event.ctrlKey ? "C-" : ""}${event.shiftKey ? "S-" : ""}${event.key}`,
        ])
      }
    >
      <span>{`keys ${log.join(" ")}`}</span>
    </Button>
  );
}

/** A letter for each state the button is in. */
const stateLetters = ({ isHovered, isPressed, isFocusVisible }: ButtonRenderProps): string =>
  `${isHovered ? "H" : "-"}${isPressed ? "P" : "-"}${isFocusVisible ? "F" : "-"} one`;

/** What the calls of a spied function returned. */
const returned = <Result,>(spy: MockInstance<(...args: never[]) => Result>): Result[] =>
  spy.mock.results.flatMap((result) => (result.type === "return" ? [result.value] : []));

describe("testing: waiting and input", () => {
  afterEach(async () => {
    await view?.unmount();
    view = undefined;
  });

  it("waits in real time for what a timer brings", async () => {
    view = await render(<Later />);
    await expect(view.findByText("arrived")).resolves.toMatchObject({ row: 0 });
    await expect(view.findByText("never", {}, { timeout: 50 })).rejects.toThrow(/not found/u);
    await waitFor(() => expect(view?.frame()).toBe("arrived"));
  });

  it("scrolls sideways by the columns it is given", async () => {
    view = await render(
      <div role="region" aria-label="Line" className="w-[10ch] overflow-x-auto whitespace-nowrap">
        <span className="shrink-0">0123456789abcdefghij</span>
      </div>,
    );
    const line = view.getByRole("region", { name: "Line" });
    await view.user.scroll(line, 0, 4);
    await waitFor(() => expect(view?.frame()).toBe("456789abcd"));
    await view.user.scroll(line, 0, -3);
    await waitFor(() => expect(view?.frame()).toBe("123456789a"));
  });

  it("sends modified editing keys and function keys", async () => {
    view = await render(<Keys />, { columns: 100 });
    await view.user.keyboard("{Shift+Enter}{Ctrl+Enter}{F1}{F3}{Insert}{Shift+Space}");
    expect(view.frame()).toContain("keys S-Enter C-Enter F1 F3 Insert S-");
  });

  it("sends Ctrl with Shift, a sign or a digit as the keys the test names", async () => {
    view = await render(<Keys />, { columns: 100 });
    await view.user.keyboard("{Ctrl+Shift+k}{Ctrl+/}{Ctrl+1}{Ctrl+i}");
    expect(view.frame()).toContain("keys C-S-k C-/ C-1 C-i");
  });

  it("holds a control hovered, pressed and focused from the keyboard", async () => {
    view = await render(
      <div className="flex flex-col">
        <Button>{stateLetters}</Button>
        <Button>two</Button>
      </div>,
    );
    const one = view.getByRole("button", { name: /one/u });
    await view.user.hover(one);
    expect(view.frame()).toContain("H-- one");
    await view.user.pointer({ target: one, action: "down" });
    expect(view.frame()).toContain("HP- one");
    await view.user.pointer({ target: one, action: "up" });
    await view.user.pointer({ target: view.getByRole("button", { name: "two" }) });
    // After a click the first Tab only shows where the focus is.
    await view.user.keyboard("{Shift+Tab}{Shift+Tab}");
    expect(view.frame()).toContain("--F one");
  });

  it("pastes into the focused field and reports it as focused", async () => {
    view = await render(<Input aria-label="Name" autoFocus />);
    await view.user.paste("Ada");
    expect(view.focused()).toMatchObject({ role: "textbox", name: "Name" });
    expect(view.getByText("Ada").bounds).toMatchObject({ width: 3, height: 1 });
  });

  it("reads the colour and attributes of a cell", async () => {
    view = await render(<span className="font-bold text-red-500">A😀B</span>);
    expect(view.cellAt(0, 0)).toMatchObject({ text: "A", bold: true });
    expect(view.cellAt(0, 0).foreground).not.toBeNull();
    expect(view.cellAt(3, 0).text).toBe("B");
  });

  it("returns every match to an AllBy query", async () => {
    view = await render(
      <div>
        <p>row</p>
        <p>row</p>
      </div>,
    );
    expect(view.getAllByText("row").map((handle) => handle.row)).toEqual([0, 1]);
    expect(() => view?.getByText("row")).toThrow(/matched 2 places/u);
    // Elements that touch on a line are found each, and as the phrase they make.
    await view.rerender(
      <div>
        <span className="font-bold">all</span>
        <span>!</span>
      </div>,
    );
    expect(view.getByText("all").bounds).toMatchObject({ row: 0, width: 3 });
    expect(view.getByText("all!").bounds).toMatchObject({ row: 0, width: 4 });
  });

  it("refuses input that would pass without pressing anything", async () => {
    view = await render(<Input aria-label="Name" autoFocus />);
    const { user } = view;
    const target = view.getByRole("textbox");
    await expect(user.type("a{Enter}")).rejects.toThrow(/user\.keyboard\("\{Enter\}"\)/u);
    await expect(user.keyboard("Enter")).rejects.toThrow(/write \{Enter\}/u);
    await expect(user.pointer({ target, action: "drag" })).rejects.toThrow(/needs `to`/u);
    await expect(user.pointer(Object.assign({ target }, { buton: "middle" }))).rejects.toThrow(
      /buton/u,
    );
  });

  it("delivers Alt+Enter, taps, and refuses an end point outside a drag", async () => {
    view = await render(<Keys />, { columns: 100 });
    const { user } = view;
    const target = view.getByRole("button");
    await user.keyboard("{Alt+Enter}");
    expect(view.frame()).toContain("keys Enter");
    await user.pointer({ target, action: "tap" });
    await expect(user.pointer({ target, to: { column: 0, row: 0 } })).rejects.toThrow(/drag/u);
  });

  it("finds an element by test id with the box it covers", async () => {
    view = await render(
      <div className="p-1">
        <div data-testid="box" className="h-8 w-12">
          <span>inside</span>
        </div>
      </div>,
    );
    expect(view.getByTestId("box")).toMatchObject({
      text: "inside",
      bounds: { column: 1, row: 1, width: 6, height: 2 },
    });
    expect(view.queryByTestId("missing")).toBeNull();
  });

  it("gives the laid-out and content boxes, also of what is scrolled out of view", async () => {
    view = await render(
      <div className="flex flex-col h-[2lh] overflow-y-auto">
        <div data-testid="padded" className="px-[1ch] shrink-0 h-[2lh] w-[8ch]">
          in
        </div>
        <div data-testid="below" className="shrink-0 h-[1lh] w-[4ch]">
          out
        </div>
      </div>,
    );
    expect(view.getByTestId("padded")).toMatchObject({
      rect: { column: 0, row: 0, width: 8, height: 2 },
      contentRect: { column: 1, row: 0, width: 6, height: 2 },
    });
    expect(view.getByTestId("below")).toMatchObject({
      bounds: null,
      rect: { column: 0, row: 2, width: 4, height: 1 },
    });
  });

  it("writes the screen with its colours as ANSI and HTML, at the asked colour depth", async () => {
    view = await render(<span className="font-bold text-[#123456]">a&lt;b</span>, {
      styleEnvironment: { colorDepth: "truecolor" },
    });
    expect(view.cellAt(0, 0).foreground).toBe("rgb(18,52,86)");
    expect(view.ansi()).toContain("1;38;2;18;52;86");
    expect(view.html()).toContain('color:rgb(18,52,86);font-weight:bold">a&lt;b</span>');
  });

  it("does not keep the process alive for an app that was never unmounted", async () => {
    // The process holds timers of the test runner too, so only those the render starts are judged.
    const starts = [vi.spyOn(globalThis, "setTimeout"), vi.spyOn(globalThis, "setInterval")];
    try {
      view = await render(<span>left mounted</span>);
      // Neither a cleared timer nor one that has run holds the process.
      expect(starts.flatMap(returned).filter((timer) => timer.hasRef())).toEqual([]);
    } finally {
      for (const start of starts) start.mockRestore();
    }
  });
});
