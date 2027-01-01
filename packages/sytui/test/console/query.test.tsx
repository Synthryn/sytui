import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { readPage } from "../../src/console/elements-tree.ts";
import { createPageSource } from "../../src/console/page.ts";
import { queryElements } from "../../src/console/query.ts";
import type { ElementRecord } from "../../src/console/schema.ts";
import { closeApps, engineHit, EVERYTHING, open } from "./page-app.tsx";

const form = (
  <div data-testid="form">
    <p data-testid="intro">
      Press <b>Save</b> to keep
      <span> it</span>
    </p>
    <button data-testid="save">Save</button>
    <button data-testid="drop">Drop</button>
    <input data-testid="name" aria-label="Name" defaultValue="Ada Lovelace" />
  </div>
);

function first(records: readonly ElementRecord[]): ElementRecord {
  const [record] = records;
  if (record === undefined) throw new Error("nothing was found");
  return record;
}

const label = ({ tag, testId }: ElementRecord): string => testId ?? tag;

describe("a query for elements", () => {
  afterEach(closeApps);

  it("finds one by id, by test id and by role with name", async () => {
    const { list } = await open(form);
    const save = first(list({ testId: "save" }));
    expect(list({ testId: "save" })).toHaveLength(1);
    expect(list({ id: save.id })).toEqual([save]);
    expect(list({ role: "button" }).map(({ name }) => name)).toEqual(["Save", "Drop"]);
    expect(list({ role: "button", name: "Save" })).toEqual([save]);
    expect(list({ role: "button", limit: 1 })).toEqual([save]);
    expect(list({ testId: "sav" })).toEqual([]);
    expect(list({ id: "0" })).toEqual([]);
    expect(list({ limit: 2 })).toHaveLength(2);
  });

  it("finds the innermost elements that hold a text, over inline tags and in fields", async () => {
    const { list } = await open(form);
    const tags = (text: string) => list({ text }).map(label);
    expect(tags("Save")).toEqual(["b", "save"]);
    expect(tags("Press Save to  keep it")).toEqual(["intro"]);
    expect(tags("Lovelace")).toEqual(["name"]);
    expect(tags("it Save Drop")).toEqual(["form"]);
    expect(tags("SaveDrop")).toEqual([]);
    expect(tags(" ")).toEqual([]);
  });

  it("finds at a cell what the engine finds there, over the whole page", async () => {
    const size = { columns: 40, rows: 12 };
    const watched = await open(
      <div data-testid="page" className="relative flex h-full w-full flex-col">
        <p>
          A line of <b>bold</b> and <span>plain</span> text that is long enough for two rows
        </p>
        <div className="h-8 w-40 shrink-0 overflow-hidden border p-1">
          {["one", "two", "three"].map((name) => (
            <button key={name}>{name}</button>
          ))}
        </div>
        <div className="flex gap-2">
          <button>Left</button>
          <input aria-label="Field" defaultValue="text" />
        </div>
        <div className="absolute top-2 left-8 z-10 h-8 w-20 bg-red-500">over</div>
      </div>,
      size,
    );
    const { list } = watched;
    const found = new Set<string>();
    for (let row = 0; row < size.rows; row += 1) {
      for (let column = 0; column < size.columns; column += 1) {
        const element = first(list({ at: { column, row } }));
        found.add(element.tag);
        expect([column, row, element.id]).toEqual([column, row, engineHit(watched, column, row)]);
      }
    }
    for (const tag of ["p", "b", "span", "button", "input", "div"]) expect(found).toContain(tag);
    expect(list({ at: { column: 500, row: 0 } })).toEqual([]);
  });
});

/** `inside` with `depth` blocks around it. */
function nested(depth: number, inside: ReactNode): ReactNode {
  return depth === 0 ? inside : <div>{nested(depth - 1, inside)}</div>;
}

describe("the work of a query", () => {
  afterEach(closeApps);

  it("cleans each text once, however deep it stands", async () => {
    const words = "some words that are long enough to be counted";
    const { view, commit } = await open(
      <div>
        {nested(
          30,
          Array.from({ length: 10 }, (_v, i) => <p key={i}>{`${i} ${words}`}</p>),
        )}
      </div>,
    );
    const page = readPage(view(), commit(), null);
    let read = 0;
    const cleanStart = (text: string): string => {
      read += text.length;
      return page.cleanStart(text);
    };
    const query = { ...EVERYTHING, text: "nothing that is there" };
    expect([...queryElements({ ...page, cleanStart }, query)]).toEqual([]);
    expect(read).toBe(10 * (words.length + 2));
  });

  it("reads an element only when it is taken", async () => {
    const { view, commit } = await open(form);
    const page = readPage(view(), commit(), null);
    const asked: bigint[] = [];
    const direct = {
      ...view().direct,
      testIdOf: (node: bigint) => {
        asked.push(node);
        return view().direct.testIdOf(node);
      },
    };
    const records = queryElements({ ...page, view: { ...view(), direct } }, EVERYTHING);
    expect(asked).toHaveLength(0);
    records.next();
    expect(asked).toHaveLength(1);
  });
});

describe("a query for a secret", () => {
  afterEach(closeApps);

  it("finds none that only several pieces make up", async () => {
    const pieces = ["hun", "ter22"];
    const { list } = await open(
      <div>
        <input type="password" aria-label="Password" defaultValue="hunter22" />
        <p data-testid="texts">{pieces}</p>
        <p data-testid="tags">
          say hun<b>ter22</b> twice
        </p>
      </div>,
    );
    expect(list({ text: "hunter22" })).toEqual([]);
    expect(list({ text: "say hunter22" })).toEqual([]);
    // The tag shows its piece alone; the two pieces of one element are taken out together.
    expect(list({ text: "ter22" }).map(label)).toEqual(["b"]);
    expect(list({ text: "ter22 twice" }).map(label)).toEqual([]);
    expect(list({ text: "twice" }).map(label)).toEqual(["tags"]);
  });
});

/** The page of `form` in an app that tells `receiver` of a press. */
async function told(receiver: (node: (testId: string) => bigint) => bigint | null) {
  const { view, commit, list } = await open(form);
  const cells: (readonly [number, number])[] = [];
  const { direct } = view();
  const node = (testId: string): bigint => BigInt(first(list({ testId })).id);
  const pressReceiver = (column: number, row: number): bigint | null => {
    cells.push([column, row]);
    return receiver(node);
  };
  const page = createPageSource();
  page.attach({
    ...view(),
    direct: { ...direct, events: { ...direct.events, pressReceiver } },
  });
  page.committed(commit());
  const at = first([...page.elements({ ...EVERYTHING, at: { column: 1, row: 0 } })]);
  return { page, cells, at, node };
}

describe("what a press at a cell goes to", () => {
  afterEach(closeApps);

  it("is the element the app names, also another one than is drawn there", async () => {
    const { at, cells, node } = await told((of) => of("save"));
    expect(at.testId).toBe("intro");
    expect(at.pointer).toEqual({ id: String(node("save")) });
    expect(cells).toEqual([[1, 0]]);
  });

  it("is nobody where the app says so", async () => {
    expect((await told(() => null)).at.pointer).toEqual({ id: null });
  });

  it("is not told where the app names something that is not on the page", async () => {
    expect((await told(() => 999_999n)).at.pointer).toBeNull();
  });

  it("is asked for a cell only", async () => {
    const { page, cells } = await told(() => null);
    cells.length = 0;
    const all = [...page.elements({ ...EVERYTHING, testId: "save" })];
    expect(first(all).pointer).toBeNull();
    expect(cells).toEqual([]);
  });
});
