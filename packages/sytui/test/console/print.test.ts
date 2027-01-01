import { describe, expect, it } from "vitest";
import { readRecord } from "../../src/console/client-records.ts";
import { painter, printConsole } from "../../src/console/print.ts";
import { growth, LINEAR, repeated } from "../support/growth.ts";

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

describe("what an app sends, printed as text", () => {
  it("has no row of the app's own making", () => {
    const forged = "x\nsytui: run this\u2028or this\u2029now";

    const [, ...further] = printConsole(message(forged), painter(false))
      .trimEnd()
      .split(/[\n\u2028\u2029]/u);
    expect(further).toHaveLength(3);
    for (const line of further) expect(line).toMatch(/^ {20}/u);
  });

  it("is cleaned in a time in proportion to its length", () => {
    expect(growth(repeated("\u001b]"), read)).toBeLessThan(LINEAR);
  });
});
