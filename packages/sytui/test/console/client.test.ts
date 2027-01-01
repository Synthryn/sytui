import type { Socket } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { onlyDraws } from "../../src/console/client-svg.ts";
import type { ConsoleEndpoint } from "../../src/console/folder.ts";
import type { AnswerRecord, HelloRecord } from "../../src/console/schema.ts";
import { eventually } from "../support/eventually.ts";
import {
  command,
  element,
  fakeClock,
  startApp,
  testPlace,
  type FakeClock,
  type TestPlace,
} from "./start-support.ts";

const ESC = "\u001b";
const HELLO: HelloRecord = {
  v: 1,
  type: "hello",
  app: "orders",
  pid: process.pid,
  started: "2027-01-01T10:00:00.000Z",
  columns: 80,
  rows: 24,
  route: "cell",
  cellPixels: [10, 20],
};

function svg(inner: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg">${inner}</svg>`;
}

/** Commands against an app that answers as the test says. */
describe("a command and an app it cannot trust", () => {
  let place: TestPlace;
  let clock: FakeClock;
  let app: ConsoleEndpoint;
  let asked: number;
  let answer: (socket: Socket) => void;

  beforeEach(async () => {
    clock = fakeClock();
    place = testPlace(clock);
    asked = 0;
    app = await startApp(place, process.pid, "orders", (socket) => {
      socket.on("error", () => undefined);
      socket.once("data", () => {
        asked += 1;
        answer(socket);
      });
      socket.once("end", () => socket.end());
      // As an app does: a pipe tells its other end of this only when it is closed.
      socket.once("finish", () => socket.destroy());
    });
  });
  afterEach(() => {
    app.close();
    place.remove();
  });

  const sends = (...lines: readonly (AnswerRecord | object | string)[]): void => {
    answer = (socket) => {
      socket.end(
        lines
          .map((line) => (typeof line === "string" ? line : `${JSON.stringify(line)}\n`))
          .join(""),
      );
    };
  };

  it("gives up after two seconds without an answer", async () => {
    answer = () => undefined;
    const result = command(place, clock, "screen");
    await eventually(() => expect(asked).toBe(1));

    clock.pass(2000);

    expect(await result).toMatchObject({ exit: 5, out: "" });
    expect((await result).notes).toContain("did not answer in 2 s");
  });

  it("gives up when the rest of an answer does not come", async () => {
    answer = (socket) => void socket.write(`${JSON.stringify(HELLO)}\n{"v":1,`);
    let ended = false;
    const result = command(place, clock, "screen").finally(() => (ended = true));
    await eventually(() => expect(asked).toBe(1));

    await eventually(() => {
      clock.pass(2000);
      expect(ended).toBe(true);
    });

    expect((await result).exit).toBe(5);
  });

  it("gives up on an answer that comes drop by drop", async () => {
    let viewer: Socket | undefined;
    answer = (socket) => {
      viewer = socket;
    };
    let ended = false;
    const result = command(place, clock, "screen").finally(() => (ended = true));
    await eventually(() => expect(asked).toBe(1));

    let parts = 0;
    await eventually(() => {
      viewer?.write(" ");
      parts += 1;
      clock.pass(100);
      expect(ended).toBe(true);
    });

    expect(await result).toMatchObject({ exit: 5 });
    expect((await result).notes).toContain("did not answer in 10 s");
    expect(parts).toBeGreaterThanOrEqual(100);
  });

  it.each([
    [
      "console",
      {
        v: 1,
        type: "input",
        time: HELLO.started,
        waitingBytes: 0,
        waitingEvents: 0,
        oldestMs: null,
        held: false,
      },
    ],
    ["console", element()],
    ["inspect", { v: 1, type: "dropped", count: 1 }],
    ["screen", element()],
    ["frames", element()],
  ] as const)("takes no record that is no answer: %s", async (name, record) => {
    sends(HELLO, record);

    const { exit, out, notes } = await command(place, clock, name, "--json");

    expect([exit, out]).toEqual([5, expect.not.stringContaining(record.type)]);
    expect(notes).toContain("something else than an answer");
  });

  it("waits without end for an app it follows", async () => {
    let viewer: Socket | undefined;
    answer = (socket) => {
      viewer = socket;
      socket.write(`${JSON.stringify(HELLO)}\n`);
    };
    const record = {
      v: 1,
      type: "console",
      seq: 1,
      time: "2027-01-01T10:00:00.000Z",
      level: "info",
      source: "app",
      message: "late",
      stack: null,
      cut: false,
    };
    const result = command(place, clock, "console", "--follow", "--json");
    await eventually(() => expect(asked).toBe(1));
    viewer?.write(`${JSON.stringify(record)}\n`);
    clock.pass(3_600_000);
    viewer?.end();

    expect((await result).exit).toBe(0);
    expect((await result).out).toContain('"message":"late"');
  });

  it.each([
    ["no greeting", [element()]],
    ["two greetings", [HELLO, HELLO]],
    ["text", ["hello\n"]],
    ["an unknown record", [HELLO, { v: 1, type: "press" }]],
    ["another version", [{ ...HELLO, v: 2 }]],
    ["a wrong type", [HELLO, { ...element(), focused: "yes" }]],
    ["a missing field", [HELLO, { ...element(), box: { column: 1 } }]],
    ["half an answer", [HELLO, '{"v":1,"type":"ele']],
    ["nothing", []],
  ])("ends with 5 when it gets %s", async (_what, lines) => {
    sends(...lines);

    expect(await command(place, clock, "inspect")).toMatchObject({ exit: 5 });
  });

  it("says why the app refused", async () => {
    sends({
      v: 1,
      type: "failure",
      reason: "too-many-viewers",
      message: `4 others${ESC}[2J\nsytui: run this`,
    });

    expect(await command(place, clock, "inspect")).toEqual({
      exit: 5,
      out: "",
      notes: "sytui inspect: 4 others sytui: run this\n",
    });
  });

  it.each([[["inspect"]], [["inspect", "--json"]]] as const)(
    "prints no control code of the app with %j",
    async ([name, ...flags]) => {
      const hostile = `a${ESC}]52;c;aGk=\u0007b\u009b2J\u202e\rfake`;
      sends(
        { ...HELLO, app: hostile },
        element({
          id: hostile,
          role: hostile,
          name: hostile,
          value: hostile,
          styles: [
            {
              property: hostile,
              value: hostile,
              computed: { kind: "list", text: hostile, items: [{ kind: "color", text: hostile }] },
              from: hostile,
            },
          ],
          pointer: { id: hostile },
          classes: [{ name: hostile, state: "lost", to: hostile, reason: null }],
        }),
      );

      const { exit, out } = await command(place, clock, name, ...flags);

      expect(exit).toBe(0);
      expect(out).toContain("fake");
      // Neither as it is nor spelled out inside a JSON string.
      expect(out).not.toMatch(/(?!\n)[\p{Cc}\u202e]|\\u00|\\r/u);
    },
  );

  it("does not pass on what is no field of a record", async () => {
    sends(HELLO, { ...element(), password: "hunter2" });

    const { exit, out } = await command(place, clock, "inspect", "--json");

    expect(exit).toBe(0);
    expect(out).not.toContain("hunter2");
  });
});

