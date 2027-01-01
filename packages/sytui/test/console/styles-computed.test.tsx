import { afterEach, describe, expect, it, vi } from "vitest";
import { readPage, type Instance, type Page } from "../../src/console/elements-tree.ts";
import { createPageSource } from "../../src/console/page.ts";
import type { ElementStyle } from "../../src/console/schema.ts";
import { ComputedReader } from "../../src/console/styles-computed.ts";
import { readNativeComputedStyle } from "../../src/host/native-computed-style.ts";
import type { NativeInputTarget, NativeSessionHandle } from "../../src/host/native-public-types.ts";
import { ThemeProvider } from "../../src/index.ts";
import { closeApps, EVERYTHING, open, watch, type WatchedApp } from "./page-app.tsx";

function stylesOf({ list }: WatchedApp, testId = "one"): readonly ElementStyle[] {
  const styles = list({ testId, styles: true })[0]?.styles;
  if (styles === undefined || styles === null) throw new Error("the styles are not known");
  return styles;
}

const styleOf = (app: WatchedApp, property: string): ElementStyle | undefined =>
  stylesOf(app).find((style) => style.property === property);

function instanceOf({ list, view }: WatchedApp, testId = "one"): Instance {
  const instance = view().direct.elementOf(BigInt(list({ testId })[0]?.id ?? "0"));
  if (instance === undefined) throw new Error("the element is not on the page");
  return instance;
}

/** The app's page with the engine's read in place of `read`, which is handed the real one. */
function pageWith(
  app: WatchedApp,
  read: (session: NativeSessionHandle, node: NativeInputTarget) => unknown,
) {
  const view = app.view();
  const session = view.session();
  if (session === null) throw new Error("the session is open");
  const page = createPageSource();
  page.attach({
    ...view,
    session: () =>
      Object.assign(
        { ...session, terminalObservation: () => session.terminalObservation?.() ?? null },
        { readComputedStyle: (node: NativeInputTarget) => read(session, node) },
      ),
  });
  page.committed(app.commit());
  return page;
}

const widthOf = (page: Page, instance: Instance) =>
  new ComputedReader(page).of(instance, ["width"])("width");

const box = (text: string) => (
  <div data-testid="one" className="border p-4">
    {text}
  </div>
);

