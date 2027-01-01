import { createElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as DirectEvents from "../src/direct-events.ts";
import type { DirectEventsOptions, DirectInputHooks } from "../src/direct-event-types.ts";
import { Dialog, Modal } from "../src/components/index.ts";
import { render, type RenderResult } from "../src/testing.ts";

/** The input hooks of the app under test, and the elements they resolve. */
const app = vi.hoisted(() => ({
  hooks: null as DirectInputHooks | null,
  graph: null as DirectEventsOptions["graph"] | null,
}));

vi.mock("../src/direct-events.ts", async (importOriginal) => {
  const real = await importOriginal<typeof DirectEvents>();
  return {
    ...real,
    createDirectEvents: (options: DirectEventsOptions): DirectInputHooks => {
      app.graph = options.graph;
      app.hooks = real.createDirectEvents(options);
      return app.hooks;
    },
  };
});

let mounted: RenderResult | null = null;
const seen: string[] = [];

const heard = (name: string) => (): void => {
  seen.push(name);
};

/** A 20 x 1 cell box, one row of the page. */
const box = (id: string, props: Record<string, unknown>, ...children: ReactNode[]): ReactElement =>
  createElement("div", { key: id, id, className: "w-[20ch] h-[1lh]", ...props }, ...children);

const page = (
  <div className="flex flex-col">
    {box("button", { onPress: heard("button") }, <span id="label">Save</span>)}
    {box(
      "card",
      { onPress: heard("card") },
      createElement(
        "button",
        { className: "w-[6ch] h-[1lh]", isDisabled: true, onPress: heard("disabled") },
        "Off",
      ),
    )}
    {box("drag", { onPointerDown: heard("drag") }, "grip")}
    {box("covered", { onPress: heard("covered") }, "under")}
    <div className="absolute top-[3lh] left-0 w-[10ch] h-[1lh] bg-muted">cover</div>
    <input id="field" className="w-[20ch]" aria-label="Name" />
    {box("plain", {}, "nobody")}
    <div className="w-[20ch]">
      <a id="link" href="https://example.com/">
        docs
      </a>
    </div>
  </div>
);

describe("pressReceiver", () => {
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
    seen.length = 0;
  });

  /** The id of what `pressReceiver` names at the cell; asking runs no handler. */
  function receiver(column: number, row: number): unknown {
    seen.length = 0;
    const node = app.hooks?.pressReceiver(column, row) ?? null;
    expect(seen).toEqual([]);
    return node === null ? null : app.graph?.resolve(node)?.props.id;
  }

  /** What `pressReceiver` names at the cell, and the handlers a real click there runs. */
  async function pressAt(
    ui: RenderResult,
    column: number,
    row: number,
  ): Promise<[unknown, string[]]> {
    const named = receiver(column, row);
    await ui.user.pointer({ column, row, action: "down" });
    await ui.user.pointer({ column, row, action: "up" });
    return [named, [...seen]];
  }

  it("names the element a real click at the cell reaches", async () => {
    mounted = await render(page, { columns: 40, rows: 12 });
    const ui = mounted;
    const rows: [number, unknown, string[]][] = [
      [0, "button", ["button"]],
      // A disabled button keeps the press from the card around it.
      [1, null, []],
      [2, "drag", ["drag"]],
      [3, null, []],
      [5, null, []],
    ];
    for (const [row, named, ran] of rows) {
      expect([row, ...(await pressAt(ui, 1, row))]).toEqual([row, named, ran]);
    }
    expect(receiver(12, 3)).toBe("covered");
    expect(receiver(30, 0)).toBeNull();
  });

  it("names the card for a press on it beside its disabled button", async () => {
    mounted = await render(page, { columns: 40, rows: 12 });
    expect(await pressAt(mounted, 15, 1)).toEqual(["card", ["card"]]);
  });

  it("names the field and the link without focusing or opening them", async () => {
    mounted = await render(page, { columns: 40, rows: 12 });
    const focused = mounted.focused();
    expect(receiver(1, 4)).toBe("field");
    expect(receiver(1, 6)).toBe("link");
    expect(mounted.focused()).toEqual(focused);
  });

  it("names nobody behind an open modal and the dialog's button in it", async () => {
    mounted = await render(
      <div className="w-[40ch] h-[12lh]">
        <div id="behind" className="w-[10ch] h-[1lh]" onPress={heard("behind")}>
          behind
        </div>
        <Modal isOpen onOpenChange={heard("closed")}>
          <Dialog aria-label="Confirm">
            <button id="ok" onPress={heard("ok")}>
              OK
            </button>
          </Dialog>
        </Modal>
      </div>,
      { columns: 40, rows: 12 },
    );
    expect(receiver(1, 0)).toBeNull();
    const ok = mounted.getByText("OK");
    expect(await pressAt(mounted, ok.column ?? -1, ok.row ?? -1)).toEqual(["ok", ["ok"]]);
  });
});
