import type { ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseDevArguments, runDev, SytuiDevError, type SytuiDevSession } from "../src/dev.ts";
import { eventually } from "./support/eventually.ts";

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

// Each case launches Node apps; a loaded machine can take seconds per launch.
// Windows has no signal delivery: kill() ends the process there before any handler runs.
const RESTART_OUTPUT = process.platform === "win32" ? ["v1", "v2"] : ["v1", "term", "v2"];

describe("sytui dev session", () => {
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
    const kills: Array<{ readonly mock: { readonly calls: readonly unknown[] } }> = [];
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
        onStart: (child) => void kills.push(vi.spyOn(child, "kill")),
      }),
    );
    await eventually(() => expect(output).toContain("v1"));
    writeFileSync(entry, `console.log("v2"); setInterval(() => {}, 1000);\n`);
    await eventually(() => expect(output).toContain("v2"));
    expect(kills[0]?.mock.calls).toEqual([["SIGTERM"]]);
    expect(output.match(/v1|term|v2/gu)).toEqual(RESTART_OUTPUT);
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
    await eventually(() => expect(stderr.includes("boom 1")).toBe(true));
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
    await eventually(() => expect(output).toContain("s1"));
    writeFileSync(entry, `console.log("s2"); setInterval(() => {}, 1000);\n`);
    await eventually(() => expect(output).toContain("s2"));
  });

  it("keeps the running app through data writes, a broken build and a native crash", async () => {
    const directory = workspace();
    const entry = join(directory, "app.ts");
    writeFileSync(entry, `console.log("up"); setInterval(() => {}, 1000);\n`);
    let starts = 0;
    let output = "";
    const lines: string[] = [];
    let child: ChildProcess | undefined;
    sessions.push(
      runDev({
        entry,
        watch: [],
        appArguments: [],
        cwd: directory,
        log: (line) => void lines.push(line),
        onStart: (started) => {
          starts += 1;
          child = started;
        },
        onOutput: (_stream, chunk) => {
          output += chunk;
        },
      }),
    );
    await eventually(() => expect(output).toContain("up"));

    writeFileSync(join(directory, "state.json"), "{}");
    writeFileSync(entry, `console.log("up";\n`);
    await eventually(() => expect(lines.join("\n")).toMatch(/app\.ts:1:\d+/u));
    expect(starts).toBe(1);
    expect(child?.exitCode).toBeNull();

    child?.kill("SIGABRT");
    await eventually(() => expect(lines.join("\n")).toContain("was killed by SIGABRT"));
  });
});
