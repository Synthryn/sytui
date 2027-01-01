import { afterEach, describe, expect, it } from "vitest";
import { createPageSource } from "../../src/console/page.ts";
import { closeApps, open } from "./page-app.tsx";

const SECRET = "hunter22";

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
