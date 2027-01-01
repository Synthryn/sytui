import { format, inspect } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { ConsoleCapture } from "../../src/console/capture.ts";
import { ConsoleLog } from "../../src/console/log.ts";
import { growth, LINEAR } from "../support/growth.ts";
import { ALL, closeAll, closers, setup } from "./log-support.ts";
import { fakeClock } from "./start-support.ts";

const ESC = "\u001b";

describe("what an app prints", () => {
  afterEach(closeAll);

  it("is one record for a console call that also reaches stdout", () => {
    const { target, records, printed } = setup();

    target.log("orders", 3);

    const [record, ...more] = records();
    expect(more).toEqual([]);
    expect(record).toMatchObject({
      seq: 1,
      time: "2027-01-01T10:00:00.000Z",
      level: "info",
      source: "app",
      message: "orders 3",
      cut: false,
    });
    expect(record?.stack?.split("\n")[0]).toContain("log.test.ts");
    expect(printed).toEqual(["orders 3\n"]);
  });

  it("is one record for methods that print through another one", () => {
    const { target, records } = setup();

    target.trace("here");
    target.table("a");
    target.warn("low");

    expect(records().map(({ level, message }) => [level, message])).toEqual([
      ["trace", "here"],
      ["info", "| a |"],
      ["warn", "low"],
    ]);
  });

  it("is found before the stack of a trace, however many empty lines it has", () => {
    const { target, messages } = setup();
    target.trace("here \n\n there\n\n");

    expect(messages()).toEqual(["here \n\n there"]);
    const trace = (text: string): void => target.trace(text);
    expect(growth((length) => `${"\n".repeat(length)}there`, trace)).toBeLessThan(LINEAR);
  });

  it("has at most 20 lines of stack", () => {
    const { target, records } = setup();

    callFrom(40, () => target.error("deep"));

    expect(records()[0]?.stack?.split("\n")).toHaveLength(20);
  });

  it("leaves the app's own stack limit as it was", () => {
    const { target } = setup();
    const before = Error.stackTraceLimit;

    target.log("x");

    expect(Error.stackTraceLimit).toBe(before);
  });

  it("is read from the values before a stream is captured", () => {
    const { target, untouched, records } = setup();
    untouched.log("not captured by this");
    const silent = setupSilent();

    silent.target.log("%s is %d", "a", 1, { b: 2 });
    target.log("other");

    expect(silent.messages()).toEqual(["a is 1 { b: 2 }"]);
    expect(records().at(-1)?.message).toBe("other");
  });

  it("becomes one record for each line written past the console", () => {
    const { stdout, capture, records } = setup();
    const bytes = Buffer.from("né\nlast");

    stdout("first\nsec");
    stdout("ond\r\n10%\r20%\n");
    stdout(bytes.subarray(0, 2));
    stdout(bytes.subarray(2));
    capture.written("stderr", ["616263", "hex"]);
    capture.written("stderr", ["\n"]);
    capture.close();

    expect(
      records().map(({ level, source, message, stack }) => [source, level, message, stack]),
    ).toEqual([
      ["stdout", "info", "first", null],
      ["stdout", "info", "second", null],
      ["stdout", "info", "20%", null],
      ["stdout", "info", "né", null],
      ["stderr", "warn", "abc", null],
      ["stdout", "info", "last", null],
    ]);
  });

  it("keeps half a character apart from text that follows", () => {
    const { stdout, messages } = setup();

    stdout(Buffer.from("aé").subarray(0, 2));
    stdout("b\n");

    expect(messages()).toEqual(["a\ufffdb"]);
  });

  it("includes SyTUI's own events with their fields", () => {
    const { capture, records } = setup();

    capture.logged("warn", "sytui.test", {
      columns: 80,
      text: `a${ESC}[31mb`,
      deep: { on: [true] },
    });

    expect(records()[0]).toMatchObject({
      level: "warn",
      source: "sytui",
      message: 'sytui.test columns=80 text="ab" deep={"on":[true]}',
      stack: null,
    });
  });
});

/** Counts bytes as the limits do; a missing text has none. */
function sizeOf(text: string | null | undefined): number {
  return Buffer.byteLength(text ?? "");
}

/** Calls `work` from `depth` functions further down. */
function callFrom(depth: number, work: () => void): void {
  if (depth > 0) callFrom(depth - 1, work);
  else work();
}

/** A console whose methods reach no stream. */
function setupSilent() {
  const clock = fakeClock();
  const log = new ConsoleLog(clock, () => []);
  const printed: string[] = [];
  const target = { log: (...values: unknown[]): void => void printed.push(format(...values)) };
  const capture = new ConsoleCapture(log, target);
  closers.push(() => capture.close());
  return {
    target,
    printed,
    messages: (): string[] => {
      clock.pass(1000);
      return log.read(ALL).map((record) => record.message);
    },
  };
}

