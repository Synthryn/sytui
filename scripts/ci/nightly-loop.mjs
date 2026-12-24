// Repeats the timing-sensitive terminal tests under CPU load and reports failures per test, so a
// race that a single run usually hides shows up as a count.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = join(import.meta.dirname, "../..");
const TARGETS = [
  ["packages/sytui", "test/pty/pty-smoke.test.mjs"],
  ["packages/sytui", "test/cursor-probe-pty.test.mjs"],
  ["showcase", "test/pty-smoke.test.mjs", "--test-name-pattern=seeded storm"],
];

/** Names of the failed tests in one TAP report; a run that failed or passed nothing names the file. */
export function failedTests(tap, status) {
  const names = [...tap.matchAll(/^\s*not ok \d+ - (.*?)(?: # .*)?$/gmu)].map((match) => match[1]);
  if (names.length > 0) return names;
  if (status !== 0) return ["(the file did not finish)"];
  // All skipped, or the name pattern matched nothing.
  return /^# pass [1-9]/mu.test(tap) ? [] : ["(no test ran)"];
}

export function failureTable(failures, runs) {
  const rows = [...failures].map(([name, count]) => `| ${name} | ${count} of ${runs} |`);
  return rows.length === 0
    ? `No failures in ${runs} runs.\n`
    : `| Test | Failed |\n|---|---|\n${rows.join("\n")}\n`;
}

function main() {
  const runs = 20;
  const failures = new Map();
  const load = Array.from({ length: availableParallelism() }, () =>
    spawn("yes", { stdio: "ignore" }),
  );
  try {
    for (let run = 1; run <= runs; run += 1) {
      for (const [directory, file, ...options] of TARGETS) {
        const result = spawnSync(
          process.execPath,
          [
            "--test",
            "--test-concurrency=1",
            "--test-timeout=300000",
            "--test-reporter=tap",
            ...options,
            file,
          ],
          { cwd: join(ROOT, directory), encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
        );
        const failed = failedTests(result.stdout ?? "", result.status);
        if (failed.length > 0) console.log(`run ${run}: ${directory}/${file}\n${result.stdout}`);
        for (const name of failed) {
          const key = `${directory}/${file}: ${name.replaceAll("|", "\\|")}`;
          failures.set(key, (failures.get(key) ?? 0) + 1);
        }
      }
    }
  } finally {
    for (const child of load) child.kill("SIGKILL");
  }
  const table = failureTable(failures, runs);
  console.log(table);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, table);
  process.exitCode = failures.size === 0 ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
