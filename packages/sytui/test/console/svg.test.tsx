import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { onlyDraws } from "../../src/console/client-svg.ts";
import { readPage, type Page } from "../../src/console/elements-tree.ts";
import { readCells, type ScreenCells } from "../../src/console/screen-cells.ts";
import { screenRecord } from "../../src/console/screen.ts";
import { screenSvg } from "../../src/console/svg.ts";
import { CONSOLE_LIMITS } from "../../src/console/schema.ts";
import { readNativeComputedStyle } from "../../src/host/native-computed-style.ts";
import type { NativeInputTarget } from "../../src/host/native-public-types.ts";
import { Image, ThemeProvider } from "../../src/index.ts";
import { encodePng } from "../../src/components/shared/png.ts";
import { closeApps, open, type WatchedApp } from "./page-app.tsx";
import { parseXml, type XmlElement } from "./parse-xml.ts";

const svgOf = ({ page }: WatchedApp): string =>
  page.screen({ kind: "screen", svg: true })?.svg ?? "";

/** Each element as its attributes with its text. */
const flat = (elements: readonly XmlElement[]) =>
  elements.map(({ name, text, attributes }) => ({
    name,
    text,
    ...Object.fromEntries(attributes),
  }));

const texts = (elements: readonly XmlElement[]): string[] =>
  elements.filter(({ name }) => name === "text").map(({ text }) => text);

/** The page as it is where the terminal draws graphics. */
function graphicsPage(app: WatchedApp): Page {
  const view = app.view();
  const session = view.session();
  const observed = session?.terminalObservation?.() ?? null;
  if (session === null || observed === null) throw new Error("the session is open");
  return readPage(
    {
      ...view,
      session: () => ({
        ...session,
        terminalObservation: () => ({ ...observed, paintedBackend: "kitty" as const }),
        readComputedStyle: (node: NativeInputTarget) =>
          readNativeComputedStyle(session, node) ?? {},
      }),
    },
    app.commit(),
    null,
  );
}

const onGraphics = (app: WatchedApp): string => screenRecord(graphicsPage(app), true)?.svg ?? "";

/** The screen with the first `count` cells on a ground of #ffcc00, as the engine packs it. */
function selected(page: Page, count: number): ScreenCells {
  const screen = readCells(page);
  if (screen === null) throw new Error("the frame is held");
  const styleId = String((1n << 63n) | (((1n << 24n) | 0xffcc00n) << 33n));
  const cells = screen.cells.map((cell, index) => (index < count ? { ...cell, styleId } : cell));
  return { ...screen, cells };
}

/** The colours of the boxes of a picture, the lowest first. */
const groundsOf = (svg: string): readonly string[] =>
  parseXml(svg).flatMap(({ name, attributes }) =>
    name === "rect" ? [attributes.get("fill") ?? ""] : [],
  );

const RED_DOT = Buffer.from(encodePng(1, 1, Uint8Array.of(255, 0, 0))).toString("base64");