describe("the app's console", () => {
  it("is as before once the console closed", () => {
    const { capture, target, untouched } = setup();
    expect(target.log).not.toBe(untouched.log);

    capture.close();

    expect({ ...target }).toEqual(untouched);
  });

  it("keeps a wrapper the app put on later, and prints through it", () => {
    const { capture, target, printed, messages } = setup();
    const ours = target.log;
    const wrapper = (...values: unknown[]): void => ours("[app]", ...values);
    target.log = wrapper;

    capture.close();
    target.log("after");

    expect(target.log).toBe(wrapper);
    expect(printed).toEqual(["[app] after\n"]);
    expect(messages()).toEqual([]);
  });

  it("prints once what an inspector of the app prints", () => {
    const silent = setupSilent();
    const noisy = {
      [inspect.custom]: () => {
        silent.target.log("from the inspector");
        return "noisy";
      },
    };

    silent.target.log(noisy);

    expect(silent.printed).toEqual(["from the inspector", "noisy"]);
    expect(silent.messages()).toEqual(["from the inspector", "noisy"]);
  });
});

describe("text with control codes", () => {
  it("is stored without them", () => {
    const { target, stdout, records } = setup();

    target.log(`a${ESC}[2Jb${ESC}]0;title\u0007c\u0000\u009b\u202e\r\nd\re`);
    stdout(`${ESC}[31mred${ESC}[0m\n`);

    expect(records().map(({ message }) => message)).toEqual(["abc\ufffd\ufffd\ufffd\nd\ne", "red"]);
  });
});

describe("limits", () => {
  it("shorten a long message and say so", () => {
    const { target, stdout, records } = setup();

    target.log("é".repeat(5000));
    stdout(`${"ab ".repeat(100_000)}\nnext\n`);

    const [message, line, next] = records();
    expect(message?.cut).toBe(true);
    expect(sizeOf(message?.message)).toBe(8192);
    expect(line?.cut).toBe(true);
    expect(sizeOf(line?.message)).toBeLessThanOrEqual(8192);
    expect(next).toMatchObject({ message: "next", cut: false });
  });

  it("drop the oldest records, which shows as a gap", () => {
    const { stdout, records } = setup();

    for (let index = 0; index < 2100; index += 1) stdout(`${index}\n`);
    expect(records()).toHaveLength(2000);
    expect(records()[0]).toMatchObject({ seq: 101, message: "100" });

    stdout(Array.from({ length: 5000 }, (_, index) => `line ${index}\n`).join(""));
    expect(records()[0]?.message).toBe("line 3000");
    expect(records()[0]?.seq).toBeGreaterThan(2101);
  });

  it("keep at most a mebibyte of text", () => {
    const { target, records } = setup();

    for (let index = 0; index < 300; index += 1) target.log("y ".repeat(4000));

    const bytes = records().reduce(
      (sum, { message, stack }) => sum + sizeOf(message) + sizeOf(stack),
      0,
    );
    expect(bytes).toBeGreaterThan(900_000);
    expect(bytes).toBeLessThanOrEqual(1_048_576);
  });
});

describe("a failure in the console", () => {
  it("keeps nothing of a text while masked fields cannot be read", () => {
    const { target, printed, messages } = setup(() => {
      throw new Error("no fields");
    });

    target.log("maybe a password");

    expect(printed).toEqual(["maybe a password\n"]);
    expect(messages()).toEqual(["<redacted>"]);
  });

  it("does not call itself again over its own warning", () => {
    const { target, capture, printed, messages } = setup(() => {
      capture.logged("warn", "sytui.inner", {});
      return [];
    });

    target.log("outer");

    expect(printed).toEqual(["outer\n"]);
    expect(messages()).toEqual(["outer"]);
  });

  it("keeps the event whose field cannot be read", () => {
    const { capture, messages } = setup();
    const fields = {
      get value(): string {
        throw new Error("hostile");
      },
    };

    expect(() => capture.logged("warn", "sytui.test", fields)).not.toThrow();
    expect(messages()).toEqual(["sytui.test"]);
  });

  it("of one viewer reaches neither the app nor the others", () => {
    const { target, log, clock } = setup();
    const heard: string[] = [];
    log.follow(ALL, () => {
      throw new Error("dead viewer");
    });
    log.follow(ALL, (record) => heard.push(record.message));

    target.log("x");
    clock.pass(1000);

    expect(heard).toEqual(["x"]);
  });
});
