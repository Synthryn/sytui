import { afterEach, describe, expect, it, vi } from "vitest";

import {
  holdsInterrupt,
  keepForNextApp,
  takeKeptInput,
  typedInput,
} from "../../src/host/typeahead.ts";

const bytes = (text: string): Uint8Array => Buffer.from(text);
const typed = (text: string): string => Buffer.from(typedInput(bytes(text))).toString();

describe("typed input", () => {
  it.each([
    ["mouse reports", "a\u001b[<35;44;26Mb\u001b[<0;1;1mc", "abc"],
    ["mouse reports of old terminals", "a\u001b[M #!b", "ab"],
    [
      "status, attribute, mode and size answers",
      "\u001b[0na\u001b[?62;22c\u001b[?2026;2$yb\u001b[6;20;10t",
      "ab",
    ],
    [
      "colour, version and picture answers",
      "\u001b]11;rgb:10/20/30\u001b\\a\u001bP>|kitty\u001b\\\u001b_Gi=1;OK\u001b\\b",
      "ab",
    ],
    ["focus reports", "\u001b[Oa\u001b[I", "a"],
  ])("leaves %s out", (_, input, expected) => {
    expect(typed(input)).toBe(expected);
  });

  it.each([
    ["text in other scripts", "\u00e4\u6f22\ud83d\ude42"],
    ["keys", "\r\t\u007f\u001b\u001b[A\u001bOP\u001b[3~\u001b[1;5C"],
    ["keys of the Kitty protocol", "\u001b[97;5u\u001b[97;1:3u"],
    ["a paste, whatever it holds", "\u001b[200~x\u001b[<35;4;4M\u001b[0n\u001b[201~"],
  ])("leaves %s as they came", (_, input) => {
    expect(typed(input)).toBe(input);
  });

  it("finds a pressed Ctrl+C, and none that is released or pasted", () => {
    expect(holdsInterrupt(bytes("a\u0003"))).toBe(true);
    expect(holdsInterrupt(bytes("\u001b[99;5u"))).toBe(true);
    expect(holdsInterrupt(bytes("\u001b[99;5:3u"))).toBe(false);
    expect(holdsInterrupt(bytes("\u001b[200~\u0003\u001b[201~"))).toBe(false);
  });
});

describe("input kept for the next app", () => {
  afterEach(() => void vi.useRealTimers());

  it("is handed out once, without reports", () => {
    keepForNextApp(bytes("a\u001b[<35;4;4Mb"));
    expect(takeKeptInput()).toEqual(Buffer.from("ab"));
    expect(takeKeptInput()).toBeNull();
  });

  it("is dropped when the next app starts much later", () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    keepForNextApp(bytes("a"));
    vi.advanceTimersByTime(1_001);
    expect(takeKeptInput()).toBeNull();
  });

  it("replaces what nobody took", () => {
    keepForNextApp(bytes("old"));
    keepForNextApp(bytes("\u001b[0n"));
    expect(takeKeptInput()).toBeNull();
  });
});
