import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handlerErrorReporter } from "../../src/handler-errors.ts";
import { isRecord } from "../../src/runtime/guards.ts";
import { closeConsoled, consoled, type Answer } from "./overlay-app.tsx";

const EVENT = "sytui.handler.error";

function fail(failure: unknown): never {
  throw failure;
}

/** An error made `depth` calls further down. */
function errorFrom(depth: number): Error {
  return depth > 0 ? errorFrom(depth - 1) : new Error("deep");
}

describe("the stack of what a handler threw", () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ["", false],
    ["off", false],
    ["error,file=/dev/null", true],
  ])("is asked for only when the event goes somewhere: SYTUI_LOG=%s", (setting, asked) => {
    vi.stubEnv("SYTUI_LOG", setting);
    const stack = vi.fn<() => string>(() => "");
    const heard: unknown[] = [];
    const failure = Object.defineProperty(new Error("no order"), "stack", { get: stack });

    handlerErrorReporter((error) => heard.push(error))(failure);

    expect(stack.mock.calls.length > 0).toBe(asked);
    expect(heard).toEqual([failure]);
  });
});

describe("a handler that throws", () => {
  let folder: string;

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "sytui-handler-"));
    vi.stubEnv("SYTUI_LOG", `error,file=${join(folder, "events.jsonl")}`);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await closeConsoled();
    rmSync(folder, { recursive: true });
  });

  /** What the log file and `sytui console --json` say of a handler that runs `work`. */
  async function told(
    work: () => void,
  ): Promise<{ readonly logged: Answer; readonly printed: Answer }> {
    const app = await consoled(
      <main onKeyDown={work}>
        <button autoFocus>Save</button>
      </main>,
    );
    await app.type("x");
    const printed = (await app.ask("console")).filter(({ message }) =>
      String(message).startsWith(EVENT),
    );
    const logged = readFileSync(join(folder, "events.jsonl"), "utf8")
      .split("\n")
      .filter((line) => line.includes(EVENT))
      .map((line): unknown => JSON.parse(line))
      .filter(isRecord);
    expect([logged.length, printed.length]).toEqual([1, 1]);
    return { logged: logged[0] ?? {}, printed: printed[0] ?? {} };
  }

  it("is found by its stack, in the log file and in the console", async () => {
    const { logged, printed } = await told(function onSave() {
      throw new Error("no order\n    at the counter");
    });

    expect(logged["message"]).toBe("no order\n    at the counter");
    expect(logged["stack"]).toMatch(/^at .*onSave .*handler-stack\.test\.tsx:\d+:\d+\)\n/u);
    expect(printed["stack"]).toBe(logged["stack"]);
    expect(printed["message"]).toBe(`${EVENT} message="no order\\n    at the counter"`);
  });

  it("has at most 20 lines of stack", async () => {
    const limit = Error.stackTraceLimit;
    Error.stackTraceLimit = 50;
    const failure = errorFrom(40);
    Error.stackTraceLimit = limit;

    const { logged } = await told(() => fail(failure));

    expect(String(logged["stack"]).split("\n")).toHaveLength(20);
  });

  it("has none when it throws something else than an error", async () => {
    const { logged, printed } = await told(() => fail({ stack: "at a made-up place" }));

    expect(logged).not.toHaveProperty("stack");
    expect(printed["stack"]).toBeNull();
    expect(printed["message"]).toBe(`${EVENT} message="[object Object]"`);
  });

  it("gives away no secret of its message, also one changed since", async () => {
    const failure = new Error("refused: password=hunter22");
    failure.message = "refused";

    const { logged, printed } = await told(() => fail(failure));

    expect(logged["message"]).toBe("refused");
    expect(logged["stack"]).toMatch(/^at .*handler-stack\.test\.tsx/u);
    expect(JSON.stringify([logged, printed])).not.toContain("hunter22");
  });
});
