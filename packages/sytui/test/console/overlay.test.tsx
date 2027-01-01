import { afterEach, describe, expect, it } from "vitest";
import { closeConsoled, consoled, KEYS, mouse, type ConsoledApp } from "./overlay-app.tsx";

/** An order whose button the box around it cuts off. */
function Order() {
  return (
    <main data-testid="page" className="flex flex-col w-full">
      <h1 className="font-bold">Table 7</h1>
      <input aria-label="Note" />
      <section data-testid="order" className="flex flex-col h-[3lh] w-[20ch] overflow-hidden">
        <p className="shrink-0">Espresso</p>
        <p className="shrink-0 h-[1lh] w-[30ch]">Water</p>
        <p className="shrink-0">Bread</p>
        <button data-testid="pay" className="shrink-0 bg-red-700">
          Pay
        </button>
      </section>
    </main>
  );
}

const shown = ({ seen }: ConsoledApp): string => seen().join("\n");

/** The line of the overlay that begins with `label`. */
const field = (app: ConsoledApp, label: string): string | undefined =>
  app
    .seen()
    .find((line) => line.startsWith(` ${label} `))
    ?.slice(label.length + 1)
    .trim();

async function press(app: ConsoledApp, ...keys: readonly (keyof typeof KEYS)[]): Promise<void> {
  for (const key of keys) await app.type(KEYS[key]);
}

/** What tells the element shown from others. */
const titleOf = (app: ConsoledApp): string | undefined =>
  field(app, "test id") ?? field(app, "text") ?? field(app, "name");

const channels = (color: string | null): readonly number[] =>
  (/^rgb\((\d+),(\d+),(\d+)\)$/u.exec(color ?? "") ?? []).slice(1).map(Number);

function distance(one: string | null, other: string | null): number {
  const from = channels(other);
  return Math.hypot(...channels(one).map((value, index) => value - (from[index] ?? 0)));
}

const list = (items: readonly string[]) => (
  <main className="flex flex-col">
    <ul data-testid="list" className="flex flex-col">
      {items.map((item) => (
        <li key={item}>{item}</li>
      ))}
    </ul>
  </main>
);

