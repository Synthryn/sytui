import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { TIER_NAMES, runTier, tierSteps } from "./check-tiers.mjs";

const ROOT = join(import.meta.dirname, "../..");
const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const ci = readFileSync(join(ROOT, ".forgejo/workflows/ci.yml"), "utf8");

/** A spawn that fails the call at `failIndex` (argv repeats across steps) and records every call. */
function fakeSpawn(failIndex) {
  const calls = [];
  const spawn = (command, args) => {
    calls.push([command, ...args].join(" "));
    return { status: calls.length - 1 === failIndex ? 3 : 0 };
  };
  return { calls, spawn };
}

const job = (name) =>
  ci.match(new RegExp(`^  ${name}:\\n([\\s\\S]*?)(?=^  [a-z][a-z-]*:|(?![\\s\\S]))`, "mu"))?.[1];
const tierOf = (id) => tierSteps("heavy").find((entry) => entry.id === id)?.tier;

const quiet = { log: () => {}, now: () => 0 };

void test("the npm scripts run the tier runner", () => {
  for (const tier of TIER_NAMES) {
    assert.equal(manifest.scripts[`check:${tier}`], `node scripts/check/check-tiers.mjs ${tier}`);
  }
});

void test("every tier includes the tier below it", () => {
  const light = tierSteps("light").map(({ id }) => id);
  const medium = tierSteps("medium").map(({ id }) => id);
  const heavy = tierSteps("heavy").map(({ id }) => id);
  assert.deepEqual(medium.slice(0, light.length), light);
  assert.deepEqual(heavy.slice(0, medium.length), medium);
  assert.ok(medium.length > light.length && heavy.length > medium.length);
  assert.equal(new Set(heavy).size, heavy.length, "step ids are unique");
});

void test("every step is part of the CI gate it claims", () => {
  const gate = `${manifest.scripts["check:serial"]}\n${ci}`;
  for (const entry of tierSteps("heavy")) {
    assert.ok(gate.includes(entry.covers), `${entry.id}: CI never runs "${entry.covers}"`);
  }
});

void test("CI runs the light tier alone on dev and the audits only on master", () => {
  const light = job("light");
  assert.ok(light);
  assert.match(light, /run: \|\n(?: +.*\n)*? +pnpm run check:light\n/u);
  // Staging and master prove the same steps in `check` (check:serial) and `rust` (fmt, Clippy, tests).
  assert.match(light, /^    if: needs\.tier\.outputs\.tier == 'dev'$/mu);
  assert.match(job("rust"), /ci-stage-receipt\.mjs rust\n/u);
  assert.match(job("audit"), /^    if: needs\.tier\.outputs\.tier == 'master'$/mu);
});

void test("the longest jobs queue first and every job still waits on the tier", () => {
  const order = [...ci.slice(ci.indexOf("\njobs:\n")).matchAll(/^  ([a-z][a-z-]*):$/gmu)].map(
    (match) => match[1],
  );
  const at = (name) => order.indexOf(name);
  // Forgejo starts waiting jobs oldest first: the two homelab slots go to the native build and the
  // sanitizer; check, the candidate, pty and docs follow the native build (they compile no Rust), and
  // rust follows the sanitizer so no two Rust workspaces share the host's disk.
  assert.deepEqual(
    [
      "native-artifacts",
      "rust-sanitizer",
      "check",
      "native-artifact-aggregate",
      "pty",
      "rust",
      "docs",
    ].map(at),
    [...Array(7).keys()].map((index) => at("native-artifacts") + index),
  );
  for (const name of order.filter((entry) => entry !== "tier")) {
    assert.match(job(name), /^    needs: (?:tier|\[tier(?:, [a-z-]+)*\])$/mu, name);
  }
  for (const name of ["docs", "native-artifact-aggregate", "kitty-xvfb", "check", "pty"]) {
    assert.match(job(name), /^    needs: \[tier, native-artifacts\]$/mu, name);
  }
  assert.match(job("rust"), /^    needs: \[tier, native-artifacts, rust-sanitizer\]$/mu);
  for (const name of ["check", "pty", "rust"]) {
    assert.match(
      job(name),
      /^    if: always\(\) && .*needs\['native-artifacts'\]\.result == 'success'$/mu,
      name,
    );
  }
});

void test("each warn-only check blocks the tier it belongs to", () => {
  assert.equal(tierOf("lint-tests"), "medium");
  assert.equal(tierOf("knip"), "medium");
  assert.equal(tierOf("cargo-deny"), "medium");
  assert.equal(tierOf("cargo-machete"), "medium");
  assert.equal(tierOf("audit-npm"), "heavy");
  assert.equal(tierOf("audit-cargo"), "heavy");
  assert.equal(tierOf("rust-static"), "light");
  assert.equal(tierOf("suppressions"), "light");
  assert.equal(tierOf("todo-markers"), "light");
  assert.equal(tierOf("comments"), "light");
  assert.equal(tierOf("rust-docs"), "light");
});

void test("a failing step fails its tier and every tier above it", () => {
  for (const tier of TIER_NAMES) {
    const steps = tierSteps(tier);
    assert.ok(steps.length > 0);
    for (const [index, entry] of steps.entries()) {
      const { calls, spawn } = fakeSpawn(index);
      const { status, results } = runTier(tier, { ...quiet, spawn });
      assert.equal(status, 1, `${tier}: ${entry.id} must fail the tier`);
      assert.equal(calls.length, index + 1, `${tier}: ${entry.id} stops the run`);
      assert.equal(results.at(-1).ok, false);
    }
  }
});

void test("--keep-going runs every step and still fails", () => {
  const { calls, spawn } = fakeSpawn(1);
  const { status } = runTier("medium", { ...quiet, spawn, keepGoing: true });
  assert.equal(status, 1);
  assert.equal(calls.length, tierSteps("medium").length);
});

void test("a step that cannot start fails the tier", () => {
  const { status } = runTier("light", {
    ...quiet,
    spawn: () => ({ error: new Error("ENOENT") }),
  });
  assert.equal(status, 1);
});

void test("--list names every step and rejects an unknown tier", () => {
  const run = spawnSync(
    process.execPath,
    [join(ROOT, "scripts/check/check-tiers.mjs"), "heavy", "--list"],
    { encoding: "utf8" },
  );
  assert.equal(run.status, 0, run.stderr);
  for (const { id } of tierSteps("heavy"))
    assert.match(run.stdout, new RegExp(`\\t${id}(\\t|$)`, "mu"));
  assert.doesNotMatch(run.stdout, /pending/u);
  const unknown = spawnSync(
    process.execPath,
    [join(ROOT, "scripts/check/check-tiers.mjs"), "bogus"],
    { encoding: "utf8" },
  );
  assert.equal(unknown.status, 2);
});
