import { useEffect, useState } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { render, waitFor, type RenderResult } from "../src/testing.ts";
import { Input } from "../src/components/text-field/input.ts";
import { Button } from "../src/components/button/index.ts";

let view: RenderResult | undefined;

afterEach(async () => {
  await view?.unmount();
  view = undefined;
});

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

describe("testing: waiting and input", () => {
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
        <span>row</span>
        <span>row</span>
      </div>,
    );
    expect(view.getAllByText("row").map((handle) => handle.row)).toEqual([0, 1]);
    expect(() => view?.getByText("row")).toThrow(/matched 2 places/u);
  });

  it("refuses input that would pass without pressing anything", async () => {
    view = await render(<Input aria-label="Name" autoFocus />);
    const { user } = view;
    const target = view.getByRole("textbox");
    await expect(user.type("a{Enter}")).rejects.toThrow(/user\.keyboard\("\{Enter\}"\)/u);
    await expect(user.keyboard("Enter")).rejects.toThrow(/write \{Enter\}/u);
    await expect(user.pointer({ target, action: "drag" })).rejects.toThrow(/needs `to`/u);
    await expect(user.pointer({ target, ...{ buton: "middle" } })).rejects.toThrow(/buton/u);
  });

  it("does not keep the process alive for an app that was never unmounted", async () => {
    const held = () => process.getActiveResourcesInfo().filter((kind) => kind === "Timeout").length;
    const before = held();
    view = await render(<span>left mounted</span>);
    expect(held()).toBe(before);
  });
});
