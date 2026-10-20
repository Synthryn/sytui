#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, realpathSync, statSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  safePath,
  statusPaths,
  diffPaths,
  documentationPath,
  importingTests,
  runBounded,
  selectTests,
  setupFileOwners,
  sourceFiles,
} from "./affected-tests.mjs";

const testPath = (path) => /^(?:packages\/[^/]+\/test|test)\/.*\.test\.tsx?$/u.test(path);
const scriptTestPath = (path) => /^scripts\/[^/]+\.test\.mjs$/u.test(path);
const sourcePath = (path) =>
  /^packages\/[^/]+\/src\/.*\.tsx?$/u.test(path) &&
  !/(?:^|\/)(?:fixtures?|assets?)(?:\/|$)/u.test(path);
const testHelperPath = (path) =>
  /^packages\/[^/]+\/test\/.*\.(?:ts|tsx|js|mjs|cjs)$/u.test(path) &&
  !/\.(?:test|spec)\.[^.]+$/u.test(path) &&
  !/(?:^|\/)(?:fixtures?|assets?)(?:\/|$)/u.test(path);
const owner = (path) => path.split("/").slice(0, 2).join("/");
const compareStrings = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

function makeCommand(root, args, kind, extra = {}) {
  return { command: process.execPath, args, cwd: root, kind, ...extra };
}

function preparedOutputCommand(root, kind) {
  return makeCommand(
    root,
    [
      "--input-type=module",
      "-e",
      `import {assertPreparedOutputs} from ${JSON.stringify(pathToFileURL(join(root, "scripts/prepared-output.mjs")).href)}; assertPreparedOutputs(${JSON.stringify(root)});`,
    ],
    kind,
  );
}

function selectChangedHelpers(root, paths) {
  const files = sourceFiles(root, ["packages", "examples", "test"]);
  const configs = files.filter((path) => path.endsWith("/vitest.config.ts"));
  const result = importingTests(root, paths, files);
  const setupOwners = setupFileOwners(root, result.reachableFiles, configs);
  const selected = new Set(result.files);
  const affectedOwners = new Set([
    ...paths.map(owner),
    ...result.reachableFiles.map(owner),
    ...setupOwners,
  ]);
  for (const setupOwner of setupOwners)
    for (const file of files) if (owner(file) === setupOwner && testPath(file)) selected.add(file);
  const unrepresented = files.filter(
    (path) =>
      (path.startsWith("test/") || affectedOwners.has(owner(path))) &&
      /\.(?:test|spec)\.(?:mjs|cjs|js)$/u.test(path),
  );
  const reasons = [...result.reasons];
  if (setupOwners.length)
    reasons.push(
      `Vitest setupFiles changes require package-wide coordinator qualification: ${setupOwners.join(", ")}`,
    );
  if (unrepresented.length)
    reasons.push(
      `Affected Node/JavaScript tests outside proven Vitest selection require coordinator qualification: ${unrepresented.join(", ")}`,
    );
  if (!selected.size)
    reasons.push("No tests import the changed helper; behavior qualification is unavailable.");
  return {
    ...result,
    files: [...selected].toSorted(compareStrings),
    broaderQualificationRequired:
      result.broaderQualificationRequired ||
      setupOwners.length > 0 ||
      unrepresented.length > 0 ||
      selected.size === 0,
    reasons,
  };
}

function groupSelectedTests(paths) {
  const groups = new Map();
  for (const path of paths) {
    const directory = path.startsWith("test/") ? "." : path.split("/").slice(0, 2).join("/");
    const files = groups.get(directory);
    if (files) files.push(path);
    else groups.set(directory, [path]);
  }
  return [...groups].toSorted(([left], [right]) => compareStrings(left, right));
}

