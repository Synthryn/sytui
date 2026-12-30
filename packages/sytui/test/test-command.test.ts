import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseTestArguments, runTests } from "../src/test-command.ts";

async function run(directory: string): Promise<{ code: number; output: string }> {
  let output = "";
  const code = await runTests({
    files: [],
    nodeArguments: [],
    cwd: directory,
    onOutput: (chunk) => (output += chunk),
  });
  return { code, output };
}

describe("sytui test", () => {
  const directories: string[] = [];
  afterEach(() => {
    for (const directory of directories.splice(0))
      rmSync(directory, { recursive: true, force: true });
  });

  function project(test: string): string {
    const directory = mkdtempSync(join(tmpdir(), "sytui-test-"));
    directories.push(directory);
    writeFileSync(
      join(directory, "math.test.ts"),
      `import { test } from "node:test";\nimport assert from "node:assert/strict";\n${test}`,
    );
    return directory;
  }

  it("builds and runs the TypeScript test files it finds, then removes what it built", async () => {
    const directory = project(`const two: number = 2;\ntest("adds", () => assert.equal(two, 2));`);
    const { code, output } = await run(directory);
    expect(output).toContain("adds");
    expect(code).toBe(0);
    expect(existsSync(join(directory, ".sytui-dev"))).toBe(false);
  });

  it("gives each source its own import.meta, so that a test opens files beside it", async () => {
    const directory = project(
      `import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fixture } from "./help/read.ts";
test("reads beside itself", () => {
  assert.equal(readFileSync(new URL("./golden.txt", import.meta.url), "utf8"), "golden");
  assert.equal(import.meta.dirname, dirname(import.meta.filename));
  assert.equal(fixture(), "helper's");
});`,
    );
    mkdirSync(join(directory, "help"));
    writeFileSync(join(directory, "golden.txt"), "golden");
    writeFileSync(join(directory, "help", "golden.txt"), "helper's");
    writeFileSync(
      join(directory, "help", "read.ts"),
      `import { readFileSync } from "node:fs";
export const fixture = (): string =>
  readFileSync(new URL("./golden.txt", import.meta.url), "utf8");`,
    );
    const { code, output } = await run(directory);
    expect(output).not.toContain("ENOENT");
    expect(code).toBe(0);
  });

  it("leaves out only the output folders of the project and its packages", async () => {
    const directory = project(`test("top", () => {});`);
    const add = (path: string, name: string): void => {
      mkdirSync(join(directory, path), { recursive: true });
      writeFileSync(
        join(directory, path, `${name}.test.mjs`),
        `import { test } from "node:test";\ntest("${name}", () => {});`,
      );
    };
    add("src/build", "in-source-build");
    add("src/coverage", "in-source-coverage");
    add("dist", "built-root");
    add("packages/a/dist", "built-package");
    writeFileSync(join(directory, "packages/a/package.json"), "{}");
    const { code, output } = await run(directory);
    expect(code).toBe(0);
    expect(output).toContain("in-source-build");
    expect(output).toContain("in-source-coverage");
    expect(output).not.toContain("built-root");
    expect(output).not.toContain("built-package");
  });

  it("fails with the runner's exit code and points at the source line", async () => {
    const directory = project(`test("breaks", () => assert.equal(1, 2));`);
    const { code, output } = await run(directory);
    expect(code).toBe(1);
    expect(output).toMatch(/math\.test\.ts:3/u);
  });

  it("keeps node's flags apart and refuses unknown options", () => {
    expect(parseTestArguments(["a.test.ts", "--", "--test-only"])).toEqual({
      files: ["a.test.ts"],
      nodeArguments: ["--test-only"],
    });
    expect(() => parseTestArguments(["--watch"])).toThrow(/unknown test option/u);
  });
});