describe("what the engine makes of a style", () => {
  afterEach(closeApps);

  it.each([
    ["bg-[#314158]", "background-color", { kind: "color", text: "#314158" }],
    ["text-[#314158]/50", "color", { kind: "color", text: "#31415880" }],
    ["h-8", "height", { kind: "length", text: "2 cells", cells: 2, pixels: 32 }],
    ["w-1/2", "width", { kind: "length", text: "20 cells", cells: 20, pixels: 160 }],
    ["w-2", "width", { kind: "length", text: "1 cell", cells: 1, pixels: 8 }],
    ["m-0", "margin", { kind: "length", text: "0px", cells: 0, pixels: 0 }],
    ["rounded-[6px]", "border-radius", { kind: "length", text: "6px", cells: null, pixels: 6 }],
    ["font-bold", "font-weight", { kind: "number", text: "700", number: 700 }],
    ["max-w-none", "max-width", { kind: "keyword", text: "none" }],
    // The engine tells nothing about shadows.
    ["shadow-md", "box-shadow", null],
  ])("is told beside what is written: %s", async (className, property, computed) => {
    const app = await open(
      <div>
        <p data-testid="one" className={className}>
          text
        </p>
      </div>,
    );
    expect(styleOf(app, property)).toMatchObject({ property, from: className, computed });
  });

  it("is the colour of the theme around the element", async () => {
    const app = await open(
      <ThemeProvider theme={{ "--color-primary": "#123456" }}>
        <p data-testid="one" className="bg-primary">
          text
        </p>
      </ThemeProvider>,
    );
    expect(styleOf(app, "background-color")).toMatchObject({
      value: "var(--color-primary)",
      computed: { kind: "color", text: "#123456" },
    });
  });

  it("is a list in the order of CSS for sides, corners and tracks that differ", async () => {
    const app = await open(
      <div
        data-testid="one"
        className="grid grid-cols-[48px_1fr] overflow-hidden rounded-[6px] border-x border-dashed p-4"
      >
        text
      </div>,
    );
    const texts = new Map(
      stylesOf(app).map(({ property, computed }) => [property, computed?.text]),
    );
    expect(Object.fromEntries(texts)).toMatchObject({
      padding: "1 cell 2 cells",
      "border-style": "none dashed",
      "border-radius": "6px",
      overflow: "hidden",
      "grid-template-columns": "6 cells 1fr",
    });
    const sides = [1, 2, 1, 2].map((cells) => expect.objectContaining({ cells }) as unknown);
    expect(styleOf(app, "padding")?.computed).toMatchObject({ kind: "list", items: sides });
  });

  it("tells the side of a border that was given a style of its own", async () => {
    const app = await open(
      <div data-testid="one" className="rounded-[6px] rounded-tr-none border" />,
    );
    expect(styleOf(app, "border-top-right-radius")?.computed?.text).toBe("0px");
    expect(styleOf(app, "border-bottom-left-radius")?.computed?.text).toBe("6px");
  });

  it("is asked for once for each element, and only with styles", async () => {
    const app = await open(
      <div data-testid="one" className="border p-4">
        <p className="m-2 rounded">text</p>
      </div>,
    );
    const read = vi.fn<typeof readNativeComputedStyle>(readNativeComputedStyle);
    const page = pageWith(app, read);
    const ids = [...page.elements(EVERYTHING)].map(({ id }) => id);
    page.screen({ kind: "screen", svg: true });
    expect(read).not.toHaveBeenCalled();
    expect([...page.elements({ ...EVERYTHING, styles: true })]).toHaveLength(ids.length);
    expect(read.mock.calls.map(([, { node }]) => node)).toEqual(ids);
  });

  it("is not asked for again where the engine told nothing of the same properties", async () => {
    const app = await open(
      <div>
        <p className="shadow-md">one</p>
        <p className="shadow-lg">two</p>
        <p data-testid="one" className="w-2 shadow-lg">
          three
        </p>
      </div>,
    );
    const read = vi.fn<typeof readNativeComputedStyle>(readNativeComputedStyle);
    const records = [...pageWith(app, read).elements({ ...EVERYTHING, styles: true })];
    const paragraphs = records.filter(({ tag }) => tag === "p").map(({ id }) => id);
    const asked = read.mock.calls.map(([, { node }]) => node);
    expect(paragraphs.filter((id) => asked.includes(id))).toEqual([paragraphs[0], paragraphs[2]]);
    expect(
      records.at(-1)?.styles?.find(({ property }) => property === "width")?.computed?.text,
    ).toBe("1 cell");
  });

  it("is asked for no more after the engine failed, which can take seconds", async () => {
    const app = await open(
      ["a", "b", "c"].map((text) => (
        <p key={text} className="w-2">
          {text}
        </p>
      )),
    );
    const read = vi.fn<() => never>(() => {
      throw new Error("the engine did not answer");
    });
    const records = [...pageWith(app, read).elements({ ...EVERYTHING, styles: true })];
    expect(records).toHaveLength(3);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("holds no password", async () => {
    const app = await open(
      <div>
        <input type="password" aria-label="Key" defaultValue="space-between" />
        <p data-testid="one" className="flex justify-between">
          text
        </p>
      </div>,
    );
    expect(styleOf(app, "justify-content")?.computed?.kind).toBe("keyword");
    expect(JSON.stringify(stylesOf(app))).not.toContain("space-between");
  });

  it("is null for each style where the engine throws, and the app goes on", async () => {
    const app = await open(box("before"));
    const page = pageWith(app, () => {
      throw new Error("nothing is drawn yet");
    });
    const [record] = page.elements({ ...EVERYTHING, testId: "one", styles: true });
    expect(record?.styles?.map(({ property, computed }) => [property, computed])).toEqual([
      ["border-style", null],
      ["border-width", null],
      ["padding", null],
    ]);
    await app.rerender(box("after"));
    expect(app.list({ testId: "one" })[0]?.text).toBe("after");
  });

  it("is null for an element that is gone and for an app that has ended", async () => {
    const app = await watch(
      <div>
        <p data-testid="one" className="w-2">
          text
        </p>
        <p>more</p>
      </div>,
    );
    const instance = instanceOf(app);
    const page = readPage(app.view(), app.commit(), null);
    expect(widthOf(page, instance)?.text).toBe("1 cell");
    await app.rerender(<p data-testid="two">more</p>);
    const left = instanceOf(app, "two");
    expect(widthOf(page, instance)).toBeNull();
    expect(widthOf(page, left)).not.toBeNull();
    await app.close();
    expect(widthOf(page, left)).toBeNull();
  });
});
