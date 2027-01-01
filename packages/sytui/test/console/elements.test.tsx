import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { ElementRecord } from "../../src/console/schema.ts";
import { closeApps, open } from "./page-app.tsx";

function one(records: readonly ElementRecord[], testId: string): ElementRecord {
  const found = records.find((record) => record.testId === testId);
  if (found === undefined) throw new Error(`no element ${testId}`);
  return found;
}

function Card() {
  return (
    <section data-testid="card">
      <p>
        Hello <b>bold</b> world
      </p>
    </section>
  );
}

const pair = (text: string) => (
  <div data-testid="a">
    <p data-testid="b">{text}</p>
  </div>
);

const rows = (names: readonly string[]) =>
  names.map((name) => (
    <div key={name} data-testid={name} className="h-4 w-full shrink-0">
      {name}
    </div>
  ));

const SECRET = "hunter22";

function Login({ password }: { readonly password: string }) {
  return (
    <form data-testid="form" data-hint={password} aria-label={`Form ${password}`}>
      <input type="password" aria-label="Password" value={password} readOnly />
      <input type="password" aria-label="Again" defaultValue={password} />
      <input type="password" aria-label="Empty" placeholder="Choose one" />
      <p>{`You typed ${password} there`}</p>
    </form>
  );
}

function Echo() {
  const [typed, setTyped] = useState("");
  return (
    <div>
      <input type="password" aria-label="Password" autoFocus onChange={setTyped} />
      <p>{`You typed ${typed}!`}</p>
    </div>
  );
}

describe("the list of elements", () => {
  afterEach(closeApps);

  it("holds every element in page order, also one without a role and a test id", async () => {
    const { list } = await open(
      <main data-testid="page">
        <Card />
        <button>Save</button>
      </main>,
    );
    const records = list();
    expect(records.map(({ tag }) => tag)).toEqual(["main", "section", "p", "b", "button"]);
    const ids = new Set(records.map(({ id }) => id));
    for (const { parent } of records.slice(1)) expect(ids).toContain(parent);
    const paragraph = records[2];
    expect(paragraph).toMatchObject({
      tag: "p",
      testId: null,
      parent: one(records, "card").id,
      text: "Hello  world",
      redacted: false,
      visibility: "visible",
      clippedBy: null,
      scroll: null,
      pixels: null,
      pointer: null,
      styles: null,
      classes: null,
      box: { column: 0, row: 0, width: 40, height: 1 },
    });
    expect(paragraph?.component).toContain("Card");
    expect(records[4]).toMatchObject({ role: "button", name: "Save", text: "Save" });
    expect(records[4]?.state).toEqual({
      checked: null,
      disabled: false,
      expanded: null,
      selected: false,
    });
  });

  it("keeps the ids of elements over a rerender and tells the new frame", async () => {
    const { list, rerender } = await open(pair("one"));
    const before = list();
    await rerender(pair("two"));
    const after = list();
    expect(after.map(({ id }) => id)).toEqual(before.map(({ id }) => id));
    expect(one(after, "b").text).toBe("two");
    expect(after[0]?.frame).not.toBe(before[0]?.frame);
  });

  it("tells the value and the focus of a field that keeps its own text", async () => {
    const { list, type } = await open(
      <div>
        <input data-testid="name" defaultValue="Ada" aria-label="Name" autoFocus />
        <input data-testid="city" value="Bern" aria-label="City" readOnly />
      </div>,
    );
    await type("!");
    const records = list();
    expect(one(records, "name")).toMatchObject({ value: "Ada!", text: null, focused: true });
    expect(one(records, "city")).toMatchObject({ value: "Bern", focused: false });
  });

  it("shows no control codes of the app's text", async () => {
    const { list } = await open(
      <div data-testid={"id\u001B[31m"} aria-label={"na\u0007me"} role="group">
        {"a\u001B]0;title\u0007b\u009B2Jc\nd"}
      </div>,
    );
    const answer = list();
    expect(answer[0]?.text).toContain("b");
    // JSON writes the low control codes as escapes and the high ones as they are.
    expect(JSON.stringify(answer)).not.toMatch(/\p{Cc}|\\u00|\\[bfnrt]/u);
  });
});

