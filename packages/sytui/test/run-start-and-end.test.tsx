import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";

import { run } from "../src/react-app.ts";
import {
  rejectUnsupportedNodeScreenMode,
  validateScreenConfiguration,
} from "../src/host/terminal-assembly-validation.ts";
import { reportHandlerFailure, reportRunFailure } from "../src/run-failure.ts";
import { TestInput, TestOutput } from "./public-facade-fixtures.ts";

type Options = NonNullable<Parameters<typeof run>[1]>;

/** Runs a one-line app and returns why it failed. */
async function failure(options: Options): Promise<string> {
  try {
    const handle = run(<span>up</span>, {
      ...options,
      advanced: { input: new TestInput(), output: new TestOutput(), ...options.advanced },
    });
    await handle.waitUntilExit();
  } catch (error: unknown) {
    return String(error);
  }
  return "the app ran";
}

function thrownBy(call: () => void): unknown {
  try {
    call();
  } catch (error: unknown) {
    return error;
  }
  return undefined;
}

describe("wrong options", () => {
  it.each([
    ["footerAnchor", "side", 'expected "bottom" or "cursor"'],
    ["exitFooter", "zap", 'expected "keep" or "clear"'],
    ["resizeScrollback", "reflow", 'expected "preserve" or "rebuild"'],
  ])("refuses a wrong %s by name", async (name, value, expected) => {
    await expect(failure({ advanced: { [name]: value } })).resolves.toContain(
      `run options.advanced.${name}: ${expected}`,
    );
  });

  it("refuses a wrong resizeScrollbackLimit before a terminal session is made", async () => {
    const nativeSession = vi.fn<() => never>(() => {
      throw new Error("the terminal was opened");
    });

    const reason = await failure({
      advanced: {
        screenMode: "split-footer",
        resizeScrollback: "rebuild",
        resizeScrollbackLimit: -1,
        nativeSession,
      },
    });

    expect(reason).toContain("resizeScrollbackLimit: expected a positive integer");
    expect(nativeSession).not.toHaveBeenCalled();
  });

  it.each([
    [{ controller: {} }, "inputBindings[0].nodeId is not a bigint (got undefined)"],
    [null, "inputBindings[0] is not an object with a nodeId and a controller"],
  ])("says which input binding is wrong", async (binding, message) => {
    // A caller from plain JavaScript can pass anything.
    const options: Options = {};
    Reflect.set(options, "inputBindings", [binding]);

    await expect(failure(options)).resolves.toContain(message);
  });

  it.each([
    () => validateScreenConfiguration("fullscreen", undefined, undefined),
    () => rejectUnsupportedNodeScreenMode({ screenMode: "main-screen" }, "native"),
  ])("names the screen modes that can be chosen", (refuse) => {
    expect(thrownBy(refuse)).toHaveProperty(
      "remedy",
      'set advanced.screenMode to "alternate-screen" or "split-footer"; "main-screen" needs your own advanced.input and advanced.output streams',
    );
  });
});

/** A pipe whose reader has gone: every write fails. */
class BrokenPipe extends EventEmitter {
  isTTY = false;
  columns = 20;
  rows = 4;
  write(...args: unknown[]): boolean {
    const error = Object.assign(new Error("write EPIPE"), { code: "EPIPE" });
    queueMicrotask(() => {
      for (const done of args) if (typeof done === "function") Reflect.apply(done, this, [error]);
      this.emit("error", error);
    });
    return true;
  }
}

describe("start and end", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("starts in a folder that was deleted", async () => {
    vi.spyOn(process, "cwd").mockImplementation(() => {
      throw new Error("ENOENT: no such file or directory, uv_cwd");
    });
    const output = new TestOutput();

    const handle = run(<span>up</span>, { advanced: { input: new TestInput(), output } });
    await handle.whenIdle();
    handle.exit();
    await handle.waitUntilExit();

    expect(Buffer.from(output.bytes).toString()).toContain("up");
  });

  it("names the failed write when the output takes nothing", async () => {
    const handle = run(<span>up</span>, {
      advanced: { input: new TestInput(), output: new BrokenPipe() },
    });
    await handle.whenIdle().catch(() => undefined);
    handle.exit();

    await expect(handle.waitUntilExit()).rejects.toMatchObject({
      code: "SYTUI_HOST_OUTPUT_FAILURE",
      message: "writing to the terminal output failed with EPIPE",
      remedy: "check that what reads or stores the output is still there and has room",
    });
  });

  it("says that the terminal could not be read, and fails", async () => {
    const input = new TestInput();
    const printed: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation((text) => {
      printed.push(`raw ${input.isRaw}: ${String(text)}`);
      return true;
    });
    const status = process.exitCode;
    const handle = run(<span>up</span>, {
      advanced: { input, output: new TestOutput(), remote: false },
    });
    await handle.whenIdle();

    input.emit("error", new Error("EIO"));
    const receipt = await handle.waitUntilExit();
    const ended = process.exitCode;
    process.exitCode = status;

    expect(receipt).toMatchObject({ outcome: "unavailable", error: { code: "SYTUI_APP_FAILURE" } });
    expect(ended).toBe(1);
    expect(printed).toEqual([
      expect.stringMatching(/^raw false: \nThe terminal app ended because/),
    ]);
  });

  it.each([reportHandlerFailure, reportRunFailure])(
    "reports a thrown value that has no text",
    (report) => {
      const written: string[] = [];
      vi.spyOn(process.stderr, "write").mockImplementation((text) => {
        written.push(String(text));
        return true;
      });
      const status = process.exitCode;

      report(Object.create(null));
      process.exitCode = status;

      expect(written.join("")).toContain("[unprintable error]");
    },
  );
});
