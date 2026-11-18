import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { quarantineCommands, readQuarantine } from "./run-quarantine.mjs";

const ROOT = join(import.meta.dirname, "../..");

void test("every quarantined test exists, has a reason and is excluded from the blocking path", () => {
  const tests = readQuarantine(ROOT);
  assert.ok(tests.length > 0);
  for (const { path, runner, reason } of tests) {
    assert.ok(existsSync(join(ROOT, path)), path);
    assert.ok(reason.length > 0, path);
    assert.ok(["vitest", "node"].includes(runner), path);
  }
  const scripts = JSON.parse(
    readFileSync(join(ROOT, "packages/sytui/package.json"), "utf8"),
  ).scripts;
  const blocking = Object.values(scripts).join("\n");
  for (const { path } of tests.filter((entry) => entry.runner === "node")) {
    assert.ok(!blocking.includes(path.replace("packages/sytui/", "")), `${path} still blocks`);
  }
});

void test("quarantine commands run each file with the runner that owns it", () => {
  const commands = quarantineCommands([
    { path: "packages/sytui/test/a.test.tsx", runner: "vitest" },
    { path: "packages/sytui/test/b.test.mjs", runner: "node" },
  ]);
  assert.deepEqual(commands, [
    {
      cwd: "packages/sytui",
      argv: ["pnpm", "exec", "vitest", "run", "--config", "vitest.config.ts", "test/a.test.tsx"],
      env: { SYTUI_TEST_QUARANTINE: "include" },
    },
    {
      cwd: "packages/sytui",
      argv: ["node", "--test", "--test-concurrency=1", "test/b.test.mjs"],
      env: {},
    },
  ]);
});