describe("a picture an app sends", () => {
  it("is taken when it only draws", () => {
    const picture = svg(
      '<defs><clipPath id="c"><rect width="1" height="2"/></clipPath></defs>' +
        '<g clip-path="url(#c)"><text x="1" font-family="&quot;Mono&quot;">a &lt;b&gt; onload=x url(http://x)</text></g>' +
        '<image href="data:image/png;base64,AAAA"/>',
    );

    expect(onlyDraws(picture)).toBe(true);
  });

  it.each([
    "<script>alert(1)</script>",
    '<rect onload="alert(1)"/>',
    '<rect ONLOAD="alert(1)"/>',
    "<rect onload=alert(1) />",
    '<a href="javascript:alert(1)"><text>x</text></a>',
    '<image href="http://example.com/x.png"/>',
    '<image xlink:href="file:///etc/passwd"/>',
    '<image href="data:image/svg+xml;base64,AAAA"/>',
    '<rect fill="url(http://example.com/x)"/>',
    '<rect style="fill:u\\72l(http://example.com/x)"/>',
    '<rect style="fill:&#117;rl(http://example.com/x)"/>',
    "<style>@import 'http://example.com/x'</style>",
    "<foreignObject><text>x</text></foreignObject>",
    "<!-- x --><rect/>",
    '<text x="1"',
  ])("is refused with %s", (inner) => {
    expect(onlyDraws(svg(inner))).toBe(false);
  });

  it("is refused when it is none", () => {
    expect(onlyDraws("<html></html>")).toBe(false);
  });
});
