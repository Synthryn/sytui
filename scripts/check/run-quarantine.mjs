#!/usr/bin/env node

// Runs the tests listed in quarantine.json: timing-sensitive tests kept out of every blocking tier
// until they are deterministic. The nightly Quarantine workflow runs this; its failure never
// blocks a merge. `node scripts/check/run-quarantine.mjs [--list]`.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export function readQuarantine(root = ROOT) {
  const { tests } = JSON.parse(readFileSync(join(root, "scripts/check/quarantine.json"), "utf8"));
  return tests;
}

/** One command per runner and package, each with the quarantined files it owns. */
export function quarantineCommands(tests) {
  const commands = [];
  for (const runner of ["vitest", "node"]) {
    for (const pkg of new Set(tests.map(({ path }) => path.split("/").slice(0, 2).join("/")))) {
      const files = tests
        .filter((test) => test.runner === runner && test.path.startsWith(`${pkg}/`))
        .map((test) => test.path.slice(pkg.length + 1));
      if (files.length === 0) continue;
      commands.push(
        runner === "vitest"
          ? {
              cwd: pkg,
              argv: ["pnpm", "exec", "vitest", "run", "--config", "vitest.config.ts", ...files],
              env: { SYTUI_TEST_QUARANTINE: "include" },
            }
          : { cwd: pkg, argv: ["node", "--test", "--test-concurrency=1", ...files], env: {} },
      );
    }
  }
  return commands;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const commands = quarantineCommands(readQuarantine());
  if (process.argv.includes("--list")) {
    for (const { path, reason } of readQuarantine()) console.log(`${path}\t${reason}`);
  } else {
    let status = 0;
    for (const { cwd, argv, env } of commands) {
      const [command, ...args] = argv;
      const result = spawnSync(command, args, {
        cwd: join(ROOT, cwd),
        env: { ...process.env, ...env },
        stdio: "inherit",
      });
      if (result.status !== 0) status = 1;
    }
    process.exitCode = status;
  }
}
