#!/usr/bin/env node

// The gate tiers: `check:light` (dev), `check:medium` (staging), `check:heavy` (master). Each runs
// the tiers below it first, so a person can run exactly what CI runs for a branch.
//
//
//   node scripts/check/check-tiers.mjs <light|medium|heavy> [--shard <name>] [--list] [--keep-going]
//
// `--shard` runs one of the parallel CI jobs' parts of a tier (see SHARDS).

import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const pnpm = (...args) => ["pnpm", "run", ...args];
const step = (id, argv, extra = {}) => ({ id, argv, ...extra });
// The versions CI installs (.github/workflows/ci.yml).
const cargoTool = (name, version) => ({ tool: { name, version } });

export const TIER_NAMES = Object.freeze(["light", "medium", "heavy"]);

// The workspace as `cargo test` selects it, and the same corpus cut into shards.
const ASAN_WORKSPACE = ["--workspace"];
const sanitizerArgv = (targets, jobs = "1") => [
  "node",
  "scripts/build/cargo-dev.mjs",
  "+nightly-2026-09-21",
  "test",
  "--profile",
  "asan",
  "--jobs",
  jobs,
  ...targets,
  "--all-features",
  "--locked",
  "--target",
  "x86_64-unknown-linux-gnu",
  "-Zbuild-std",
];

const OWN_STEPS = {
  light: [
    step("tier-contract", ["node", "--test", "scripts/check/check-tiers.test.mjs"]),
    step("version", pnpm("version:check")),
    step("dependencies", pnpm("check:dependencies")),
    step("artifacts", ["pnpm", "--filter=@synthryn/sytui", "run", "artifacts:check"]),
    step("wire", ["pnpm", "--filter=@synthryn/sytui", "run", "wire:check"]),
    step("semantic", ["pnpm", "--filter=@synthryn/sytui", "run", "semantic:check"]),
    step("style-source", ["pnpm", "--filter=@synthryn/sytui", "run", "style-source:check"]),
    // The tests and fixtures typecheck against the built package output.
    step("build-typescript", pnpm("build:typescript")),
    step("typecheck", pnpm("typecheck")),
    step("api-report", pnpm("api:check")),
    step("rust-static", ["node", "scripts/check/check-rust.mjs", "--static"]),
    step("lint", pnpm("lint")),
    step("format", pnpm("format:check")),
    step("rust-lines", pnpm("check:rust-lines")),
    step("suppressions", pnpm("check:suppressions")),
    step("todo-markers", pnpm("check:todo-markers")),
    step("comments", pnpm("check:comments")),
    step("rust-docs", pnpm("check:rust-docs")),
    step("unit-fast", pnpm("test:release")),
  ],
  medium: [
    step("knip", pnpm("knip")),
    step("lint-tests", pnpm("lint:tests")),
    step("cargo-deny", pnpm("check:deny"), cargoTool("cargo-deny", "0.21.0")),
    step("cargo-machete", pnpm("check:machete"), cargoTool("cargo-machete", "0.9.1")),
    step("native-authoring-data", pnpm("native:authoring-data:check")),
    step("tailwind-order", pnpm("tailwind:property-order:check")),
    step("tailwind-order-validate", pnpm("tailwind:property-order:validate")),
    step("tailwind-support", pnpm("tailwind:support:check")),
    step("docs-examples", pnpm("docs:examples:check")),
    step("docs-reference", pnpm("docs:reference:check")),
    step("spec-hashes", pnpm("spec:hashes")),
    step("cross-targets", ["node", "scripts/check/check-targets.mjs"]),
    step("build", pnpm("build")),
    step("rust-tests", ["node", "scripts/check/check-rust.mjs", "--tests"]),
    step("protocol", ["pnpm", "--filter=@synthryn/sytui", "run", "protocol:check"]),
    step("unit-slow", pnpm("test:release:slow")),
    step("unit-tests", pnpm("test:prepared:unit")),
    step("native-test-helper", [
      "node",
      "scripts/check/run-each-script.mjs",
      "packages/sytui#build:native-test",
      "packages/sytui#test:native-helper:node",
    ]),
    step("pack", pnpm("pack")),
    // What a person installs: packed, installed without a registry, and run in a terminal.
    ...["node", "bun"].map((runtime) =>
      step(`packed-install-${runtime}`, [
        "pnpm",
        "--filter=@synthryn/sytui",
        "run",
        `pack:install:${runtime}`,
      ]),
    ),
    step("runtime-smokes", [
      "node",
      "scripts/check/run-each-script.mjs",
      "packages/sytui#runtime:smoke:slice:node",
      "packages/sytui#runtime:smoke:slice:bun",
      "showcase#smoke",
      "showcase#smoke:bun",
    ]),
    step("pty", pnpm("test:prepared:pty")),
    step("unicode-contract", [
      "pnpm",
      "--filter=@synthryn/sytui",
      "exec",
      "vitest",
      "run",
      "--config",
      "vitest.config.ts",
      "--project",
      "controllers",
      "test/controllers/unicode-grapheme-contract.test.ts",
    ]),
    // Last, so that a slower key or a count that rose never keeps the terminal tests from running.
    step("key-to-screen", [
      "node",
      "scripts/bench/check-budgets.mjs",
      "--only",
      "counter-cell,counter-tab",
      "--skip-frame-bench",
    ]),
    step("counts", pnpm("check:counts")),
  ],
  heavy: [
    step("native-artifact", pnpm("build"), {
      env: { SYTUI_NATIVE_VERIFY_REPRODUCIBLE: "1", SOURCE_DATE_EPOCH: "0" },
    }),
    step("native-size", ["node", "scripts/check/native-size.mjs"]),
    // Every package build empties the showcase output, and the closure packs the showcase as built.
    step("showcase-build", ["pnpm", "--dir", "showcase", "run", "build"]),
    step("package-closure", pnpm("pack:closure", "dist/packaged-closure")),
    step("clean-consumer", pnpm("check:clean-consumer")),
    ...["node", "bun"].flatMap((runtime) => [
      step(`runtime-host-${runtime}`, [
        "pnpm",
        "--dir",
        "packages/sytui",
        "run",
        `runtime:smoke:${runtime}`,
      ]),
      step(`runtime-slice-${runtime}`, [
        "pnpm",
        "--dir",
        "packages/sytui",
        "run",
        `runtime:smoke:packed-slice:${runtime}`,
      ]),
      step(`runtime-showcase-${runtime}`, [
        "pnpm",
        "--dir",
        "showcase",
        "run",
        `pack:install:${runtime}`,
      ]),
    ]),
    step("runtime-host-deno", ["pnpm", "--dir", "packages/sytui", "run", "runtime:smoke:deno"]),
    step("rust-sanitizer", sanitizerArgv(ASAN_WORKSPACE), {
      env: {
        ASAN_OPTIONS: "detect_leaks=1:halt_on_error=1:abort_on_error=1",
        RUSTFLAGS:
          "-Zsanitizer=address -Zunstable-options --jobs-backend=1 -Zfewer-names=yes -Cllvm-args=-asan-instrumentation-with-call-threshold=0",
        RUSTDOCFLAGS: "-Zsanitizer=address -Cllvm-args=-asan-instrumentation-with-call-threshold=0",
      },
    }),
    step(
      "rust-tsan",
      sanitizerArgv(
        ["sytui-native-session", "sytui-terminal", "sytui-frontend", "sytui-napi"].flatMap(
          (name) => ["-p", name],
        ),
        "2",
      ),
      {
        env: {
          TSAN_OPTIONS: "halt_on_error=1",
          RUSTFLAGS: "-Zsanitizer=thread",
          RUSTDOCFLAGS: "-Zsanitizer=thread",
        },
      },
    ),
    step("rust-miri", ["bash", "scripts/check/miri.sh"]),
    step("node-memcheck", ["bash", "scripts/check/memcheck-node.sh"]),
    step("instructions", ["node", "scripts/bench/check-instructions.mjs"]),
    step("memory", ["node", "scripts/bench/memory/run.mjs"]),
    step("docs-build", pnpm("docs:build")),
    step("audit-npm", pnpm("audit:npm")),
    step("audit-cargo", pnpm("audit:cargo"), cargoTool("cargo-audit", "0.23.0")),
  ],
};

