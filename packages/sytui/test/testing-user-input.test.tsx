import { useEffect, useState } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { render, waitFor, type RenderResult } from "../src/testing.ts";
import { Input } from "../src/components/text-field/input.ts";
import { Button } from "../src/components/button/index.ts";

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

const held = (): number =>
  process.getActiveResourcesInfo().filter((kind) => kind === "Timeout").length;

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
    // Not a literal, so the misspelt option reaches the runtime check.
    const misspelt = { target, buton: "middle" };
    await expect(user.pointer(misspelt)).rejects.toThrow(/buton/u);
  });

  it("does not keep the process alive for an app that was never unmounted", async () => {
    const before = held();
    view = await render(<span>left mounted</span>);
    expect(held()).toBe(before);
  });
});