describe.skipIf(process.platform === "win32")("the element inspector", () => {
  afterEach(closeConsoled);

  it("opens with shift+f12 at the focused element and closes with it or Escape", async () => {
    const app = await consoled(
      <main className="flex flex-col">
        <p>Name</p>
        <input aria-label="Guest" defaultValue="Ada" />
      </main>,
      { columns: 60 },
    );
    const before = app.seen();

    for (const close of ["toggle", "escape"] as const) {
      await press(app, "toggle");
      expect(shown(app)).toContain(" input Guest");
      expect(field(app, "state")).toBe("focused");
      expect(field(app, "value")).toBe("Ada");

      await press(app, close);
      expect(app.seen()).toEqual(before);
    }
  });

  it("walks the tree with the arrow keys and the page with Tab", async () => {
    const app = await consoled(<Order />, { columns: 60 });
    const walked: (string | undefined)[] = [];
    const walk = async (...keys: readonly (keyof typeof KEYS)[]): Promise<void> => {
      for (const key of keys) {
        await press(app, key);
        walked.push(titleOf(app));
      }
    };
    await press(app, "toggle");

    await walk("up", "up", "down", "right", "right", "down", "right", "left", "left", "up");
    await walk("tab", "tab", "backTab");

    expect(walked.join(", ")).toBe(
      "page, page, Table 7, Note, order, Espresso, Water, Espresso, pay, order, Espresso, Water, Espresso",
    );
  });

  it("points at the element under the mouse", async () => {
    const app = await consoled(<Order />, { columns: 60 });
    await press(app, "toggle");

    await app.type(mouse("move", 2, 3));
    expect(field(app, "text")).toBe("Water");

    await app.type(mouse("press", 2, 0));
    expect(field(app, "name")).toBe("Table 7");
  });

  it("shows the record inspect answers with", async () => {
    const app = await consoled(<Order />, { columns: 100 });
    const [, record] = await app.ask("inspect", "--testid", "pay", "--styles");
    await press(app, "toggle");

    expect(record).toMatchObject({ tag: "button", component: "Order", role: "button" });
    await press(app, "right", "down", "left");
    expect(shown(app)).toContain(" button Pay");
    expect(app.seen().find((line) => line.startsWith(" in "))).toMatch(/^ in +Order/u);
    expect(app.seen().find((line) => line.startsWith(" role "))).toMatch(/^ role +button/u);
    expect(app.seen().find((line) => line.startsWith(" id "))).toContain(String(record?.["id"]));
    expect(app.seen().find((line) => line.startsWith(" box "))).toContain("20 x 1 at 0,5");
    expect(shown(app)).toMatch(/background-color +var\(--color-red-700\) +bg-red-700/u);
  });

  it("says what cuts an element off and marks where it would be", async () => {
    const app = await consoled(<Order />, { columns: 60 });
    const [, order] = await app.ask("inspect", "--testid", "order");
    const plain = app.ground(1, 5);
    await press(app, "toggle", "right", "down", "left");

    expect(field(app, "shown")).toBe("nothing");
    expect(field(app, "cut by")).toBe(`section order (id ${String(order?.["id"])})`);
    const hidden = app.ground(1, 5);
    expect(hidden).not.toBe(plain);

    // Water is wider than the box: its shown part and the rest differ.
    await app.type(mouse("move", 2, 3));
    expect(field(app, "box")).toBe("30 x 1 at 0,3");
    expect(field(app, "shown")).toBe("20 x 1 at 0,3");
    expect(app.ground(25, 3)).toBe(hidden);
    expect(app.ground(5, 3)).not.toBe(hidden);
    expect(app.ground(5, 3)).not.toBe(plain);
    expect(app.ground(35, 3)).toBe(plain);
    expect(app.ground(5, 2)).toBe(plain);
  });

  it.each(["bg-[#5b5bf0]", "bg-[#0f766e]", "bg-white", "bg-black"])(
    "keeps its mark apart from %s and the text in it",
    async (ground) => {
      const app = await consoled(<p className={`${ground} w-[10ch]`}>Total</p>, { columns: 60 });
      const plain = app.ground(2, 0);
      await press(app, "toggle");

      const marked = app.ground(2, 0);
      expect(distance(marked, plain)).toBeGreaterThan(40);
      expect(app.seen()[0]).toBe("Total");
    },
  );

  it("shows no value of a password field", async () => {
    const app = await consoled(<input type="password" aria-label="PIN" defaultValue="hunter22" />, {
      columns: 100,
    });
    await press(app, "toggle");

    expect(shown(app)).toContain(" input PIN");
    expect(app.seen().find((line) => line.startsWith(" value "))).toMatch(/^ value +hidden/u);
    expect(shown(app)).not.toContain("hunter22");
  });

  it("fits 40x12 and scrolls to the rest of the record", async () => {
    const app = await consoled(<Order />, { columns: 40, rows: 12 });
    await press(app, "toggle", "right", "down", "left");

    expect(app.seen()).toHaveLength(12);
    expect(Math.max(...app.seen().map((line) => line.length))).toBeLessThanOrEqual(40);
    expect(field(app, "cut by")).toContain("section order");
    expect(shown(app)).not.toContain("bg-red-700");
    expect(shown(app)).toMatch(/PgDn \d+ more/u);

    for (let page = 0; page < 5; page += 1) await press(app, "pageDown");
    expect(shown(app)).toContain("PgUp back");
    expect(field(app, "cut by")).toBeUndefined();
    await app.type(mouse("wheel", 2, 2));
    await press(app, "pageUp", "pageUp", "pageUp", "pageUp", "pageUp");
    expect(field(app, "cut by")).toContain("section order");
  });

  it("uses no arrows on a terminal that draws ASCII only", async () => {
    const app = await consoled(<Order />, { columns: 80, ascii: true });
    await press(app, "toggle");

    expect(app.seen().at(-1)).toMatch(/^ [ -~]+Esc close$/u);
  });

  it("follows the app, and goes to the element around one that is gone", async () => {
    const app = await consoled(list(["one", "two"]), { columns: 60 });
    await press(app, "toggle");
    await app.type(mouse("move", 0, 1));
    expect(field(app, "box")).toBe("60 x 1 at 0,1");

    await app.rerender(list(["zero", "one", "two"]));
    expect(field(app, "box")).toBe("60 x 1 at 0,2");

    await app.rerender(list(["zero", "one"]));
    expect(field(app, "test id")).toBe("list");
  });
});