export function tierSteps(tier) {
  const index = TIER_NAMES.indexOf(tier);
  if (index === -1) throw new Error(`unknown tier: ${tier}`);
  return TIER_NAMES.slice(0, index + 1).flatMap((name) =>
    OWN_STEPS[name].map((entry) => ({ ...entry, tier: name })),
  );
}

const runtimeShard = (runtime) => ({
  needs: ["build", "showcase-build", "package-closure"],
  steps: [`runtime-host-${runtime}`, `runtime-slice-${runtime}`, `runtime-showcase-${runtime}`],
});
const asanShard = (...targets) => ({ steps: ["rust-sanitizer"], targets });

// CI runs a tier as parallel jobs. Every step belongs to one shard (the sanitizer is split by
// cargo target); `needs` names steps of other shards whose outputs a fresh job must make first.
export const SHARDS = Object.freeze({
  checks: {
    steps: [
      ...OWN_STEPS.light.map(({ id }) => id),
      "knip",
      "lint-tests",
      "cargo-deny",
      "cargo-machete",
      "native-authoring-data",
      "tailwind-order",
      "tailwind-order-validate",
      "tailwind-support",
      "docs-examples",
      "docs-reference",
      "spec-hashes",
    ],
  },
  rust: { steps: ["rust-tests", "protocol"] },
  targets: { steps: ["cross-targets"] },
  unit: { needs: ["build"], steps: ["unit-slow", "unit-tests", "native-test-helper"] },
  pty: {
    steps: [
      "build",
      "pack",
      "packed-install-node",
      "packed-install-bun",
      "runtime-smokes",
      "pty",
      "unicode-contract",
      "key-to-screen",
      "counts",
    ],
  },
  "asan-integration-a-l": asanShard(...ASAN_WORKSPACE, "--test", "[a-l]*"),
  "asan-integration-m-z": asanShard(...ASAN_WORKSPACE, "--test", "[!a-l]*"),
  "asan-engine-units": asanShard(
    "-p",
    "sytui-engine*",
    "-p",
    "sytui-terminal",
    "--lib",
    "--bins",
    "--examples",
  ),
  "asan-other-units": asanShard(
    ...ASAN_WORKSPACE,
    "--exclude",
    "sytui-engine*",
    "--exclude",
    "sytui-terminal",
    "--lib",
    "--bins",
    "--examples",
  ),
  "asan-doc-tests": asanShard(...ASAN_WORKSPACE, "--doc"),
  tsan: { steps: ["rust-tsan"] },
  miri: { steps: ["rust-miri"] },
  memcheck: {
    needs: ["build", "showcase-build"],
    steps: ["node-memcheck", "memory", "instructions"],
  },
  artifact: {
    steps: [
      "native-artifact",
      "native-size",
      "showcase-build",
      "package-closure",
      "clean-consumer",
    ],
  },
  "runtime-node": runtimeShard("node"),
  "runtime-bun": runtimeShard("bun"),
  "runtime-deno": { needs: ["build"], steps: ["runtime-host-deno"] },
  "docs-audit": { steps: ["docs-build", "audit-npm", "audit-cargo"] },
});