describe("the picture of the screen", () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    await closeApps();
  });

  it("is XML whatever the app writes, and says that it is approximate", async () => {
    const written = `<b>"Tom" & 'Jerry'</b>]]>&amp;`;
    const svg = svgOf(await open(<p>{written}</p>));
    const elements = parseXml(svg);
    expect(onlyDraws(svg)).toBe(true);
    expect(elements.find(({ name }) => name === "desc")?.text).toContain("approximate");
    expect(texts(elements).join(" ")).toBe(written);
  });

  it("has the colours and the weight of the cells, and wide characters in their place", async () => {
    const elements = parseXml(
      svgOf(
        await open(
          <div>
            <p className="bg-[#5f87af] font-bold text-[#ff8000] underline">漢 word</p>
          </div>,
          { columns: 10, rows: 2 },
        ),
      ),
    );
    expect(flat(elements)).toContainEqual(
      expect.objectContaining({ name: "rect", width: "80", fill: "rgb(95,135,175)" }),
    );
    expect(flat(elements)).toContainEqual(
      expect.objectContaining({
        text: "word",
        x: "24",
        fill: "#ff8000",
        textLength: "32",
        "font-weight": "bold",
        "text-decoration": "underline",
      }),
    );
  });

  it("holds no password", async () => {
    const svg = svgOf(
      await open(
        <div>
          <input type="password" aria-label="Key" defaultValue="hunter22" />
          <p>You typed hunter22</p>
        </div>,
      ),
    );
    expect(svg).not.toContain("hunter");
    expect(texts(parseXml(svg)).join("")).toContain("••••••••");
  });

  it("holds the app's picture where the terminal draws it, else a box with its name", async () => {
    const source = { mimeType: "image/png", data: RED_DOT, width: 1, height: 1 } as const;
    const bounds = { columns: 4, rows: 2 };
    const app = await open(
      <div>
        <Image alt="a dot" source={source} bounds={bounds} />
        <Image
          alt={`cut "dot" <1>`}
          source={source}
          bounds={bounds}
          crop={{ x: 0, y: 0, width: 1, height: 1 }}
        />
      </div>,
    );
    const svg = onGraphics(app);
    expect(onlyDraws(svg)).toBe(true);
    const elements = parseXml(svg);
    const images = elements.filter(({ name }) => name === "image");
    expect(images.map(({ attributes }) => attributes.get("href"))).toEqual([
      `data:image/png;base64,${RED_DOT}`,
    ]);
    expect(images[0]?.attributes.get("width")).toBe("32");
    expect(texts(elements)).toContain(`cut "dot" <1>`);
    expect(parseXml(svgOf(app)).some(({ name }) => name === "image")).toBe(false);
  });

  it.each([
    [2, 2],
    [3, 0],
  ])("of %i elements with one large file encodes it %i times", async (elements, times) => {
    // Three of them are larger than an answer, which two are not.
    const size = { width: 585, height: 585 };
    const noise = randomBytes(size.width * size.height * 3);
    const data = Buffer.from(encodePng(size.width, size.height, noise)).toString("base64");
    const source = { mimeType: "image/png", data, ...size } as const;
    const names = Array.from({ length: elements }, (_, index) => `photo ${index}`);
    const app = await open(
      <div>
        {names.map((name) => (
          <Image key={name} alt={name} source={source} bounds={{ columns: 9, rows: 1 }} />
        ))}
      </div>,
    );
    const toText = vi.spyOn(Buffer.prototype, "toString");

    const svg = onGraphics(app);

    expect(toText.mock.calls.filter(([encoding]) => encoding === "base64")).toHaveLength(times);
    const drawn = parseXml(svg);
    expect(drawn.filter(({ name }) => name === "image")).toHaveLength(times);
    expect(texts(drawn).filter((text) => text.startsWith("photo"))).toEqual(names.slice(times));
    const note = drawn.find(({ name }) => name === "desc")?.text;
    expect(note?.includes("too large to send and only named")).toBe(times === 0);
  });

  it("has the frame and the ground of a box that is no longer in the cells", async () => {
    const app = await open(
      <div className="h-8 overflow-hidden">
        <p className="h-12 w-16 rounded-[4px] border bg-[#fb2c36]">text</p>
      </div>,
    );
    const svg = onGraphics(app);
    expect(onlyDraws(svg)).toBe(true);
    expect(flat(parseXml(svg))).toContainEqual(
      expect.objectContaining({
        name: "rect",
        x: "0.5",
        width: "63",
        height: "47",
        rx: "4",
        fill: "#fb2c36",
        // The terminal's own colour.
        stroke: "#ffffff",
        "clip-path": expect.stringMatching(/^url\(#box-\d+\)$/u) as unknown,
      }),
    );
  });

  it("has the colours of the theme around a box, and a faded box faded", async () => {
    const app = await open(
      <ThemeProvider theme={{ "--color-primary": "#123456", "--color-border": "#654321" }}>
        <div className="opacity-50">
          <p className="w-16 rounded-full border border-border bg-primary">text</p>
          <p className="w-8 bg-transparent">none</p>
        </div>
      </ThemeProvider>,
    );
    const boxes = flat(parseXml(onGraphics(app))).filter(({ name }) => name === "rect");
    expect(boxes[1]).toMatchObject({
      fill: "#123456",
      stroke: "#654321",
      opacity: "0.5",
      height: "47",
      rx: "24",
    });
    // The second text has no ground to draw.
    expect(boxes.filter((box) => "opacity" in box)).toHaveLength(1);
  });

  it("draws a box over the ground around it, and selected text over the box", async () => {
    const app = await open(
      <div className="h-full w-full bg-[#101010]">
        <p className="h-4 w-16 rounded-full bg-[#123456]">selected</p>
      </div>,
    );
    const page = graphicsPage(app);
    const fills = groundsOf(screenSvg(page, selected(page, 4)));
    // The first is the picture's own ground; the cells around the box have a colour of a palette.
    expect(fills.slice(1).filter((fill, index, all) => fill !== all[index - 1])).toEqual([
      "rgb(0,95,95)",
      "rgb(18,18,18)",
      "#101010",
      "#123456",
      "#ffcc00",
    ]);
  });

  it("draws the box on top last, wherever it stands in the page", async () => {
    const app = await open(
      <div className="relative h-full w-full">
        <div className="absolute top-0 left-0 z-10 h-4 w-8 bg-[#aa0000]">top</div>
        <div className="h-4 w-16 bg-[#00aa00]">below</div>
      </div>,
    );
    const boxes = flat(parseXml(onGraphics(app))).filter(({ name }) => name === "rect");
    expect(boxes.at(-1)).toMatchObject({ fill: "#aa0000" });
  });

  it("keeps the letters of a proportional font together", async () => {
    const app = await open(<p>text</p>);
    const glyph = { row: 0, width: 1, rows: 1, styleId: "0" };
    const cells = ["S", "ig", "n", " i", "n", " ", " ", "x"];
    const svg = screenSvg(readPage(app.view(), app.commit(), null), {
      columns: 10,
      rows: 1,
      glyphs: cells.map((text, column) => ({ ...glyph, column, text })),
      cells: [],
    });
    const elements = flat(parseXml(svg));
    expect(elements[0]).toMatchObject({ "font-family": "sans-serif" });
    expect(elements.filter(({ name }) => name === "text")).toMatchObject([
      { text: "Sign in", x: "0", textLength: "40" },
      { text: "x", x: "56" },
    ]);
  });

  it("says so where it is too large to send", async () => {
    const app = await open(<p>text</p>);
    const columns = 400;
    const rows = 200;
    const glyphs = Array.from({ length: columns * rows }, (_, index) => ({
      row: Math.floor(index / columns),
      column: index % columns,
      width: 1,
      rows: 1,
      text: "→",
      styleId: "0",
    }));
    const svg = screenSvg(readPage(app.view(), app.commit(), null), {
      columns,
      rows,
      glyphs,
      cells: [],
    });
    expect(Buffer.byteLength(svg)).toBeLessThan(CONSOLE_LIMITS.answerBytes);
    expect(texts(parseXml(svg))).toEqual(["The picture of this screen is too large to send."]);
  });
});
