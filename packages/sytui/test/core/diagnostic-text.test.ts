import { describe, expect, it } from "vitest";
import {
  replaceTerminalControls,
  sanitizeSytuiReceiptText,
} from "../../src/core/diagnostic-text.ts";
import { growth, LINEAR, repeated } from "../support/growth.ts";

const ESC = "\u001b";
const LONG = "x".repeat(20_000);

const clean = (text: string): string => sanitizeSytuiReceiptText(text, Number.POSITIVE_INFINITY);
const tags = (text: string): string =>
  Array.from(text, (letter) => String.fromCodePoint(0xe0000 + letter.charCodeAt(0))).join("");
const flag = (region: string): string => `\u{1f3f4}${tags(region)}\u{e007f}`;

describe("a text with a secret", () => {
  it.each([
    ["a user and password in a URL", "see https://me:pw@host/x"],
    ["a URL of a long scheme", `${LONG}://me:pw@host`],
    ["a long user name and password in a URL", `https://${LONG}:${LONG}@host`],
    ["a signature in a URL", "https://host/a?b=1&X-Amz-Signature=abc"],
    ["a signature after a long path", `https://host/${LONG}?sig = ${LONG}`],
    ["a signature in a URL of a long scheme", `a.${LONG}://host?sig=1`],
    ["a signature after several URLs in one word", "1://a,x://b,https://c?sig=1"],
    ["a JWT", "got eyJhbGci.eyJzdWIi.c2ln now"],
    ["a JWT with long parts", `eyJ${LONG}.${LONG}.${LONG}`],
    ["a JWT behind another start of one", "eyJ-eyJa.b.c"],
    ["a JWT with five parts", "eyJa.b.c.d.e"],
    ["a password split by an escape sequence", `pass${ESC}[31mword=x`],
    ["a password in full-width letters", "ｐａｓｓｗｏｒｄ=x"],
    ["a password split by invisible tags", `pass${tags("a")}word=x`],
    ["a password after many marks", `a${"\u0316\u0301".repeat(100)} password=x`],
    ["a token after many blanks", `Bearer${" ".repeat(20_000)}abc`],
    ["a private key", "-----BEGIN RSA PRIVATE KEY-----"],
  ])("is replaced as a whole: %s", (_what, text) => {
    expect(clean(text)).toBe("<redacted>");
  });

  it.each([
    "https://host:8080/a?page=2",
    "1://host?sig=1",
    "_a://host?sig=1",
    "https://host/a b?sig=1",
    "https://host?sig=&b",
    "https://host/me:pw@b",
    "eyJa.b",
    "eyJa..b",
    "_eyJa.b.c",
    "the token was refused",
    "a\tb\r\nc é 漢 👩‍💻",
  ])("is not seen in %j", (text) => {
    expect(clean(text)).toBe(text);
  });
});

describe("text that can hide something", () => {
  it("shows a mark for each control, direction and tag character", () => {
    expect(replaceTerminalControls(`a\u0000b\u009bc\u202ed${tags("no")}e`)).toBe(
      "a\ufffdb\ufffdc\ufffdd\ufffd\ufffde",
    );
  });

  it("loses whole sequences, and keeps the text of one without an end", () => {
    expect(replaceTerminalControls(`a${ESC}[1mb${ESC}]0;t${ESC}]\u0007c${ESC}Pd${ESC}\\e`)).toBe(
      "abce",
    );
    expect(replaceTerminalControls(`${ESC}]a${ESC}]b${ESC}[1;`)).toBe("\ufffd]a\ufffd]b\ufffd[1;");
  });

  it("keeps the flags that are made of tags, and no other words behind a flag", () => {
    const flags = `${flag("gbeng")} ${flag("gbsct")} ${flag("gbwls")}`;

    expect(replaceTerminalControls(flags)).toBe(flags);
    expect(replaceTerminalControls(flag("run"))).toBe("\u{1f3f4}\ufffd\ufffd\ufffd\ufffd");
    expect(replaceTerminalControls(`${flag("gbeng")}${tags("no")}`)).toBe(
      `${flag("gbeng")}\ufffd\ufffd`,
    );
    expect(replaceTerminalControls(tags("gbeng"))).toBe("\ufffd".repeat(5));
  });
});

describe("the time a text takes", () => {
  it.each([
    ["titles without an end", `${ESC}]`],
    ["device strings without an end", `${ESC}P`],
    ["control sequences without an end", `${ESC}[`],
    ["starts of a URL scheme", "a."],
    ["URLs in one word", "a://"],
    ["URLs with a colon", "a://b:"],
    ["starts of a JWT", "eyJ-"],
    ["characters that become longer", "㏂"],
    ["marks on one letter", "\u0316\u0301"],
    ["voice signs between marks", "\uff9e\u0301"],
    ["words before a secret", "token "],
    ["blanks", " "],
  ])("is in proportion to its length: %s", (_what, part) => {
    expect(growth(repeated(part), clean)).toBeLessThan(LINEAR);
  });
});
