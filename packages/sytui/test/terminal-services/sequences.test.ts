import { describe, expect, it } from "vitest";
import {
  encodeNotification,
  encodeOsc52Write,
  SCREEN_DCS_CHUNK_BYTES,
  wrapForMultiplexer,
} from "../../src/terminal-services/sequences.ts";

const text = (bytes: Uint8Array): string => Buffer.from(bytes).toString("utf8");
const fields = { title: "Build", body: "done", urgency: "normal", id: "n1" } as const;

describe("OSC 52 write", () => {
  it("encodes the clipboard and the primary selection byte for byte", () => {
    expect(text(encodeOsc52Write("hi", "clipboard"))).toBe("\x1b]52;c;aGk=\x07");
    expect(text(encodeOsc52Write("hi", "primary"))).toBe("\x1b]52;p;aGk=\x07");
    expect(text(encodeOsc52Write("", "clipboard"))).toBe("\x1b]52;c;\x07");
  });

  it("encodes UTF-8 and keeps controls inside the payload", () => {
    expect(text(encodeOsc52Write("h\u00e9\x1b", "clipboard"))).toBe("\x1b]52;c;aMOpGw==\x07");
  });

  it("refuses oversized and ill-formed text", () => {
    expect(() => encodeOsc52Write("a".repeat(1_048_577), "clipboard")).toThrow(RangeError);
    expect(encodeOsc52Write("a".repeat(1_048_576), "clipboard").length).toBeGreaterThan(1_048_576);
    expect(() => encodeOsc52Write("\ud800", "clipboard")).toThrow(RangeError);
  });
});

describe("notification sequences", () => {
  it("osc99 sends a title chunk then a body chunk with the urgency", () => {
    expect(text(encodeNotification("osc99", fields))).toBe(
      "\x1b]99;i=n1:d=0:u=1:o=unfocused;Build\x1b\\\x1b]99;i=n1:d=1:p=body;done\x1b\\",
    );
    expect(text(encodeNotification("osc99", { ...fields, urgency: "critical" }))).toContain(
      "i=n1:d=0:u=2:o=unfocused;",
    );
    expect(text(encodeNotification("osc99", { ...fields, urgency: "low" }))).toContain(
      "i=n1:d=0:u=0:o=unfocused;",
    );
  });

  it("osc99 sends one chunk without a body", () => {
    expect(text(encodeNotification("osc99", { ...fields, body: "" }))).toBe(
      "\x1b]99;i=n1:u=1:o=unfocused;Build\x1b\\",
    );
  });

  it("osc99 restricts the identifier to the protocol's characters", () => {
    expect(text(encodeNotification("osc99", { ...fields, id: "a b:c;d" }))).toContain("i=a-b-c-d:");
  });

  it("osc9 is one message, the title alone without a body", () => {
    expect(text(encodeNotification("osc9", fields))).toBe("\x1b]9;Build: done\x07");
    expect(text(encodeNotification("osc9", { ...fields, body: "" }))).toBe("\x1b]9;Build\x07");
  });

  it("osc777 separates title and body, so a semicolon in the title becomes a comma", () => {
    expect(text(encodeNotification("osc777", fields))).toBe("\x1b]777;notify;Build;done\x07");
    expect(text(encodeNotification("osc777", { ...fields, title: "a;b" }))).toBe(
      "\x1b]777;notify;a,b;done\x07",
    );
  });

  it.each([
    ["osc99", 4],
    ["osc9", 1],
    ["osc777", 1],
  ] as const)("%s cannot be broken out of by control characters in the text", (route, escapes) => {
    const hostile = { ...fields, title: "a\x1b]0:x\x07b", body: "c\x07\x1b\\d\n" };
    const encoded = text(encodeNotification(route, hostile));
    // Only the sequence's own introducers and string terminators remain.
    expect(encoded.split("\x1b").length - 1).toBe(escapes);
    expect(encoded).toContain("a ]0:x b");
  });
});

describe("multiplexer passthrough", () => {
  const osc = new TextEncoder().encode("\x1b]9;hi\x07");

  it("leaves a sequence alone without a multiplexer", () => {
    expect(wrapForMultiplexer(osc, null)).toBe(osc);
  });

  it("wraps for tmux with every escape doubled", () => {
    expect(text(wrapForMultiplexer(osc, "tmux"))).toBe("\x1bPtmux;\x1b\x1b]9;hi\x07\x1b\\");
  });

  it("doubles every escape of a two-chunk Kitty notification for tmux", () => {
    const wrapped = text(wrapForMultiplexer(encodeNotification("osc99", fields), "tmux"));
    expect(wrapped).toBe(
      "\x1bPtmux;\x1b\x1b]99;i=n1:d=0:u=1:o=unfocused;Build\x1b\x1b\\\x1b\x1b]99;i=n1:d=1:p=body;done\x1b\x1b\\\x1b\\",
    );
  });

  it("wraps for screen in one plain DCS when the sequence is short", () => {
    expect(text(wrapForMultiplexer(osc, "screen"))).toBe("\x1bP\x1b]9;hi\x07\x1b\\");
  });

  it("splits a long sequence for screen into one envelope per chunk and loses no byte", () => {
    const long = new TextEncoder().encode(`\x1b]9;${"x".repeat(SCREEN_DCS_CHUNK_BYTES * 2)}\x07`);
    const wrapped = text(wrapForMultiplexer(long, "screen"));
    const chunks = wrapped.split("\x1b\\").slice(0, -1);
    expect(chunks.length).toBe(3);
    expect(chunks.every((chunk) => chunk.startsWith("\x1bP"))).toBe(true);
    expect(chunks.map((chunk) => chunk.slice(2)).join("")).toBe(text(long));
  });
});
