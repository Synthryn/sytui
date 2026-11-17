#!/usr/bin/env node

// The three gate tiers: `npm run check:light` (dev), `check:medium` (staging), `check:heavy`
// (master). Each tier runs its own steps after every step of the tier below, so a person can run
// exactly what CI runs for a branch. Steps stop at the first failure unless `--keep-going`.
//
//   node scripts/check/check-tiers.mjs <light|medium|heavy> [--list] [--keep-going]
//
// `covers` is text that must appear in the `check:serial` script or `ci.yml`, which is how
// scripts/check/check-tiers.test.mjs proves a step is really part of the CI tier it claims.
// An `advisory` step is reported but never fails its tier; each one names the task that removes it.
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const npm = (...args) => ["npm", "run", ...args];
const step = (id, argv, covers, extra = {}) => ({ id, argv, covers, ...extra });

export const TIER_NAMES = Object.freeze(["light", "medium", "heavy"]);

const OWN_STEPS = {
  // dev: proves the code runs and typechecks, in minutes.
  light: [
    step(
      "tier-contract",
      ["node", "--test", "scripts/ci/ci-tier.test.mjs", "scripts/check/check-tiers.test.mjs"],
      "npm run check:light",
    ),
    step("dependencies", npm("check:dependencies"), "npm run check:dependencies"),
    step("artifacts", npm("artifacts:check", "--workspace=sytui"), "npm run protocol:check"),
    step("wire", npm("wire:check", "--workspace=sytui"), "npm run protocol:check"),
    step("semantic", npm("semantic:check", "--workspace=sytui"), "npm run protocol:check"),
    // The tests and fixtures typecheck against the built package output.
    step("build-typescript", npm("build:typescript"), "npm run build:typescript"),
    step("typecheck", npm("typecheck"), "npm run typecheck"),
    step(
      "rust-static",
      ["node", "scripts/check/check-rust.mjs", "--static"],
      "ci-stage-receipt.mjs rust",
    ),
    step("lint", npm("lint"), "npm run lint"),
    step("format", npm("format:check"), "npm run format:check"),
    step("rust-lines", npm("check:rust-lines"), "npm run check:rust-lines"),
    step("suppressions", npm("check:suppressions"), "npm run check:suppressions"),
    step("todo-markers", npm("check:todo-markers"), "npm run check:todo-markers"),
    step("unit-fast", npm("test:release"), "npm run check:light"),
  ],
  // staging: everything that needs a build, the full unit suites and the pseudo-terminal suites.
  medium: [
    step("knip", npm("knip"), "npm run knip"),
    step("lint-tests", npm("lint:tests"), "npm run lint:tests"),
    step(
      "native-authoring-data",
      npm("native:authoring-data:check"),
      "npm run native:authoring-data:check",
    ),
    step(
      "tailwind-order",
      npm("tailwind:property-order:check"),
      "npm run tailwind:property-order:check",
    ),
    step(
      "tailwind-order-validate",
      npm("tailwind:property-order:validate"),
      "npm run tailwind:property-order:validate",
    ),
    step("tailwind-support", npm("tailwind:support:check"), "npm run tailwind:support:check"),
    step("docs-examples", npm("docs:examples:check"), "npm run docs:examples:check"),
    step("docs-reference", npm("docs:reference:check"), "npm run docs:reference:check"),
    step("spec-hashes", npm("spec:hashes"), "npm run spec:hashes"),
    step("build", npm("build"), "npm run build"),
    step(
      "rust-tests",
      ["node", "scripts/check/check-rust.mjs", "--tests"],
      "ci-stage-receipt.mjs rust",
    ),
    step("unit-tests", npm("test:prepared:unit"), "npm run test:prepared"),
    step("pack", npm("pack"), "npm run pack"),
    step("pty", npm("test:prepared:pty"), "ci-check-unprivileged.mjs pty"),
    step(
      "unicode-contract",
      [
        "npm",
        "exec",
        "--workspace=sytui",
        "--",
        "vitest",
        "run",
        "--config",
        "vitest.config.ts",
        "--project",
        "controllers",
        "test/controllers/unicode-grapheme-contract.test.ts",
      ],
      "unicode-grapheme-contract",
    ),
    step("perf", npm("check:perf"), "npm run check:perf"),
    // Clippy pedantic is reported until R-31 settles the lint set; then it joins `rust-static`.
    step("rust-pedantic", npm("check:rust:pedantic"), "ci-stage-receipt.mjs rust", {
      advisory: true,
    }),
  ],
  // master: reproducible native artifacts, both runtimes, sanitizer and dependency audits.
  heavy: [
    step("native-artifact", npm("build"), "SYTUI_NATIVE_VERIFY_REPRODUCIBLE", {
      env: { SYTUI_NATIVE_VERIFY_REPRODUCIBLE: "1", SOURCE_DATE_EPOCH: "0" },
    }),
    step(
      "package-closure",
      npm("pack:closure", "--", "dist/packaged-closure"),
      "npm run pack:closure",
    ),
    ...["node", "bun"].flatMap((runtime) => [
      step(
        `runtime-host-${runtime}`,
        ["npm", "--prefix", "packages/sytui", "run", `runtime:smoke:${runtime}`],
        "runtime:smoke:${{ matrix.runtime }}",
      ),
      step(
        `runtime-slice-${runtime}`,
        ["npm", "--prefix", "packages/sytui", "run", `runtime:smoke:packed-slice:${runtime}`],
        "runtime:smoke:packed-slice:${{ matrix.runtime }}",
      ),
      step(
        `runtime-showcase-${runtime}`,
        ["npm", "--prefix", "showcase", "run", `pack:install:${runtime}`],
        "pack:install:${{ matrix.runtime }}",
      ),
    ]),
    // The ASan corpus does not fit the CI runner's memory yet, so CI marks the job
    // `continue-on-error`; it stays advisory here for the same reason.
    step(
      "rust-sanitizer",
      [
        "node",
        "scripts/build/cargo-dev.mjs",
        "+nightly-2026-09-21",
        "test",
        "--profile",
        "asan",
        "--jobs",
        "1",
        "--workspace",
        "--exclude",
        "sytui-napi",
        "--all-features",
        "--locked",
        "--target",
        "x86_64-unknown-linux-gnu",
        "-Zbuild-std",
      ],
      "cargo-dev.mjs +nightly-2026-09-21 test",
      {
        advisory: true,
        env: {
          ASAN_OPTIONS: "detect_leaks=1:halt_on_error=1:abort_on_error=1",
          RUSTFLAGS:
            "-Zsanitizer=address -Zunstable-options --jobs-backend=1 -Zfewer-names=yes -Cllvm-args=-asan-instrumentation-with-call-threshold=0",
          RUSTDOCFLAGS:
            "-Zsanitizer=address -Cllvm-args=-asan-instrumentation-with-call-threshold=0",
        },
      },
    ),
    step("docs-build", npm("docs:build"), "npm run docs:build"),
    step("audit-npm", npm("audit:npm"), "npm run audit:npm"),
    step("audit-cargo", npm("audit:cargo"), "npm run audit:cargo"),
  ],
};