describe("what cuts an element", () => {
  afterEach(closeApps);

  it("is the box that hides its overflow", async () => {
    const { list } = await open(
      <div data-testid="list" className="h-8 w-20 overflow-hidden">
        {rows(["r1", "r2", "r3"])}
      </div>,
    );
    const records = list();
    expect(one(records, "r2")).toMatchObject({ visibility: "visible", clippedBy: null });
    expect(one(records, "r3")).toMatchObject({
      visibility: "hidden",
      shown: null,
      clippedBy: one(records, "list").id,
      box: { column: 0, row: 2, width: 10, height: 1 },
    });
    expect(one(records, "list").scroll).toEqual({ x: 0, y: 0, width: 10, height: 3 });
  });

  it("is the inner of two scroll boxes where that one cuts, else the outer", async () => {
    const { list } = await open(
      <div data-testid="outer" className="h-16 w-40 overflow-hidden">
        <div data-testid="inner" className="h-8 w-20 shrink-0 overflow-hidden border">
          {rows(["a1", "a2"])}
        </div>
        <div data-testid="tall" className="h-16 w-80 shrink-0">
          tall
        </div>
        {rows(["last"])}
      </div>,
      { columns: 60, rows: 12 },
    );
    const records = list();
    const outer = one(records, "outer").id;
    expect(one(records, "a2")).toMatchObject({
      visibility: "hidden",
      clippedBy: one(records, "inner").id,
    });
    expect(one(records, "tall")).toMatchObject({
      visibility: "clipped",
      clippedBy: outer,
      shown: { column: 0, row: 2, width: 20, height: 2 },
    });
    expect(one(records, "last")).toMatchObject({ visibility: "hidden", clippedBy: outer });
  });

  it("is the box that places an absolute one, not the one written around it", async () => {
    const { list } = await open(
      <div data-testid="frame" className="relative h-24 w-40 overflow-hidden">
        <div data-testid="list" className="h-8 w-24 overflow-auto">
          <div data-testid="menu" className="absolute top-4 left-8 h-32 w-24">
            menu
          </div>
          <div data-testid="gone" className="absolute top-28 left-8 h-4 w-24">
            gone
          </div>
          <div data-testid="late" className="h-48 w-12 shrink-0">
            late
          </div>
        </div>
      </div>,
    );
    const records = list();
    expect(one(records, "menu").clippedBy).toBe(one(records, "frame").id);
    expect(one(records, "gone")).toMatchObject({
      visibility: "hidden",
      clippedBy: one(records, "frame").id,
    });
    expect(one(records, "late").clippedBy).toBe(one(records, "list").id);
  });

  it("is never a box that shows what does not fit it", async () => {
    const { list } = await open(
      <div data-testid="outer" className="h-12 w-40 overflow-hidden">
        <div data-testid="small" className="h-4 w-20">
          <div data-testid="tall" className="h-32 w-20">
            <div className="h-20">tall</div>
            <div data-testid="deep">deep</div>
          </div>
        </div>
      </div>,
    );
    const records = list();
    expect(one(records, "tall").clippedBy).toBe(one(records, "outer").id);
    expect(one(records, "deep").clippedBy).toBe(one(records, "outer").id);
    expect(one(records, "small").scroll).toBeNull();
  });

  it("is told with the content of a box that nobody has scrolled yet", async () => {
    const { list } = await open(
      <div data-testid="log" className="h-8 w-20 overflow-y-auto">
        {rows(["r1", "r2", "r3"])}
      </div>,
    );
    const records = list();
    expect(one(records, "log").scroll).toEqual({ x: 0, y: 0, width: 10, height: 3 });
    expect(one(records, "r3").clippedBy).toBe(one(records, "log").id);
  });

  it("is the screen for what lies past its edge", async () => {
    const { list } = await open(
      <div>
        <div data-testid="tall" className="h-64 w-8 shrink-0">
          tall
        </div>
        <div data-testid="below" className="h-4 w-8">
          below
        </div>
      </div>,
    );
    const records = list();
    expect(one(records, "tall")).toMatchObject({ visibility: "clipped", clippedBy: "screen" });
    expect(one(records, "below")).toMatchObject({ visibility: "hidden", clippedBy: "screen" });
  });
});

describe("a password", () => {
  afterEach(closeApps);

  it("is in no answer and marked where it was left out", async () => {
    const { list, page, type } = await open(<Login password={SECRET} />);
    await type("\t");
    const records = list();
    expect(JSON.stringify(records)).not.toContain(SECRET);
    const fields = records.filter(({ tag }) => tag === "input");
    expect(fields).toHaveLength(3);
    for (const field of fields) expect(field).toMatchObject({ value: null, redacted: true });
    expect(records.find(({ tag }) => tag === "p")?.text).toBe("You typed <redacted> there");
    for (const text of [SECRET, "hunter", "typed hunter"]) expect(list({ text })).toEqual([]);
    expect(list({ testId: SECRET })).toEqual([]);
    expect(page.maskedValues()).toEqual([SECRET]);
  });

  it("typed into a field is taken out of what the app shows of it", async () => {
    const { list, page, type } = await open(<Echo />);
    await type(SECRET);
    expect(page.maskedValues()).toEqual([SECRET]);
    expect(list().find(({ tag }) => tag === "p")?.text).toBe("You typed <redacted>!");
  });

  it("is known while the app is told of it", async () => {
    const heard: (readonly string[])[] = [];
    const watched = await open(
      <input
        type="password"
        aria-label="Password"
        value="before"
        autoFocus
        onChange={() => heard.push(watched.page.maskedValues())}
      />,
    );
    await watched.type("X");
    expect(heard).toHaveLength(1);
    expect(heard[0]).toContain("beforeX");
  });
});
