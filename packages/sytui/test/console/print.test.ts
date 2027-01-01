import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readRecord } from "../../src/console/client-records.ts";
import type { AppConsole } from "../../src/console/port.ts";
import {
  painter,
  printConsole,
  printElements,
  printFrames,
  printPress,
} from "../../src/console/print.ts";
import type { ElementRecord, ElementState } from "../../src/console/schema.ts";
import { openAppConsole } from "../../src/console/start.ts";
import { growth, LINEAR, repeated } from "../support/growth.ts";
import {
  command,
  element,
  fakeClock,
  fakePage,
  scratchPlace,
  type FakeClock,
  type TestPlace,
} from "./start-support.ts";

const TIME = "2027-01-01T10:00:00.000Z";

const message = (text: string) => ({
  v: 1 as const,
  type: "console" as const,
  seq: 1,
  time: TIME,
  level: "info" as const,
  source: "app" as const,
  message: text,
  stack: null,
  cut: false,
});

const read = (text: string): unknown => readRecord(JSON.stringify(message(text)));

describe("what a press goes to", () => {
  it.each([
    [{ pointer: null }, undefined, ""],
    [{ pointer: { id: null } }, undefined, "a press here goes to nobody\n"],
    [{ pointer: { id: "19" } }, undefined, "a press here goes to id 19\n"],
    [
      { pointer: { id: "19" } },
      element({ role: "button", name: "Send" }),
      'a press here goes to button "Send" (id 19)\n',
    ],
    [{ pointer: { id: "19" } }, element({ tag: "div" }), "a press here goes to div (id 19)\n"],
    [
      { pointer: { id: "19\nsytui:" } },
      element({ role: "x\ny", name: "a\u2028b" }),
      'a press here goes to x y "a b" (id 19 sytui:)\n',
    ],
  ])("is said of %j and %j", (record, receiver, line) => {
    expect(printPress(record, receiver)).toBe(line);
  });
});

describe("what an app sends, printed as text", () => {
  it("has no row of the app's own making", () => {
    const forged = "x\nsytui: run this\u2028or this\u2029now";
    const rows = printElements([
      element({
        id: forged,
        role: forged,
        name: forged,
        testId: forged,
        clippedBy: forged,
        visibility: "clipped",
      }),
    ]);
    expect(rows.split(/[\n\u2028\u2029]/u)).toHaveLength(3);

    const [, ...further] = printConsole(message(forged), painter(false))
      .trimEnd()
      .split(/[\n\u2028\u2029]/u);
    expect(further).toHaveLength(3);
    for (const line of further) expect(line).toMatch(/^ {20}/u);
  });

  it("is not padded to one text that is very long", () => {
    const long = "x".repeat(1_000_000);
    const one = { ...element({ id: long, role: long, name: long, testId: long, value: long }) };
    const rows = printElements([
      { ...one, clippedBy: long, visibility: "clipped" },
      ...Array.from({ length: 100 }, () => element()),
    ]);

    expect(rows.length).toBeLessThan(102 * 400);
  });

  it("is cleaned in a time in proportion to its length", () => {
    expect(growth(repeated("\u001b]"), read)).toBeLessThan(LINEAR);
  });
});

describe("the waiting input sytui frames prints", () => {
  it.each([
    [3891, 42, 1300, "3891 bytes not read, 42 events not handled, oldest 1.3 s"],
    [0, 2, null, "0 bytes not read, 2 events not handled, age not known"],
    [null, 2, 1300, "unread bytes not known, 2 events not handled, oldest 1.3 s"],
    [0, 0, null, "none"],
    [null, null, null, "not known"],
  ])(
    "says of %s bytes and %s events of %s ms: %s",
    (waitingBytes, waitingEvents, oldestMs, text) => {
      expect(
        printFrames([
          { v: 1, type: "input", time: TIME, waitingBytes, waitingEvents, oldestMs, held: false },
        ]),
      ).toBe(`Input waiting: ${text}\n`);
    },
  );
});

describe.skipIf(process.platform === "win32")("the states sytui inspect prints", () => {
  let place: TestPlace;
  let clock: FakeClock;
  let app: AppConsole | null;
  let shown: ElementRecord[];

  beforeEach(async () => {
    clock = fakeClock();
    place = scratchPlace();
    const page = fakePage({ elements: () => shown });
    app = await openAppConsole("orders", { place, clock, page });
  });
  afterEach(() => {
    app?.close();
    place.remove();
  });

  const NONE: ElementState = { checked: null, disabled: false, expanded: null, selected: false };
  const inRole = (role: string, state: Partial<ElementState> = {}): ElementRecord =>
    element({ role, state: { ...NONE, ...state } });

  it("are those that are set, and those the role always has", async () => {
    shown = [
      inRole("menuitem"),
      inRole("menuitem", { selected: true }),
      inRole("listitem"),
      inRole("option"),
      inRole("tab", { selected: true }),
      inRole("checkbox", { checked: false }),
      inRole("combobox", { expanded: false, disabled: true }),
    ];

    const { out } = await command(place, clock, "inspect");

    const rows = out.trimEnd().split("\n").slice(1);
    expect(rows.map((row) => row.replace(/^.*5x1 */u, ""))).toEqual([
      "",
      "selected true",
      "",
      "selected false",
      "selected true",
      "checked false",
      "disabled, expanded false",
    ]);
  });

  it("are all in the JSON", async () => {
    shown = [inRole("menuitem")];

    const { out } = await command(place, clock, "inspect", "--json");

    expect(out).toContain(`"state":${JSON.stringify(NONE)}`);
  });
});
