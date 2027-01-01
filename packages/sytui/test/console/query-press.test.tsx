import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Dialog, Modal } from "../../src/components/index.ts";
import { createPageSource } from "../../src/console/page.ts";
import type { ElementRecord } from "../../src/console/schema.ts";
import { closeApps, EVERYTHING, open, type WatchedApp } from "./page-app.tsx";

const heard: string[] = [];
const hears = (name: string) => (): void => {
  heard.push(name);
};

const WIDE = "w-[20ch] h-[1lh] shrink-0";

/** One row of the page for each way a press can go. */
const scene = (
  <div className="relative flex flex-col">
    <button data-testid="save" className={WIDE} onClick={hears("save")}>
      <span data-testid="label">Save</span>
    </button>
    <button data-testid="below" className={WIDE} onClick={hears("below")}>
      below
    </button>
    <button data-testid="covered" className={WIDE} onClick={hears("covered")}>
      covered
    </button>
    <div data-testid="card" className={WIDE} onClick={hears("card")}>
      <button data-testid="off" className="h-[1lh] w-[6ch]" disabled onClick={hears("off")}>
        Off
      </button>
    </div>
    <p data-testid="plain" className={WIDE}>
      nobody
    </p>
    <div className="pointer-events-none absolute top-[1lh] left-0 h-[1lh] w-[10ch]">through</div>
    <div className="absolute top-[2lh] left-0 h-[1lh] w-[10ch] bg-zinc-800">over</div>
  </div>
);

function only(records: readonly ElementRecord[]): ElementRecord {
  const [record] = records;
  if (record === undefined || records.length > 1) throw new Error("not one element was found");
  return record;
}

/** Who a press at the cell goes to, by test id, as the answer tells it. */
function named({ list }: WatchedApp, column: number, row: number): string | null | undefined {
  const { pointer } = only(list({ at: { column, row } }));
  if (pointer === null) return undefined;
  return pointer.id === null ? null : only(list({ id: pointer.id })).testId;
}

/** Whose `onClick` a real click at the cell runs. */
async function clicked({ type }: WatchedApp, column: number, row: number): Promise<string[]> {
  const at = `\u001B[<0;${String(column + 1)};${String(row + 1)}`;
  await type(`${at}M`);
  await type(`${at}m`);
  return heard.splice(0);
}

describe("what a press at a cell goes to", () => {
  beforeEach(() => {
    heard.length = 0;
  });
  afterEach(closeApps);

  it.each([
    ["the label in a button", 1, 0, "save", ["save"]],
    ["a button below a layer that lets the pointer through", 1, 1, "below", ["below"]],
    ["the free part of a button that is covered in part", 15, 2, "covered", ["covered"]],
    ["a disabled button in a card that can be clicked", 1, 3, null, []],
    ["that card beside the button", 15, 3, "card", ["card"]],
    ["text nobody listens to", 1, 4, null, []],
  ])("is what a click there runs: %s", async (_what, column, row, receiver, runs) => {
    const app = await open(scene);
    expect(named(app, column, row)).toBe(receiver);
    expect(await clicked(app, column, row)).toEqual(runs);
  });

  it("is nobody for a button under an opaque layer", async () => {
    const app = await open(scene);
    expect(named(app, 1, 2)).toBeNull();
    expect(await clicked(app, 1, 2)).toEqual([]);
  });

  it("is the button of an open dialog, and nobody on the page below it", async () => {
    const app = await open(
      <div className="h-[12lh] w-[40ch]">
        <button data-testid="behind" className={WIDE} onClick={hears("behind")}>
          behind
        </button>
        <Modal isOpen onOpenChange={hears("closed")}>
          <Dialog aria-label="Confirm">
            <button data-testid="ok" onClick={hears("ok")}>
              OK
            </button>
          </Dialog>
        </Modal>
      </div>,
    );
    expect(named(app, 1, 0)).toBeNull();
    const { column, row } = only(app.list({ testId: "ok" })).box;
    expect(named(app, column, row)).toBe("ok");
    expect(await clicked(app, column, row)).toEqual(["ok"]);
  });

  it("is told without the app noticing", async () => {
    const app = await open(scene);
    await app.type("\u001B[<35;2;1M");
    const { direct } = app.view();
    const before = { commit: app.commit(), nodes: { ...direct.styleNodes() } };
    for (let row = 0; row < 6; row += 1) {
      for (let column = 0; column < 20; column += 1) app.list({ at: { column, row } });
    }
    await app.type("");
    expect(heard).toEqual([]);
    expect({ commit: app.commit(), nodes: { ...direct.styleNodes() } }).toEqual(before);
    expect(app.commit()).toBe(before.commit);
  });

  it("is not told where the receiver is not on the page, and asked for a cell only", async () => {
    const app = await open(scene);
    const view = app.view();
    let asked = 0;
    const pressReceiver = (): bigint => {
      asked += 1;
      return 999_999n;
    };
    const page = createPageSource();
    page.attach({ ...view, direct: { ...view.direct, events: { pressReceiver } } });
    page.committed(app.commit());
    expect(only([...page.elements({ ...EVERYTHING, testId: "save" })]).pointer).toBeNull();
    expect(asked).toBe(0);
    expect(
      only([...page.elements({ ...EVERYTHING, at: { column: 1, row: 0 } })]).pointer,
    ).toBeNull();
    expect(asked).toBe(1);
  });
});