export function affectedPlan(root, changed) {
  const preparationStarted = Date.now();
  root = realpathSync(root);
  const paths = [...new Set(changed.map((path) => safePath(root, path)))].toSorted(compareStrings);
  const reasons = [];
  const commands = [];
  const existing = paths.filter(
    (path) => existsSync(join(root, path)) && statSync(join(root, path)).isFile(),
  );
  const unsupported = paths.filter(
    (path) =>
      /(?:^|\/)(?:fixtures?|assets?)(?:\/|$)/u.test(path) ||
      (!documentationPath(path) &&
        !testPath(path) &&
        !testHelperPath(path) &&
        !scriptTestPath(path) &&
        !sourcePath(path)),
  );
  const missing = paths.filter((path) => !existing.includes(path));
  let broad = unsupported.length > 0 || missing.length > 0;
  if (broad)
    reasons.push(
      `Coordinator qualification required for unknown/shared/configuration/native/asset or deleted paths: ${[...new Set([...unsupported, ...missing])].join(", ")}`,
    );
  let selected = existing.filter(testPath);
  if (paths.some(testHelperPath) && !broad) {
    try {
      const result = selectChangedHelpers(root, paths);
      selected = result.files;
      broad = result.broaderQualificationRequired;
      reasons.push(...result.reasons);
    } catch (error) {
      broad = true;
      reasons.push(`Static helper import selection unavailable: ${error.message}`);
    }
  }
  if (paths.some(sourcePath) && !broad) {
    try {
      const files = sourceFiles(root, ["packages", "examples", "test"]);
      const configs = [
        ...new Set([
          ...(existsSync(join(root, "vitest.config.ts")) ? ["vitest.config.ts"] : []),
          ...files.filter((path) => path.endsWith("/vitest.config.ts")),
        ]),
      ].toSorted(compareStrings);
      const affectedOwners = new Set(paths.map(owner));
      const manifests = [];
      for (const parent of ["packages", "examples"])
        if (existsSync(join(root, parent)))
          for (const entry of readdirSync(join(root, parent))) {
            const directory = `${parent}/${entry}`;
            if (existsSync(join(root, directory, "package.json")))
              manifests.push({
                directory,
                data: JSON.parse(readFileSync(join(root, directory, "package.json"), "utf8")),
              });
          }
      let added = true;
      while (added) {
        added = false;
        const names = new Set(
          manifests
            .filter((item) => affectedOwners.has(item.directory))
            .map((item) => item.data.name),
        );
        for (const item of manifests)
          if (
            !affectedOwners.has(item.directory) &&
            Object.keys({
              ...item.data.dependencies,
              ...item.data.devDependencies,
              ...item.data.peerDependencies,
              ...item.data.optionalDependencies,
            }).some((name) => names.has(name))
          ) {
            affectedOwners.add(item.directory);
            added = true;
          }
      }
      const result = selectTests(
        root,
        configs,
        paths,
        files.filter(
          (path) =>
            path.startsWith("test/") ||
            (affectedOwners.has(owner(path)) &&
              /^(?:packages|examples)\/[^/]+\/(?:src|test)\//u.test(path)),
        ),
      );
      selected = result.files;
      broad = result.broaderQualificationRequired;
      reasons.push(...result.reasons);
      for (const path of selected) affectedOwners.add(owner(path));
      const unrepresented = files.filter(
        (path) =>
          (path.startsWith("test/") || affectedOwners.has(owner(path))) &&
          /\.(?:test|spec)\.(?:mjs|cjs|js)$/u.test(path),
      );
      if (unrepresented.length) {
        broad = true;
        reasons.push(
          `Affected Node/JavaScript tests outside proven Vitest selection require coordinator qualification: ${unrepresented.join(", ")}`,
        );
      }
      if (!selected.length) {
        broad = true;
        reasons.push("No related tests selected; behavior qualification is unavailable.");
      }
    } catch (error) {
      broad = true;
      reasons.push(`Related-test resolution unavailable: ${error.message}`);
    }
  }
  if (selected.some((path) => !testPath(path) || !existsSync(join(root, path)))) {
    broad = true;
    reasons.push("Unsupported related test extension/root or deleted test.");
  }
  const createCommand = (args, kind, extra = {}) => makeCommand(root, args, kind, extra);
  const lint = existing.filter((path) => /\.(?:[cm]?js|jsx|ts|tsx)$/u.test(path));
  const format = existing.filter((path) =>
    /\.(?:[cm]?js|jsx|ts|tsx|json|jsonc|md|yaml|yml|toml)$/u.test(path),
  );
  if (lint.length)
    commands.push(
      createCommand(
        [
          join(root, "node_modules/oxlint/bin/oxlint"),
          "--type-aware",
          "--deny-warnings",
          ...lint.map((p) => join(root, p)),
        ],
        "lint",
      ),
    );
  if (format.length)
    commands.push(
      createCommand(
        [
          join(root, "node_modules/oxfmt/bin/oxfmt"),
          "--check",
          ...format.map((p) => join(root, p)),
        ],
        "format",
      ),
    );
  const projects = new Set();
  if (paths.some(sourcePath) || broad) {
    projects.add("tsconfig.json");
    if (existsSync(join(root, "packages/sytui-react/tsconfig.json")))
      projects.add("packages/sytui-react/tsconfig.json");
    reasons.push(
      "Root and React check projects conservatively cover cross-package imports, aliases and references.",
    );
  } else
    for (const path of selected) {
      const directory = path.startsWith("test/") ? "." : path.split("/").slice(0, 2).join("/");
      const config = `${directory}/tsconfig.json`;
      projects.add(existsSync(join(root, config)) ? config : "tsconfig.json");
    }
  for (const project of [...projects].toSorted(compareStrings))
    commands.push(
      createCommand(
        [join(root, "node_modules/typescript/bin/tsc"), "-p", project, "--noEmit"],
        "typecheck",
      ),
    );
  if (selected.length || existing.some(scriptTestPath))
    commands.push(preparedOutputCommand(root, "prepared-output-check"));
  for (const [directory, files] of groupSelectedTests(selected)) {
    if (!existsSync(join(root, directory, "vitest.config.ts"))) {
      broad = true;
      reasons.push(`Missing selected-test configuration: ${directory}`);
      continue;
    }
    const selectedFiles = files.map((path) => join(root, path));
    commands.push(
      createCommand(
        [
          join(root, "node_modules/vitest/vitest.mjs"),
          "run",
          "--config",
          "vitest.config.ts",
          "--configLoader",
          "native",
          ...selectedFiles,
          "--maxWorkers=1",
          "--fileParallelism=false",
          "--reporter=json",
        ],
        "vitest-test",
        {
          cwd: join(root, directory),
          selectedFiles,
          env: { SYTUI_VITEST_SUITE: "all", SYTUI_TEST_PROFILE: "all" },
        },
      ),
    );
  }
  for (const path of existing.filter(scriptTestPath))
    commands.push(
      createCommand(["--test", "--test-reporter=tap", join(root, path)], "node-test", {
        selectedFile: join(root, path),
      }),
    );
  if (selected.length || existing.some(scriptTestPath))
    commands.push(preparedOutputCommand(root, "prepared-output-check-after"));
  return {
    root,
    preparationDurationMs: Date.now() - preparationStarted,
    paths,
    selectedTests: [...selected, ...existing.filter(scriptTestPath)].toSorted(compareStrings),
    commands,
    reasons,
    broaderQualificationRequired: broad,
    integrationCommand: "npm run check",
    outcome: "not-run",
  };
}

export function executePlan(plan) {
  if (plan.broaderQualificationRequired) throw new Error(JSON.stringify(plan));
  const started = Date.now();
  for (const command of plan.commands) {
    for (const path of plan.paths) safePath(plan.root, path);
    const remaining = 300000 - plan.preparationDurationMs - (Date.now() - started);
    if (remaining <= 0) throw new Error("affected-check phase budget exhausted");
    const output = runBounded(command.command, command.args, {
      cwd: command.cwd,
      env: { ...process.env, ...command.env },
      timeout: Math.min(120000, remaining),
    });
    if (command.kind === "vitest-test") {
      const receipt = JSON.parse(output);
      const executedFiles = receipt.testResults
        .map((result) => resolve(result.name))
        .toSorted(compareStrings);
      if (
        !receipt.success ||
        receipt.numTotalTests < 1 ||
        receipt.numPendingTests !== 0 ||
        receipt.numTodoTests !== 0 ||
        receipt.numFailedTests !== 0 ||
        JSON.stringify(executedFiles) !==
          JSON.stringify(command.selectedFiles.toSorted(compareStrings)) ||
        receipt.testResults.some((result) =>
          result.assertionResults.some((item) => item.status !== "passed"),
        )
      )
        throw new Error(
          "selected Vitest receipt is empty, skipped, failed or contains an unexpected executed file",
        );
    } else if (command.kind === "node-test") {
      const tests = /^# tests (\d+)$/mu.exec(output);
      const passed = /^# pass (\d+)$/mu.exec(output);
      const skipped = /^# skipped (\d+)$/mu.exec(output);
      const todo = /^# todo (\d+)$/mu.exec(output);
      if (
        !tests ||
        !passed ||
        Number(tests[1]) < 1 ||
        tests[1] !== passed[1] ||
        skipped?.[1] !== "0" ||
        todo?.[1] !== "0"
      )
        throw new Error(
          "selected Node test receipt is empty, skipped or incomplete: " + output.slice(-4096),
        );
    }
    if (output) process.stdout.write(output);
  }
  return { ...plan, outcome: plan.commands.length ? "passed" : "no-changes" };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const root = realpathSync(
      execFileSync("git", ["rev-parse", "--show-toplevel"], {
        encoding: "utf8",
        timeout: 5000,
      }).trim(),
    );
    const args = process.argv.slice(2);
    const planOnly = args[0] === "--plan";
    if (planOnly) args.shift();
    let paths;
    if (!args.length)
      paths = statusPaths(
        execFileSync("git", ["status", "--porcelain=v1", "-z", "--untracked-files=all"], {
          cwd: root,
          encoding: "utf8",
          timeout: 5000,
        }),
      );
    else if (args[0] === "--" && args.length > 1) paths = args.slice(1);
    else if (args[0] === "--base" && args.length === 2 && !args[1].startsWith("-"))
      paths = diffPaths(
        execFileSync("git", ["diff", "--name-status", "-z", args[1] + "...HEAD", "--"], {
          cwd: root,
          encoding: "utf8",
          timeout: 5000,
        }),
      );
    else throw new Error("usage: check-affected.mjs [--plan] [-- PATH ... | --base REV]");
    const plan = affectedPlan(root, paths);
    console.log(JSON.stringify(planOnly ? plan : executePlan(plan), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