/** Work wired into a tier once its prerequisite lands; listed by `--list`, never silently skipped. */
export const PENDING = Object.freeze([
  { tier: "medium", id: "cargo-deny", until: "R-29" },
  { tier: "medium", id: "cargo-machete", until: "R-29" },
]);

export function tierSteps(tier) {
  const index = TIER_NAMES.indexOf(tier);
  if (index === -1) throw new Error(`unknown tier: ${tier}`);
  return TIER_NAMES.slice(0, index + 1).flatMap((name) =>
    OWN_STEPS[name].map((entry) => ({ ...entry, tier: name })),
  );
}

export function runTier(
  tier,
  {
    root = ROOT,
    spawn = spawnSync,
    env = process.env,
    keepGoing = false,
    log = console.log,
    now = performance.now.bind(performance),
  } = {},
) {
  const results = [];
  for (const entry of tierSteps(tier)) {
    const [command, ...args] = entry.argv;
    const started = now();
    const result = spawn(command, args, {
      cwd: root,
      env: { ...env, ...entry.env },
      stdio: "inherit",
    });
    const seconds = (now() - started) / 1000;
    const ok = result.error === undefined && result.status === 0;
    results.push({
      id: entry.id,
      tier: entry.tier,
      ok,
      advisory: entry.advisory === true,
      seconds,
    });
    if (ok) continue;
    if (entry.advisory === true) {
      log(`check:${tier}: ${entry.id} failed (advisory, not blocking)`);
    } else {
      log(`check:${tier}: ${entry.id} failed`);
      if (!keepGoing) break;
    }
  }
  const table = results.map(
    ({ id, ok, seconds, advisory }) =>
      `${ok ? "ok  " : advisory ? "warn" : "FAIL"} ${seconds.toFixed(1).padStart(7)}s  ${id}`,
  );
  log(`check:${tier}\n${table.join("\n")}`);
  const total = results.reduce((sum, { seconds }) => sum + seconds, 0);
  log(`check:${tier}: ${total.toFixed(1)}s total`);
  const failed = results.some(({ ok, advisory }) => !ok && !advisory);
  return { status: failed ? 1 : 0, results };
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [tier, ...flags] = process.argv.slice(2);
  try {
    if (flags.includes("--list")) {
      for (const entry of tierSteps(tier)) {
        console.log(`${entry.tier}\t${entry.id}${entry.advisory ? "\t(advisory)" : ""}`);
      }
      for (const entry of PENDING)
        console.log(`${entry.tier}\t${entry.id}\tpending until ${entry.until}`);
    } else {
      process.exitCode = runTier(tier, { keepGoing: flags.includes("--keep-going") }).status;
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
