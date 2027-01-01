import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HELP } from "../../src/console/commands-arguments.ts";
import { parseDevArguments, runDev } from "../../src/dev.ts";

const CLI = fileURLToPath(new URL("../../src/cli.ts", import.meta.url));

describe("the sytui command line", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "sytui-con-cli-"));
  });
  afterEach(() => {
    rmSync(root, { recursive: true });
  });

  /** Runs it; `loaded` are the modules of the console it loaded. */
  function sytui(...arguments_: readonly string[]) {
    const preload = join(root, "loaded.mjs");
    writeFileSync(
      preload,
      `import { registerHooks } from "node:module";
      const loaded = [];
      registerHooks({ load: (url, context, next) => {
        if (url.includes("/src/console/")) loaded.push(url);
        return next(url, context);
      } });
      process.on("exit", () => process.stderr.write("loaded " + loaded.length));`,
    );
    const { stdout, stderr, status } = spawnSync(
      process.execPath,
      [
        "--import",
        import.meta.resolve("tsx"),
        "--import",
        pathToFileURL(preload).href,
        CLI,
        ...arguments_,
      ],
      { encoding: "utf8" },
    );
    const loaded = Number(/loaded (\d+)$/u.exec(stderr)?.[1]);
    return { stdout, status, loaded };
  }

  /** What an app started by `sytui dev` finds in its setting. */
  async function setting(
    flags: readonly string[],
    env: Readonly<Record<string, string>>,
  ): Promise<string> {
    const entry = join(root, "app.mjs");
    writeFileSync(entry, `process.stdout.write(String(process.env.SYTUI_CONSOLE));\n`);
    let output = "";
    const { PATH = "" } = process.env;
    const session = runDev({
      ...parseDevArguments([entry, ...flags]),
      cwd: root,
      env: { PATH, ...env },
      log: () => undefined,
      onOutput: (_stream, chunk) => {
        output += chunk;
      },
    });
    await session.done;
    return output;
  }

  it("loads the commands that read an app only for them", () => {
    const own = sytui("--help");
    expect([own.status, own.loaded]).toEqual([0, 0]);
    expect(own.stdout).toContain("sytui apps|console|inspect|screen|frames");

    const reading = sytui("inspect", "--help");
    expect([reading.status, reading.stdout]).toEqual([0, HELP.inspect]);
    expect(reading.loaded).toBeGreaterThan(0);
  });

  it("ends with the code of the command", () => {
    expect(sytui("frames", "--bogus").status).toBe(2);
  });

  it("ends with a command although something of it still waits", () => {
    const waiting = join(root, "waiting.mjs");
    writeFileSync(waiting, "setInterval(() => undefined, 1000);");

    const { status, stdout } = spawnSync(
      process.execPath,
      [
        "--import",
        import.meta.resolve("tsx"),
        "--import",
        pathToFileURL(waiting).href,
        CLI,
        "inspect",
        "--help",
      ],
      { encoding: "utf8", timeout: 30_000 },
    );

    expect([status, stdout]).toEqual([0, HELP.inspect]);
  });

  describe("dev", () => {
    it("turns the console of its app on, unless it is told not to", async () => {
      expect(await setting([], {})).toBe("1");
      expect(await setting(["--no-console"], {})).toBe("0");
      expect(await setting(["--no-console"], { SYTUI_CONSOLE: "1" })).toBe("0");
      expect(await setting([], { SYTUI_CONSOLE: "0" })).toBe("0");
    });
  });
});
