import { afterEach, describe, expect, it } from "vitest";
import { createPageSource } from "../../src/console/page.ts";
import { closeApps, open, type WatchedApp } from "./page-app.tsx";

const SECRET = "hunter22";
const HEADER = "eyJhbGciOiJIUzI1NiJ9";
const CLAIMS = "eyJzdWIiOiIxMjM0NTY3ODkwIn0";
const SIGNATURE = "dozjgNryP4J3jVmNHl0w5N";

/** The rows cut into two columns, and the letters of the picture. */
function shot({ page }: WatchedApp, from: number) {
  const screen = page.screen({ kind: "screen", svg: true });
  if (screen === null || screen.svg === null) throw new Error("there is no screen");
  return {
    left: screen.text.map((row) => row.slice(0, from).trim()).join(""),
    right: screen.text
      .map((row) => row.slice(from))
      .join(" ")
      .trim(),
    letters: screen.svg.replaceAll(/<[^>]*>/gu, ""),
  };
}

describe("the screen as text", () => {
  afterEach(closeApps);

  it("has one string per row with wide characters and gaps where they are drawn", async () => {
    const { page } = await open(
      <div>
        <p>漢字 ok</p>
        <div className="flex h-8 gap-4">
          <span>left</span>
          <span>right</span>
        </div>
        <p className="pl-8">in</p>
      </div>,
      { columns: 20, rows: 5 },
    );
    const screen = page.screen({ kind: "screen", svg: false });
    expect(screen).toMatchObject({ v: 1, type: "screen", svg: null });
    expect(screen?.text).toEqual(["漢字 ok", "left  right", "", "    in", ""]);
  });

  it("has bullets for a password, in its field and where the app shows it", async () => {
    const { page } = await open(
      <div className="w-32">
        <input type="password" aria-label="Key" defaultValue={SECRET} />
        <p>{`You typed ${SECRET}!`}</p>
        <p className="break-all">{`1234567890${SECRET}`}</p>
        <p>
          hun<b>ter22</b>
        </p>
      </div>,
      { columns: 16, rows: 8 },
    );
    expect(page.screen({ kind: "screen", svg: false })?.text).toEqual([
      "••••••••",
      "You typed",
      "••••••••!",
      "1234567890••••••",
      "••",
      "••••••••",
      "",
      "",
    ]);
  });

  it.each([
    ["a JWT", `${HEADER}.${CLAIMS}.${SIGNATURE}`],
    ["a JWT with places to wrap", `${HEADER}\u200B.${CLAIMS}\u200B.${SIGNATURE}`],
    ["a JWT in a sentence", `your pass is ${HEADER}.${CLAIMS}.${SIGNATURE} for today`],
    ["a JWT after a word that ends a row", `the login key ${HEADER}.${CLAIMS}.${SIGNATURE}`],
    ["an AWS key", "the key AKIAIOSFODNN7EXAMPLE"],
    ["a Google key", `AIza${"Sy1".repeat(10)}`],
    ["a provider's token", `id: ${"x".repeat(7)} npm_abcdefgh123456`],
    ["a URL with a password", "postgres://orders:longpassword@db.local/orders"],
    ["a URL with a token", "https://example.com/callback?state=1&access_token=abcdef"],
  ])("has bullets for %s over several rows, and the text beside it", async (_name, secret) => {
    const app = await open(
      <div className="flex gap-4">
        <p className="w-28 break-all">{secret}</p>
        <p className="w-16">north south and more</p>
      </div>,
      { columns: 24, rows: 12 },
    );

    const { left, right, letters } = shot(app, 16);

    expect(left).toMatch(/^[• ]{24,}$/u);
    expect(right).toBe("north south and more");
    expect(letters).toContain("north");
    const pieces = Array.from({ length: secret.length - 5 }, (_, at) => secret.slice(at, at + 6));
    expect(pieces.filter((piece) => letters.includes(piece))).toEqual([]);
  });

  it("has bullets for a JWT over several rows of a field", async () => {
    const { page } = await open(
      <textarea
        aria-label="Pass"
        className="h-36 w-full break-all"
        defaultValue={`${HEADER}.${CLAIMS}.${SIGNATURE}`}
      />,
      { columns: 24, rows: 9 },
    );
    expect(page.screen({ kind: "screen", svg: false })?.text.join("")).toMatch(/^•+$/u);
  });

  it("has bullets for the piece of a token that a narrow field shows", async () => {
    const { page } = await open(
      <input aria-label="Pass" defaultValue={`key ${HEADER}.${CLAIMS}.${SIGNATURE}`} />,
      { columns: 24, rows: 1 },
    );
    expect(page.screen({ kind: "screen", svg: false })?.text.join("")).toMatch(/^[• ]+$/u);
  });

  it("keeps words that only look like a secret when they stand row under row", async () => {
    const text = "see http://host:80 me@example.com";
    const { page } = await open(<p>{text}</p>, { columns: 18, rows: 3 });
    expect(page.screen({ kind: "screen", svg: false })?.text).toEqual([
      "see http://host:80",
      "me@example.com",
      "",
    ]);
  });

  it("has no control codes", async () => {
    const { page } = await open(<p>{"a\u001B[2Jb\u0007c\u202Ed"}</p>);
    const text = page.screen({ kind: "screen", svg: true });
    expect(JSON.stringify(text)).not.toMatch(/\p{Cc}|\u202E|\\u00|\\[bf]/u);
  });

  it("is null before the first frame, and nothing else is there either", () => {
    const page = createPageSource();
    expect(page.screen({ kind: "screen", svg: true })).toBeNull();
    expect(page.maskedValues()).toEqual([]);
    expect(page.surface()).toEqual({ columns: 0, rows: 0, route: null, cellPixels: null });
  });

  it("tells its size, and no size of a cell where layout is in cells", async () => {
    const { page } = await open(<p>text</p>, { columns: 30, rows: 4 });
    expect(page.surface()).toMatchObject({ columns: 30, rows: 4, cellPixels: null });
  });
});
