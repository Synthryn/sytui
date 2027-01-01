import { afterEach, describe, expect, it } from "vitest";
import { ALL, closeAll, setup } from "./log-support.ts";

const ESC = "\u001b";

const BEGIN = "-----BEGIN PRIVATE KEY-----";
const END = "-----END PRIVATE KEY-----";

describe("a secret", () => {
  afterEach(closeAll);

  const PASSWORD = "hunter\\2'x";

  it("of a masked field is taken out wherever it is printed", () => {
    const { target, stdout, capture, records } = setup(() => [PASSWORD]);

    target.log(`login with ${PASSWORD} now`);
    target.log(JSON.stringify({ value: PASSWORD }));
    target.log(`{ value: 'hunter\\\\2\\'x' }`);
    stdout(`raw hunter`);
    stdout(`\\2'x\n`);
    capture.logged("warn", "sytui.test", { text: PASSWORD });
    const named = { [PASSWORD]: () => target.log("in the stack") };
    named[PASSWORD]?.();
    target.error(`hun${ESC}[31mter\\2'x`);

    const all = JSON.stringify(records());
    expect(records()).toHaveLength(7);
    expect(all).not.toMatch(/hunter/u);
    expect(all).toContain("login with <redacted> now");
  });

  it("is taken out when a handler prints it before the field shows it", () => {
    let shown: string[] = [];
    const { target, log, messages } = setup(() => shown);
    for (const typed of ["h", "hu", "hun", "hunt", "hunte", "hunXte"]) {
      target.log("typed", typed);
      shown = [typed];
      log.committed();
    }

    expect(messages()).toEqual(Array.from({ length: 6 }, () => "typed <redacted>"));
  });

  it("is taken out of a line that ends after its field was cleared", () => {
    let shown = ["swordfish"];
    const { stdout, capture, log, messages } = setup(() => shown);
    const frame = (values: string[]): void => {
      shown = values;
      capture.committed();
      log.committed();
    };

    stdout("asking swordfish ");
    frame([]);
    stdout("again\n");
    stdout("before its field: marlin");
    frame(["marlin"]);
    frame(["sturgeon"]);
    stdout(`\nstur${ESC}[1mgeon`);
    frame(["mackerel"]);
    stdout(`\n${"x".repeat(10_300)} mackerel`);
    stdout("mackerel");
    frame([]);
    stdout(" and more\nplain\n");

    const [again, before, split, long, plain] = messages();
    expect([again, before]).toEqual(["asking <redacted> again", "before its field: <redacted>"]);
    expect([split, plain]).toEqual(["<redacted>", "plain"]);
    expect(long).toMatch(/^x+$/u);
  });

  it("is taken out after its field is gone, and until the next frame", () => {
    let shown = ["swordfish"];
    const { target, log, messages } = setup(() => shown);

    log.committed();
    shown = [];
    target.log("refused swordfish");
    log.committed();
    target.log("a swordfish is a fish");

    expect(messages()).toEqual(["refused <redacted>", "a swordfish is a fish"]);
  });

  it("is held for one frame after it changed, and not after the end", () => {
    let shown = ["swordfish"];
    const { log } = setup(() => shown);
    const held: unknown[] = [];
    for (const next of [["marlin"], ["sturgeon"], []]) {
      log.committed();
      shown = next;
      held.push(log.masked());
    }
    expect(held).toEqual([["swordfish", "marlin"], ["marlin", "sturgeon"], ["sturgeon"]]);

    log.close();

    expect(log.masked()).toEqual([]);
  });

  it("is taken out when only its first half is looked at", () => {
    const { target, messages } = setup(() => ["swordfish"]);

    // Control codes count for what is looked at, and not for what is kept.
    target.log(`${`${ESC}[31m`.repeat(1500)}${"x ".repeat(1368)}swordfish`);

    expect(messages()[0]).toMatch(/^x x /u);
    expect(messages()[0]).not.toContain("s");
  });

  it("is not read by anybody before the frame that follows", () => {
    const { target, clock, log } = setup();
    let ready = false;
    target.log("just now");
    log.whenReadable(() => {
      ready = true;
    });

    clock.pass(50);
    expect([log.read(ALL), ready]).toEqual([[], false]);
    clock.pass(50);
    expect([log.read(ALL).length, ready]).toEqual([1, true]);
  });

  it("of fewer than four letters goes only as a whole word", () => {
    const { target, messages } = setup(() => ["an"]);

    target.log("banana and pin=an, done");

    expect(messages()).toEqual(["banana and <redacted> done"]);
  });

  it("of a known kind is taken out before the text is shortened", () => {
    const { target, stdout, messages } = setup(() => ["swordfish"]);
    const long = "x ".repeat(4090);

    target.log(`${long}npm_abcdefgh123456`);
    target.log(`${"x ".repeat(5115)}swordfish`);
    stdout(`${BEGIN}\nMIIabc\n${END}\nafter\n`);

    const [token, masked, ...lines] = messages();
    expect(token).toBe("<redacted>");
    expect(masked).not.toMatch(/swor/u);
    expect(lines).toEqual(["<redacted>", "<redacted>", "<redacted>", "after"]);
  });
});

describe("a private key written line by line", () => {
  afterEach(closeAll);

  it("without an end hides the longest key there is, and not what follows for ever", () => {
    const { stdout, messages } = setup();

    stdout(`${BEGIN}\n`);
    for (let line = 0; line < 300; line += 1) stdout(`line ${line}\n`);

    const lines = messages().slice(1);
    expect(new Set(lines.slice(0, 195))).toEqual(new Set(["<redacted>"]));
    expect(lines.slice(210)).toEqual(Array.from({ length: 90 }, (_, at) => `line ${at + 210}`));
  });

  it("ends and begins at a mark far along a line, also one written in two halves", () => {
    const { stdout, messages } = setup();
    const long = "x ".repeat(20_000);

    stdout(`${BEGIN}\nMIIa\n${long}${END.slice(0, 9)}`);
    stdout(`${END.slice(9)}\nafter\n`);
    stdout(`${long}${BEGIN}\nMIIb\n${END}\nlast\n`);

    const [begin, first, end, after, , second, last, rest] = messages();
    expect([begin, first, end]).toEqual(["<redacted>", "<redacted>", "<redacted>"]);
    expect([after, second, last, rest]).toEqual(["after", "<redacted>", "<redacted>", "last"]);
  });

  it("counts by its last mark", () => {
    const { stdout, messages } = setup();

    stdout(`${END}${BEGIN}\nMIIa\n${END}\n`);
    stdout(`${BEGIN}\nMIIb\n${END}\n${"more\n".repeat(2001)}`);

    expect(messages()).not.toContain("MIIa");
    expect(messages().at(-1)).toBe("more");
  });
});
