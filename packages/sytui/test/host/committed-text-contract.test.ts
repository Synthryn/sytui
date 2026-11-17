import { describe, expect, it } from "vitest";

import {
  TerminalInputDecoder,
  type InputParserEvent,
  type InputTextEvent,
} from "../../src/host/index.ts";

const ESC = String.fromCharCode(0x1b);
const encoder = new TextEncoder();

function textEvents(events: readonly InputParserEvent[]): readonly InputTextEvent[] {
  return events.filter((event): event is InputTextEvent => event.type === "text");
}

function feedOneByteAtATime(input: Uint8Array): readonly InputParserEvent[] {
  const parser = new TerminalInputDecoder();
  const events: InputParserEvent[] = [];
  for (let index = 0; index < input.byteLength; index += 1) {
    events.push(...parser.feed(input.slice(index, index + 1), { atMs: index + 1 }));
  }
  return events;
}

describe("committed text and native IME input", () => {
  it("keeps legacy UTF-8 commits intact for dead keys, combining marks, and full-width CJK", () => {
    for (const text of ["é", "e\u0301", "界Ａ"]) {
      const events = new TerminalInputDecoder().feed(encoder.encode(text), { atMs: 1 });
      expect(events).toEqual([{ type: "text", text, routeGeneration: "0" }]);
    }

    const expected = "e\u0301界Ａ";
    const split = feedOneByteAtATime(encoder.encode(expected));
    expect(split.every((event) => event.type === "text")).toBe(true);
    expect(
      textEvents(split)
        .map((event) => event.text)
        .join(""),
    ).toBe(expected);
  });

  it("retains Kitty physical keys beside one associated committed grapheme", () => {
    const corpus = [
      ["101;1;233u", "e", "é"],
      ["101;1;101:769u", "e", "e\u0301"],
      ["30028;1;30028u", "界", "界"],
      ["65313;1;65313u", "Ａ", "Ａ"],
    ] as const;

    for (const [sequence, key, text] of corpus) {
      const input = encoder.encode(`${ESC}[${sequence}`);
      const expected = {
        type: "key" as const,
        key,
        modifiers: [],
        eventType: "press" as const,
        text,
        routeGeneration: "0",
      };

      expect(new TerminalInputDecoder().feed(input, { atMs: 1 })).toEqual([expected]);
      expect(feedOneByteAtATime(input)).toEqual([expected]);
    }
  });

  it("enforces terminal-owned preedit byte limits without poisoning the next phase", () => {
    const parser = new TerminalInputDecoder({ limits: { maxTextBytes: 4 } });

    expect(parser.compositionStart("界界", 2, 1)).toMatchObject([
      { type: "error", code: "SYTUI_INPUT_LIMIT_EXCEEDED" },
    ]);
    expect(parser.compositionStart("é", 1, 2)).toMatchObject([
      {
        type: "text",
        text: "é",
        preedit: "é",
        composition: "start",
        compositionCursor: 1,
      },
    ]);
    expect(parser.compositionUpdate("界界", 2, 3)).toMatchObject([
      { type: "error", code: "SYTUI_INPUT_LIMIT_EXCEEDED" },
    ]);
    expect(parser.compositionEnd("é", 1, 4)).toMatchObject([
      { type: "text", text: "é", composition: "end", compositionCursor: 1 },
    ]);
  });
});
