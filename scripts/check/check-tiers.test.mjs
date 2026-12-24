import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { SHARDS, TIER_NAMES, runTier, shardSteps, tierSteps } from "./check-tiers.mjs";

const ROOT = join(import.meta.dirname, "../..");
const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const ci = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");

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

const quiet = { log: () => {}, now: () => 0, installed: () => true };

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

// The heavy tier holds every step, so running the branch's tier runner covers them all.
void test("CI runs the branch's tier, and never cancels a master run", () => {
  const light = job("light");
  assert.match(light, /^    if: \(github\.base_ref \|\| github\.ref_name\) == 'dev'$/mu);
  assert.match(light, /^      - run: pnpm run check:light$/mu);
  const full = job("full");
  assert.match(full, /^    if: \(github\.base_ref \|\| github\.ref_name\) != 'dev'$/mu);
  assert.match(
    full,
    /^        run: bash scripts\/ci\/hermetic\.sh pnpm run "check:\$TIER" --shard "\$SHARD"$/mu,
  );
  const heavy = job("heavy");
  assert.match(heavy, /^    if: \(github\.base_ref \|\| github\.ref_name\) == 'master'$/mu);
  assert.match(heavy, /^    steps: \*tier-steps$/mu);
  assert.match(ci, /^  cancel-in-progress: \$\{\{ github\.ref != 'refs\/heads\/master' \}\}$/mu);
});

const matrix = (name) =>
  [...job(name).matchAll(/^          - \{ tier: (\w+), shard: ([\w-]+), timeout: \d+ \}$/gmu)].map(
    ([, tier, shard]) => ({ tier, shard }),
  );

const byName = (left, right) => left.localeCompare(right);
const sanitizerStepArgv = (shard) =>
  shardSteps("heavy", shard).find(({ id }) => id === "rust-sanitizer").argv;

function assertShardsCover(tier, entries) {
  const owned = entries.flatMap((entry) => {
    // Each job asks its own tier runner for the shard; that call must accept it.
    shardSteps(entry.tier, entry.shard);
    const { steps, targets = [] } = SHARDS[entry.shard];
    return steps.map((id) => ({ id, run: [id, ...targets].join(" ") }));
  });
  const runs = owned.map(({ run }) => run);
  assert.equal(new Set(runs).size, runs.length, `${tier}: a step runs in two shards`);
  assert.deepEqual(
    [...new Set(owned.map(({ id }) => id))].toSorted(byName),
    tierSteps(tier)
      .map(({ id }) => id)
      .toSorted(byName),
  );
}

// staging runs the `full` matrix; master runs it and the `heavy` matrix.
void test("the CI shards of each branch run every step of its tier exactly once", () => {
  const all = [...matrix("full"), ...matrix("heavy")];
  assertShardsCover("medium", matrix("full"));
  assertShardsCover("heavy", all);
  assert.deepEqual(
    all.map(({ shard }) => shard),
    Object.keys(SHARDS),
  );
});

void test("a shard runs its prerequisites first and nothing else", () => {
  const order = tierSteps("heavy").map(({ id }) => id);
  for (const [shard, { needs = [], steps }] of Object.entries(SHARDS)) {
    const { calls, spawn } = fakeSpawn(-1);
    const ids = runTier("heavy", { ...quiet, spawn, shard }).results.map(({ id }) => id);
    const wanted = new Set([...needs, ...steps]);
    assert.deepEqual(
      ids,
      order.filter((id) => wanted.has(id)),
      shard,
    );
    assert.equal(calls.length, ids.length);
  }
});

void test("a sanitizer shard changes only the cargo targets of the full run", () => {
  const full = sanitizerStepArgv(undefined);
  const at = full.indexOf("--workspace");
  for (const [shard, { targets }] of Object.entries(SHARDS)) {
    if (!targets) continue;
    assert.deepEqual(sanitizerStepArgv(shard), [
      ...full.slice(0, at),
      ...targets,
      ...full.slice(at + 3),
    ]);
  }
});

void test("an unknown shard or argument runs nothing", () => {
  for (const args of [
    ["heavy", "--shard", "bogus"],
    ["heavy", "--shard", "toString"],
    ["heavy", "--shard"],
    ["heavy", "--shard=rust"],
    ["medium", "--shard", "docs-audit"],
  ]) {
    // `--list` keeps a wrongly accepted argument from running the tier.
    const run = spawnSync(
      process.execPath,
      [join(ROOT, "scripts/check/check-tiers.mjs"), ...args, "--list"],
      { encoding: "utf8" },
    );
    assert.equal(run.status, 2, args.join(" "));
    assert.equal(run.stdout, "");
  }
});

void test("the medium tier runs each script test once", () => {
  const files = (script) =>
    manifest.scripts[script].split(" && ").flatMap((command) => {
      const nested = /^pnpm run (\S+)$/u.exec(command)?.[1];
      if (nested !== undefined) return files(nested);
      return command.match(/\S+\.test\.mjs/gu) ?? [];
    });
  const run = tierSteps("medium").flatMap(({ argv: [command, ...args] }) => {
    if (command !== "pnpm" || args[0] !== "run") return [];
    const prepared = /--root=(\S+)$/u.exec(manifest.scripts[args[1]])?.[1];
    return files(prepared ?? args[1]);
  });
  const scripted = new Set([...files("test:release"), ...files("test:release:slow")]);
  assert.ok(files("test:release:slow").length > 0);
  for (const file of scripted) {
    assert.equal(run.filter((entry) => entry === file).length, 1, file);
  }
});

void test("a missing cargo tool stops the tier before its first step", () => {
  const { calls, spawn } = fakeSpawn(-1);
  const lines = [];
  const { status } = runTier("medium", {
    ...quiet,
    spawn,
    log: (line) => lines.push(line),
    installed: ({ name }) => name !== "cargo-deny",
  });
  assert.equal(status, 1);
  assert.equal(calls.length, 0);
  assert.match(lines.join("\n"), /cargo install cargo-deny --locked --version/u);
  // A shard without the step does not need the tool.
  assert.equal(
    runTier("medium", { ...quiet, spawn, shard: "rust", installed: () => false }).status,
    0,
  );
});

void test("the tool versions are the ones CI installs", () => {
  for (const { tool } of tierSteps("heavy")) {
    if (!tool) continue;
    const variable = `${tool.name.slice("cargo-".length).toUpperCase()}_VERSION: ${tool.version}`;
    assert.ok(
      ci.includes(variable) || ci.includes(`${tool.name} --locked --version ${tool.version}`),
      tool.name,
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
      if (entry.advisory) {
        assert.equal(status, 0, `${tier}: ${entry.id} must not fail the tier`);
        assert.equal(calls.length, steps.length);
        assert.equal(results[index].ok, false);
        continue;
      }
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
