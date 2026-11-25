import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseDevArguments, runDev, SytuiDevError, type SytuiDevSession } from "../src/dev.ts";

describe("sytui dev arguments", () => {
  it("parses entry, repeated --watch and passthrough arguments", () => {
    expect(parseDevArguments(["src/main.tsx", "--watch", "../lib", "--", "--flag", "x"])).toEqual({
      entry: "src/main.tsx",
      watch: ["../lib"],
      appArguments: ["--flag", "x"],
    });
    expect(parseDevArguments(["a.js"])).toEqual({ entry: "a.js", watch: [], appArguments: [] });
  });

  it("rejects missing entry, unknown options and a dangling --watch", () => {
    expect(() => parseDevArguments([])).toThrow(SytuiDevError);
    expect(() => parseDevArguments(["--", "x"])).toThrow(/entry file/u);
    expect(() => parseDevArguments(["a.js", "--bogus"])).toThrow(/unknown dev option/u);
    expect(() => parseDevArguments(["a.js", "--watch"])).toThrow(/requires a path/u);
    expect(() => parseDevArguments(["a.js", "b.js"])).toThrow(/unexpected argument/u);
  });
});

async function until(predicate: () => boolean, nudge?: () => void): Promise<void> {
  const deadline = Date.now() + 15_000;
  let nextNudge = Date.now() + 1000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for dev output");
    if (nudge !== undefined && Date.now() > nextNudge) {
      nudge();
      nextNudge = Date.now() + 1000;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/**
 * Edits `file` until the app restarts. macOS starts a recursive watcher's event stream
 * asynchronously, so under heavy load an edit made right after launch can predate it.
 */
async function editUntil(file: string, content: string, restarted: () => boolean): Promise<void> {
  writeFileSync(file, content);
  await until(restarted, () => writeFileSync(file, content));
}

// Each case launches Node apps; a loaded machine can take seconds per launch.
describe("sytui dev session", { timeout: 30_000 }, () => {
  const directories: string[] = [];
  const sessions: SytuiDevSession[] = [];
  afterEach(async () => {
    await Promise.all(sessions.splice(0).map((session) => session.stop()));
    for (const directory of directories.splice(0))
      rmSync(directory, { recursive: true, force: true });
  });

  function workspace(): string {
    const directory = mkdtempSync(join(tmpdir(), "sytui-dev-"));
    directories.push(directory);
    return directory;
  }

  it("restarts the app on change, with SIGTERM delivered to the old process", async () => {
    const directory = workspace();
    const entry = join(directory, "app.mjs");
    writeFileSync(
      entry,
      `process.on("SIGTERM", () => { console.log("term"); process.exit(1); });\n` +
        `console.log("v1"); setInterval(() => {}, 1000);\n`,
    );
    let output = "";
    sessions.push(
      runDev({
        entry,
        watch: [],
        appArguments: [],
        cwd: directory,
        log: () => undefined,
        onOutput: (_stream, chunk) => {
          output += chunk;
        },
      }),
    );
    await until(() => output.includes("v1"));
    await editUntil(entry, `console.log("v2"); setInterval(() => {}, 1000);\n`, () =>
      output.includes("v2"),
    );
    expect(output.indexOf("term")).toBeGreaterThan(output.indexOf("v1"));
    expect(output.indexOf("term")).toBeLessThan(output.indexOf("v2"));
  });

  it("ends the session when the app exits successfully", async () => {
    const directory = workspace();
    const entry = join(directory, "app.mjs");
    writeFileSync(entry, `console.log("bye");\n`);
    const session = runDev({
      entry,
      watch: [],
      appArguments: [],
      cwd: directory,
      log: () => undefined,
      onOutput: () => undefined,
    });
    sessions.push(session);
    await expect(session.done).resolves.toBe(0);
  });

  it("bundles TypeScript and maps error stacks back to the source file", async () => {
    const directory = workspace();
    const entry = join(directory, "boom.ts");
    writeFileSync(
      entry,
      [
        "interface Shape { readonly size: number }",
        "const shape: Shape = { size: 1 };",
        "function explode(value: Shape): never {",
        "  throw new Error(`boom ${value.size}`);",
        "}",
        "try { explode(shape); } catch (error) { console.error((error as Error).stack); }",
        "setInterval(() => {}, 1000);",
        "",
      ].join("\n"),
    );
    let stderr = "";
    sessions.push(
      runDev({
        entry,
        watch: [],
        appArguments: [],
        cwd: directory,
        log: () => undefined,
        onOutput: (_stream, chunk) => {
          stderr += chunk;
        },
      }),
    );
    await until(() => stderr.includes("boom 1"));
    expect(stderr).toMatch(/boom\.ts:4:/u);
  });

  it("restarts an app that dies from SIGTERM instead of ending the session", async () => {
    const directory = workspace();
    const entry = join(directory, "app.mjs");
    writeFileSync(entry, `console.log("s1"); setInterval(() => {}, 1000);\n`);
    let output = "";
    sessions.push(
      runDev({
        entry,
        watch: [],
        appArguments: [],
        cwd: directory,
        log: () => undefined,
        onOutput: (_stream, chunk) => {
          output += chunk;
        },
      }),
    );
    await until(() => output.includes("s1"));
    await editUntil(entry, `console.log("s2"); setInterval(() => {}, 1000);\n`, () =>
      output.includes("s2"),
    );
    expect(output).toContain("s1");
  });
});
