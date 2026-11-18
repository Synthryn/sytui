import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createReleaseEnvironment } from "./release-check.mjs";

export const ROOT = resolve(import.meta.dirname, "../..");

export const NATIVE_CELL_MUTATIONS = [
  ["addition", (cells) => [...cells, { ...cells[0], id: "rogue-cell" }]],
  ["removal", (cells) => cells.slice(0, -1)],
  [
    "substitution",
    (cells) =>
      cells.map((cell, index) =>
        index === 0 ? { ...cell, target: "x86_64-pc-windows-msvc" } : cell,
      ),
  ],
];

export function changeAggregateDuringTests(fixture, _command, _args, _root, label) {
  if (label === "tests") {
    writeFileSync(join(fixture, "packages/sytui/dist/native/manifest.json"), "changed\n");
  }
}

export function aggregateSnapshot(fixture) {
  const outputDirectory = join(fixture, "packages/sytui/dist/native");
  return new Map(
    readdirSync(outputDirectory, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => [entry.name, readFileSync(join(outputDirectory, entry.name))]),
  );
}

export function releaseEnvironmentDirectories(temporaryRoot) {
  return new Set(
    readdirSync(temporaryRoot).filter((name) => name.startsWith("sytui-release-check-")),
  );
}

export function withRustExecution(fixture, callback) {
  const temporaryRoot = mkdtempSync(join(tmpdir(), "sytui-release-rust-legal-"));
  try {
    const execution = createReleaseEnvironment({ HOME: join(fixture, "home") }, fixture, {
      temporaryRoot,
    });
    try {
      return callback(execution);
    } finally {
      execution.cleanup();
    }
  } finally {
    rmSync(temporaryRoot, { force: true, recursive: true });
  }
}