/** The tier's steps, or those one shard runs, in tier order. */
export function shardSteps(tier, shard) {
  const steps = tierSteps(tier);
  if (shard === undefined) return steps;
  if (!Object.hasOwn(SHARDS, shard)) throw new Error(`unknown shard: ${shard}`);
  const { needs = [], steps: own, targets } = SHARDS[shard];
  if (!own.every((id) => steps.some((entry) => entry.id === id))) {
    throw new Error(`shard ${shard} is not part of tier ${tier}`);
  }
  const wanted = new Set([...needs, ...own]);
  return steps
    .filter(({ id }) => wanted.has(id))
    .map((entry) =>
      targets && entry.id === "rust-sanitizer" ? { ...entry, argv: sanitizerArgv(targets) } : entry,
    );
}

const cargoHas = ({ name }) =>
  spawnSync("cargo", [name.slice("cargo-".length), "--version"], { stdio: "ignore" }).status === 0;

export function runTier(
  tier,
  {
    shard,
    root = ROOT,
    spawn = spawnSync,
    env = process.env,
    keepGoing = false,
    log = console.log,
    now = performance.now.bind(performance),
    installed = cargoHas,
  } = {},
) {
  const results = [];
  const steps = shardSteps(tier, shard);
  // A missing tool would otherwise fail its step only after the builds ahead of it.
  const missing = steps.flatMap(({ tool }) => (tool && !installed(tool) ? [tool] : []));
  if (missing.length > 0) {
    for (const { name, version } of missing) {
      log(
        `check:${tier} needs ${name} ${version}: cargo install ${name} --locked --version ${version}`,
      );
    }
    return { status: 1, results };
  }
  for (const entry of steps) {
    const [command, ...args] = entry.argv;
    const started = now();
    const result = spawn(command, args, {
      cwd: root,
      env: { ...env, ...entry.env },
      stdio: "inherit",
    });
    const seconds = (now() - started) / 1000;
    const ok = result.error === undefined && result.status === 0;
    results.push({ id: entry.id, tier: entry.tier, ok, seconds });
    if (ok) continue;
    log(`check:${tier}: ${entry.id} failed`);
    if (!keepGoing) break;
  }
  const table = results.map(
    ({ id, ok, seconds }) => `${ok ? "ok  " : "FAIL"} ${seconds.toFixed(1).padStart(7)}s  ${id}`,
  );
  log(`check:${tier}\n${table.join("\n")}`);
  const total = results.reduce((sum, { seconds }) => sum + seconds, 0);
  log(`check:${tier}: ${total.toFixed(1)}s total`);
  const failed = results.some(({ ok }) => !ok);
  return { status: failed ? 1 : 0, results };
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [tier, ...flags] = process.argv.slice(2);
  try {
    let shard;
    let list = false;
    let keepGoing = false;
    for (let index = 0; index < flags.length; index += 1) {
      if (flags[index] === "--list") list = true;
      else if (flags[index] === "--keep-going") keepGoing = true;
      else if (flags[index] === "--shard") shard = flags[++index] ?? "";
      else throw new Error(`unknown argument: ${flags[index]}`);
    }
    if (list) {
      for (const entry of shardSteps(tier, shard)) {
        console.log(`${entry.tier}\t${entry.id}`);
      }
    } else {
      process.exitCode = runTier(tier, { shard, keepGoing }).status;
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
