import { describe, expect, it } from "vitest";
import {
  encodeChildKey,
  encodeChildPaste,
  encodeChildPointer,
  matchesChord,
  parseChord,
  type ChildInputModes,
  type ChildKey,
} from "../../src/components/terminal-surface/terminal-surface-keys.ts";

const PLAIN: ChildInputModes = {
  applicationCursor: false,
  bracketedPaste: false,
  mouse: 0,
  mouseSgr: false,
};
const text = (bytes: Uint8Array | null): string | null =>
  bytes === null ? null : new TextDecoder().decode(bytes);
const codes = (bytes: Uint8Array | null): readonly number[] | null =>
  bytes === null ? null : [...bytes];
const key = (name: string, ...modifiers: string[]): ChildKey => ({
  key: name,
  text: null,
  modifiers,
});

describe("encodeChildKey", () => {
  it("sends printable text, control bytes and alt as an escape prefix", () => {
    expect(text(encodeChildKey({ key: "é", text: "é", modifiers: [] }, PLAIN))).toBe("é");
    expect(text(encodeChildKey(key("c", "ctrl"), PLAIN))).toBe("\u0003");
    expect(text(encodeChildKey(key("\\", "ctrl"), PLAIN))).toBe("\u001c");
    expect(text(encodeChildKey(key("x", "alt"), PLAIN))).toBe("\u001bx");
    expect(text(encodeChildKey(key("Enter"), PLAIN))).toBe("\r");
    expect(text(encodeChildKey(key("Tab", "shift"), PLAIN))).toBe("\u001b[Z");
    expect(text(encodeChildKey(key("Backspace"), PLAIN))).toBe("\u007f");
  });

  it("follows the child's application cursor mode and encodes modifiers", () => {
    expect(text(encodeChildKey(key("ArrowUp"), PLAIN))).toBe("\u001b[A");
    expect(text(encodeChildKey(key("ArrowUp"), { ...PLAIN, applicationCursor: true }))).toBe(
      "\u001bOA",
    );
    expect(
      text(encodeChildKey(key("ArrowLeft", "ctrl"), { ...PLAIN, applicationCursor: true })),
    ).toBe("\u001b[1;5D");
    expect(text(encodeChildKey(key("PageDown"), PLAIN))).toBe("\u001b[6~");
    expect(text(encodeChildKey(key("Delete", "shift"), PLAIN))).toBe("\u001b[3;2~");
    expect(text(encodeChildKey(key("F1"), PLAIN))).toBe("\u001bOP");
    expect(text(encodeChildKey(key("F5"), PLAIN))).toBe("\u001b[15~");
  });

  it("refuses a key with no terminal encoding", () => {
    expect(encodeChildKey(key("CapsLock"), PLAIN)).toBeNull();
    expect(encodeChildKey(key("7", "ctrl"), PLAIN)).toBeNull();
  });
});

describe("encodeChildPaste", () => {
  it("brackets a paste only when the child asked for it", () => {
    expect(text(encodeChildPaste("a\nb", PLAIN))).toBe("a\nb");
    expect(text(encodeChildPaste("a\nb", { ...PLAIN, bracketedPaste: true }))).toBe(
      "\u001b[200~a\nb\u001b[201~",
    );
  });
});

describe("encodeChildPointer", () => {
  const press = {
    phase: "down",
    column: 4,
    row: 2,
    button: "primary",
    pressed: true,
    modifiers: [],
  } as const;

  it("reports nothing until the child turns mouse reporting on", () => {
    expect(encodeChildPointer(press, PLAIN)).toBeNull();
  });

  it("encodes SGR presses, releases, drags and wheel notches", () => {
    const sgr: ChildInputModes = { ...PLAIN, mouse: 1002, mouseSgr: true };
    expect(text(encodeChildPointer(press, sgr))).toBe("\u001b[<0;5;3M");
    expect(text(encodeChildPointer({ ...press, phase: "up" }, sgr))).toBe("\u001b[<0;5;3m");
    expect(text(encodeChildPointer({ ...press, phase: "move" }, sgr))).toBe("\u001b[<32;5;3M");
    expect(text(encodeChildPointer({ ...press, phase: "move", pressed: false }, sgr))).toBeNull();
    const wheel = { ...press, phase: "wheel", wheelRows: -1, pressed: false } as const;
    expect(text(encodeChildPointer(wheel, sgr))).toBe("\u001b[<64;5;3M");
    expect(text(encodeChildPointer({ ...wheel, wheelRows: 2 }, sgr))).toBe("\u001b[<65;5;3M");
    expect(text(encodeChildPointer({ ...press, modifiers: ["ctrl"] }, sgr))).toBe(
      "\u001b[<16;5;3M",
    );
  });

  it("falls back to the X10 report and drops coordinates it cannot carry", () => {
    const x10: ChildInputModes = { ...PLAIN, mouse: 1000 };
    expect(codes(encodeChildPointer(press, x10))).toEqual([27, 91, 77, 32, 37, 35]);
    expect(encodeChildPointer({ ...press, column: 300 }, x10)).toBeNull();
    expect(encodeChildPointer({ ...press, phase: "move" }, x10)).toBeNull();
  });
});

describe("escape chord", () => {
  it("parses modifiers and a punctuation key, including the plus sign", () => {
    expect(parseChord("ctrl+\\")).toEqual({ key: "\\", modifiers: ["ctrl"] });
    expect(parseChord("Shift+Alt+x")).toEqual({ key: "x", modifiers: ["alt", "shift"] });
    expect(parseChord("ctrl++")).toEqual({ key: "+", modifiers: ["ctrl"] });
    expect(() => parseChord("hyper2+x")).toThrow("escapeChord");
  });

  it("matches only the exact modifiers and key", () => {
    const chord = parseChord("ctrl+\\");
    expect(matchesChord(key("\\", "ctrl"), chord)).toBe(true);
    expect(matchesChord(key("\\", "ctrl", "shift"), chord)).toBe(false);
    expect(matchesChord(key("\\"), chord)).toBe(false);
    expect(matchesChord(key("G", "ctrl"), parseChord("ctrl+g"))).toBe(true);
  });
});
