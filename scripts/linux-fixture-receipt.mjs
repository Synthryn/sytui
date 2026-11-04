#!/usr/bin/env node
// Decide whether Vitest JSON reports prove the Linux-only cleanup fixtures ran.
//
//   node scripts/linux-fixture-receipt.mjs <receipt.json> <vitest-report.json>...
//
// Platform- and privilege-gated fixtures report "skipped" where they cannot run,
// which Vitest counts as success. On the Linux runner every fixture listed here
// must pass in at least one report and fail in none; a skip, a rename, a suite
// that never ran, or a failure is a failed receipt.
import { readFileSync, writeFileSync } from "node:fs";
import { release } from "node:os";
import process from "node:process";

const BOUNDARY = "private-runtime-boundary.test.ts";
const PROCESS = "process-boundary.test.ts";

/** Fixtures that exercise the native Linux operations, as {file, title}. */
export const REQUIRED_LINUX_FIXTURES = [
  [BOUNDARY, "creates a sealed worker image with all mutation seals"],
  [BOUNDARY, "executes through a sealed descriptor after a pathname mutation attempt"],
  [BOUNDARY, "fails closed when ownerless removal races a foreign replacement"],
  [BOUNDARY, "uses the reserved rollback budget after a post-retirement failure"],
  [BOUNDARY, "recovers an interrupted ownerless cleanup stage"],
  [BOUNDARY, "recovers a sibling removal stage after the ownerless directory slot is retired"],
  [BOUNDARY, "reports removal success while retaining a durable stage after finalization failure"],
  [BOUNDARY, "retains an attested owner backup when no-replace restoration becomes uncertain"],
  [BOUNDARY, "preserves a stage replaced after its scan identity"],
  [BOUNDARY, "fails closed when the final stage component changes during removal"],
  [PROCESS, "retains Darwin start-token hashing after post-import hash primordial poisoning"],
  [PROCESS, "resets failed private runtime initialization before a safe retry"],
  [PROCESS, "aggregates close and admission-channel teardown failures after spawning"],
  [PROCESS, "executes the isolated root view when the verified boundary is available"],
  [PROCESS, "rejects writes through read-only runtime binds and removes the outer mountpoint"],
  [PROCESS, "accounts descendants and kills the entire cgroup before releasing it"],
].map(([file, title]) => ({ file, title }));

const baseName = (path) => path.slice(path.lastIndexOf("/") + 1);

/**
 * @param {{ testResults?: { name: string, status?: string, message?: string, assertionResults?: { title: string, status: string, failureMessages?: string[] }[] }[] }[]} reports
 * @param {{ file: string, title: string }[]} [required]
 */
export function assessLinuxFixtures(reports, required = REQUIRED_LINUX_FIXTURES) {
  const files = reports.flatMap((report) => report.testResults ?? []);
  const results = files.flatMap((file) =>
    (file.assertionResults ?? []).map((test) => ({
      file: baseName(file.name),
      title: test.title,
      status: test.status,
      message: (test.failureMessages?.[0] ?? "").slice(0, 300),
    })),
  );
  const count = (status) => results.filter((test) => test.status === status).length;
  const suiteErrors = files
    .filter((file) => file.status === "failed" && (file.assertionResults ?? []).length === 0)
    .map((file) => ({ file: baseName(file.name), message: (file.message ?? "").slice(0, 300) }));
  const fixtures = required.map((fixture) => {
    const statuses = results
      .filter((test) => test.file === fixture.file && test.title === fixture.title)
      .map((test) => test.status);
    let status = "missing";
    if (statuses.includes("failed")) status = "failed";
    else if (statuses.includes("passed")) status = "passed";
    else if (statuses.length > 0) status = statuses[0];
    return { ...fixture, status };
  });
  const unproven = fixtures.filter((fixture) => fixture.status !== "passed");
  const failures = results
    .filter((test) => test.status === "failed")
    .map(({ file, title, message }) => ({ file, title, message }));
  return {
    ok: failures.length === 0 && suiteErrors.length === 0 && unproven.length === 0,
    passed: count("passed"),
    failed: count("failed"),
    skipped: count("skipped"),
    fixtures,
    unproven,
    failures,
    suiteErrors,
  };
}

function main() {
  const [receiptPath, ...reportPaths] = process.argv.slice(2);
  if (!receiptPath || reportPaths.length === 0) {
    throw new Error("usage: linux-fixture-receipt.mjs <receipt.json> <vitest-report.json>...");
  }
  const reports = reportPaths.map((path) => JSON.parse(readFileSync(path, "utf8")));
  const assessment = assessLinuxFixtures(reports);
  const receipt = {
    ...assessment,
    commit: process.env.GITHUB_SHA ?? null,
    node: process.version,
    host: `${process.platform}-${process.arch}`,
    kernel: release(),
    recordedAt: new Date().toISOString(),
  };
  writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`);
  const { fixtures: _fixtures, ...summary } = assessment;
  process.stdout.write(`${JSON.stringify(summary)}\n`);
  process.exitCode = assessment.ok ? 0 : 1;
}

if (import.meta.url === `file://${process.argv[1]}`) main();
