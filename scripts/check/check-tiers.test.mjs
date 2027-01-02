import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { failedTests, failureTable } from "../ci/nightly-loop.mjs";
import { PUBLISHED_CELLS } from "../release/npm-stage.mjs";
import { SHARDS, TIER_NAMES, runTier, shardSteps, tierSteps } from "./check-tiers.mjs";

const ROOT = join(import.meta.dirname, "../..");
const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const CI_WORKFLOW = join(ROOT, ".github/workflows/ci.yml");
const PUBLISH_WORKFLOWS = ["release.yml", "nightly.yml"].map((file) =>
  join(ROOT, ".github/workflows", file),
);
const NATIVE_CONFIG = join(ROOT, "packages/sytui/native-artifacts.json");
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const ci = readFileSync(CI_WORKFLOW, "utf8");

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

// CI runs the medium tier on a built tree, so a stale file is found there.
void test("a stale counts file fails the medium tier after the terminal tests", () => {
  assert.ok(tierSteps("medium").some(({ id }) => id === "counts"));
  // A failed step ends its job: the terminal tests must have run by then.
  assert.equal(SHARDS.pty.steps.at(-1), "counts");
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

/** Tests and checks that only a person starts, and what each is for. */
const STARTED_BY_HAND = {
  "packages/sytui/test/controllers/text-input-performance.stress.test.ts":
    "work per key in long fields",
  "packages/sytui/test/controllers/text-input-property.stress.test.ts": "20,000 random field edits",
  "packages/sytui/test/host/native-slice-smoke.mjs": "one raw native session, in Node and Bun",
  "packages/sytui/test/host/native-test-helper-smoke.mjs": "the native test helper",
  "packages/sytui/test/pty/packed-install-smoke.mjs": "the packed package in a terminal",
  "packages/sytui#protocol:check": "the written contracts against both mirrors",
  "packages/sytui#style-source:check": "the generated style tables",
  "showcase/test/runtime-smoke.mjs": "the built showcase, in Node and Bun",
};

void test("every test, smoke and check is run by a tier or a workflow, or is known not to be", () => {
  const packages = ["", "packages/sytui/", "showcase/"];
  const scripts = new Map(
    packages.map((at) => [at, readJson(join(ROOT, at, "package.json")).scripts]),
  );
  const files = execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" }).split("\n");
  const workflows = files.filter((file) => /^\.github\/.*\.ya?ml$/u.test(file));
  const commands = [
    ...workflows.map((file) => ["", readFileSync(join(ROOT, file), "utf8")]),
    ...tierSteps("heavy").map(({ argv }) => ["", argv.join(" ")]),
  ];
  const reached = new Set();
  // Each script found adds its own command, so the list grows while it is read.
  for (const [at, text] of commands) {
    for (const part of text.split(/&&|\n/u).filter((line) => !/^\s*#/u.test(line))) {
      const named = [/packages\/sytui\b|=(?:@synthryn\/)?sytui\b(?!-)/u, /showcase\b/u];
      const into = packages.slice(1).filter((_, index) => named[index].test(part));
      for (const word of part.split(/[\s"'#=]+/u)) {
        reached.add(join(at, word));
        for (const target of into.length > 0 ? into : [at]) {
          const script = scripts.get(target)[word];
          const id = `${target.slice(0, -1)}#${word}`;
          if (!/\brun\b/u.test(part) || script === undefined || reached.has(id)) continue;
          reached.add(id);
          commands.push([target, script]);
        }
      }
    }
  }
  const checks = files.filter((file) => /(?:\.test|smoke)\.mjs$|\.stress\.test\.ts$/u.test(file));
  // A test file can bring in others.
  for (const file of checks.filter((check) => reached.has(check))) {
    const source = readFileSync(join(ROOT, file), "utf8");
    for (const [, path] of source.matchAll(/\b(?:from|import)[ (]"(\.[^"]+)"/gu)) {
      reached.add(join(dirname(file), path));
    }
  }
  // A check of the whole repository stands for those of its packages.
  const checkScripts = packages.flatMap((at) =>
    Object.keys(scripts.get(at))
      .filter((name) => name.endsWith(":check") && !reached.has(`#${name}`))
      .map((name) => `${at.slice(0, -1)}#${name}`),
  );
  const unrun = [...checks, ...checkScripts].filter((id) => !reached.has(id));
  assert.deepEqual(new Set(unrun), new Set(Object.keys(STARTED_BY_HAND)));
});

// The heavy tier holds every step, so running the branch's tier runner covers them all.
void test("CI runs the branch's tier, and never cancels a master run", () => {
  // The nightly run on the default branch counts as staging.
  const target =
    "\\(github\\.event_name == 'schedule' && 'staging' \\|\\| github\\.base_ref \\|\\| github\\.ref_name\\)";
  const runsOn = (comparison) => new RegExp(`^    if: ${target} ${comparison}$`, "mu");
  const light = job("light");
  assert.match(light, runsOn("== 'dev'"));
  assert.match(light, /^      - run: pnpm run check:light$/mu);
  // dev runs no medium shard, so it gets the cross-target one as its own job, which the gate needs.
  const targets = job("dev-targets");
  assert.match(targets, runsOn("== 'dev'"));
  assert.match(targets, /pnpm run check:medium --shard targets$/mu);
  assert.match(job("gate"), /dev\) test "\$LIGHT" = success && test "\$TARGETS" = success ;;/u);
  // The downstream build needs the native one, so a branch condition there would skip both.
  for (const name of ["native", "downstream"]) assert.doesNotMatch(job(name), /^    if:/mu);
  const full = job("full");
  assert.match(full, runsOn("!= 'dev'"));
  assert.match(
    full,
    /^        run: bash scripts\/ci\/hermetic\.sh pnpm run "check:\$TIER" --shard "\$SHARD"$/mu,
  );
  const sanitizers = job("sanitizers");
  assert.match(sanitizers, runsOn("!= 'dev'"));
  assert.match(sanitizers, /^    steps: \*tier-steps$/mu);
  assert.match(
    job("gate"),
    /staging\) test "\$FULL" = success && test "\$SANITIZERS" = success ;;/u,
  );
  const heavy = job("heavy");
  assert.match(heavy, runsOn("== 'master'"));
  assert.match(heavy, /^    steps: \*tier-steps$/mu);
  assert.match(ci, /^  cancel-in-progress: \$\{\{ github\.ref != 'refs\/heads\/master' \}\}$/mu);
});

void test("the gate of a manual run on another branch needs the medium tier's jobs", () => {
  const script = job("gate")
    ?.split("        run: |\n")[1]
    ?.replaceAll(/^ {10}/gmu, "");
  const gate = (environment) =>
    spawnSync("bash", ["-c", script], {
      env: {
        PATH: process.env.PATH,
        RESULTS: "success skipped",
        WINDOWS: "success",
        ...environment,
      },
    }).status;
  assert.equal(gate({ TARGET: "feat/x", FULL: "success" }), 0);
  assert.notEqual(gate({ TARGET: "feat/x", FULL: "skipped" }), 0);
  assert.notEqual(gate({ TARGET: "feat/x", FULL: "success", RESULTS: "success failure" }), 0);
});

void test("no unit suite gates the nightly publication", () => {
  const nightly = readFileSync(join(ROOT, ".github/workflows/nightly.yml"), "utf8");
  const jobs = [...nightly.matchAll(/^  ([\w-]+):\n((?: {4}.*\n|\n| *#.*\n)+)/gmu)];
  const testing = jobs
    .filter(([, , body]) => /run test:unit\b/u.test(body))
    .map(([, name]) => name);
  const needs = nightly.match(/^    needs: \[plan, (.+)\]$/mu)?.[1]?.split(", ");
  assert.ok(testing.length > 0, "the nightly still runs the unit suite");
  assert.ok(needs?.includes("native"));
  assert.deepEqual(
    testing.filter((name) => needs.includes(name)),
    [],
  );
});

const matrix = (name) =>
  [...job(name).matchAll(/^          - \{ tier: (\w+), shard: ([\w-]+), timeout: \d+ \}$/gmu)].map(
    ([, tier, shard]) => ({ tier, shard }),
  );

// The class rules ask the native module what a class can do, and neither job builds one.
void test("every CI job that lints downloads the native build", () => {
  const download =
    /uses: actions\/download-artifact@[^\n]*\n        with:\n          name: native-/u;
  const light = job("light");
  assert.match(light, /^    needs: native$/mu);
  assert.match(light, download);
  const step = job("full")
    .split(/^      - /mu)
    .find((entry) => download.test(entry));
  const shards = JSON.parse(step.match(/fromJSON\('(.+?)'\)/u)[1]);
  const linting = matrix("full").filter(({ shard }) => SHARDS[shard].steps.includes("lint"));
  assert.equal(linting.length, 1);
  for (const { shard } of linting) assert.ok(shards.includes(shard), shard);
});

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

// staging runs the `full` and `sanitizers` matrices; master also runs the `heavy` one.
void test("the CI shards of each branch run every step of its tier exactly once", () => {
  const all = [...matrix("full"), ...matrix("sanitizers"), ...matrix("heavy")];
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

// A build step empties the showcase output, so it must be rebuilt before anything packs it.
void test("the showcase is built between every package build and the closure", () => {
  for (const shard of [undefined, "artifact", "runtime-node", "runtime-bun"]) {
    const ids = shardSteps("heavy", shard).map(({ id }) => id);
    const lastBuild = Math.max(ids.indexOf("build"), ids.indexOf("native-artifact"));
    const showcase = ids.indexOf("showcase-build");
    assert.ok(lastBuild < showcase && showcase < ids.indexOf("package-closure"), String(shard));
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
      ...full.slice(at + 1),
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
  const installer = readFileSync(join(ROOT, "scripts/ci/install-check-tools.sh"), "utf8");
  for (const { tool } of tierSteps("heavy")) {
    if (!tool) continue;
    const variable = `\n${tool.name.slice("cargo-".length)}_version=${tool.version}\n`;
    assert.ok(
      installer.includes(variable) ||
        ci.includes(`${tool.name} --locked --version ${tool.version}`),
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

void test("requires the declared Node evidence cell in standalone CI", () => {
  const full = workflowSection(readFileSync(CI_WORKFLOW, "utf8"), "full", "docs-site");
  assert.match(full, /uses: \.\/\.github\/actions\/setup\n      - name:/u, "default Node version");
  assert.match(
    readFileSync(join(ROOT, ".github/actions/setup/action.yml"), "utf8"),
    /node-version:\n    description: .*\n    default: "22\.22\.1"/u,
  );
  assert.match(full, /pnpm run "check:\$TIER"/u);
});

void test("runs both runtimes' packed consumers in the declared CI job", () => {
  const full = workflowSection(readFileSync(CI_WORKFLOW, "utf8"), "full", "docs-site");
  assert.match(
    full,
    /if: matrix\.shard == 'runtime-bun' \|\| matrix\.shard == 'pty'\n +run: npm install --global bun@1\.3\.\d+\n/u,
  );
  assert.match(full, /- \{ tier: heavy, shard: runtime-bun, /u);
  assert.match(
    full,
    /if: matrix\.shard == 'runtime-deno'\n +run: npm install --global deno@\d+\.\d+\.\d+\n/u,
  );
  const heavy = tierSteps("heavy").map(({ id }) => id);
  assert.ok(heavy.includes("runtime-host-deno"));
  for (const runtime of ["node", "bun"]) {
    for (const consumer of ["host", "slice", "showcase"]) {
      assert.ok(heavy.includes(`runtime-${consumer}-${runtime}`), `${consumer} ${runtime}`);
    }
  }
});

// Publishing requires a tarball for every published cell, so a cell nothing builds blocks a release.
void test("every publish workflow builds each published cell", () => {
  for (const path of PUBLISH_WORKFLOWS) {
    const workflow = readFileSync(path, "utf8");
    for (const cell of PUBLISHED_CELLS) {
      assert.ok(
        workflow.includes(`- { cell: ${cell}, `) || workflow.includes(`name: npm-${cell}\n`),
        `${path}: ${cell}`,
      );
    }
  }
});

// A package that loads can still fail to draw, and a published version cannot be replaced.
void test("every publish workflow draws a frame from each cell it can run", () => {
  for (const path of PUBLISH_WORKFLOWS) {
    const native = workflowSection(readFileSync(path, "utf8"), "native", "publish");
    const draws = (condition, command) =>
      native.includes(`        if: ${condition}\n        run: ${command}\n`);
    assert.ok(draws("matrix.cell != 'linux-x64-musl'", "node scripts/release/dry-run.mjs"), path);
    assert.ok(
      draws("matrix.cell == 'linux-x64-musl'", "bash scripts/release/container-frame.sh musl"),
      path,
    );
    assert.match(native, /^  windows:[\s\S]*run: node scripts\/release\/dry-run\.mjs$/mu, path);
  }
});

void test("the nightly starts again later the same day", () => {
  const nightly = readFileSync(join(ROOT, ".github/workflows/nightly.yml"), "utf8");
  const hours = [...nightly.matchAll(/^    - cron: "0 (\d+) \* \* \*"$/gmu)].map(([, hour]) =>
    Number(hour),
  );
  // Later than a whole run takes, and the same UTC day: the version carries the date.
  assert.ok(hours.length === 2 && hours[1] - hours[0] >= 4, String(hours));
});

void test("builds every required release cell before publishing downloaded packages", () => {
  const config = readJson(NATIVE_CONFIG);
  assert.deepEqual(config.requiredReleaseCells, ["linux-x64-gnu"]);
  for (const path of PUBLISH_WORKFLOWS) {
    const workflow = readFileSync(path, "utf8");
    const native = workflowSection(workflow, "native", "publish");
    for (const cell of config.requiredReleaseCells) {
      assert.ok(native.includes(`- { cell: ${cell}, `), `${path}: ${cell}`);
    }
    assert.match(native, /name: npm-\$\{\{ matrix\.cell \}\}[\s\S]*?if-no-files-found: error/u);
    const publish = workflowSection(
      workflow,
      "publish",
      path.endsWith("release.yml") ? "release" : undefined,
    );
    assert.match(publish, /pattern: npm-\*\n +path: dist\/npm\n +merge-multiple: true/u);
    assert.doesNotMatch(workflowRunCommands(publish).join("\n"), /pnpm run build(?!:typescript)/u);
  }
});

void test("builds release natives reproducibly without inherited Cargo variables", () => {
  const [release] = PUBLISH_WORKFLOWS;
  const native = workflowSection(readFileSync(release, "utf8"), "native", "publish");
  assert.match(
    native,
    /SOURCE_DATE_EPOCH: "0"\n +SYTUI_NATIVE_VERIFY_REPRODUCIBLE: "1"\n +run: bash scripts\/ci\/hermetic\.sh pnpm run build\n/u,
  );
  const scrubbed = execFileSync(
    "bash",
    [
      join(ROOT, "scripts/ci/hermetic.sh"),
      "sh",
      "-c",
      'printf \'%s\\n\' "${CARGO_INCREMENTAL+x}" "${CARGO_TERM_COLOR+x}" "$SOURCE_DATE_EPOCH"',
    ],
    {
      env: { ...process.env, CARGO_INCREMENTAL: "", CARGO_TERM_COLOR: "", SOURCE_DATE_EPOCH: "0" },
      encoding: "utf8",
    },
  );
  assert.equal(scrubbed, "\n\n0\n");
});

void test("never persists checkout credentials in a workflow", () => {
  const directory = join(ROOT, ".github/workflows");
  for (const file of readdirSync(directory)) {
    const source = readFileSync(join(directory, file), "utf8");
    const checkouts = source.match(/uses: actions\/checkout@/gu)?.length ?? 0;
    assert.ok(checkouts > 0, file);
    assert.equal(source.match(/persist-credentials: false/gu)?.length, checkouts, file);
  }
});

function workflowSection(workflow, name, nextJob) {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  assert.notEqual(start, -1, `${name} job is missing`);
  const end =
    nextJob === undefined ? workflow.length : workflow.indexOf(`\n  ${nextJob}:\n`, start);
  assert.notEqual(end, -1, `${nextJob} job is missing after ${name}`);
  return workflow.slice(start, end);
}

function workflowRunCommands(section) {
  const lines = section.split(/\r?\n/u);
  const commands = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const match = line.match(/^(\s+)run:\s*(.*?)\s*$/u);
    if (match === null) continue;
    const indentation = match[1].length;
    const value = match[2];
    if (!/^[>|][+-]?\d?$/u.test(value)) {
      commands.push(value);
      continue;
    }
    const block = [];
    while (index + 1 < lines.length) {
      const next = lines[index + 1];
      if (next.trim() !== "" && next.match(/^\s*/u)[0].length <= indentation) break;
      index += 1;
      block.push(next);
    }
    commands.push(block.join("\n"));
  }
  return commands;
}

void test("the nightly loop counts each failed test and a run that never reported", () => {
  const tap =
    "# Subtest: a\n    not ok 1 - storm on kitty # duration\nnot ok 2 - outer\nok 3 - fine\n";
  assert.deepEqual(failedTests(tap, 1), ["storm on kitty", "outer"]);
  assert.deepEqual(failedTests("ok 1 - fine\n", null), ["(the file did not finish)"]);
  assert.deepEqual(failedTests("ok 1 - fine\n# pass 1\n# skipped 0\n", 0), []);
  assert.deepEqual(failedTests("ok 1 - a # SKIP\n# pass 0\n# skipped 1\n", 0), ["(no test ran)"]);
  assert.match(failureTable(new Map([["f: storm", 3]]), 20), /\| f: storm \| 3 of 20 \|/u);
});
