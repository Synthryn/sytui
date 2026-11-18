import { existsSync, lstatSync, readdirSync } from "node:fs";
import { basename, join, relative } from "node:path";
import nativeProvenanceSchema from "../../packages/sytui/native-provenance-schema.json" with { type: "json" };
import { AGGREGATE_INPUT_ROOT } from "./release-native-aggregate-support.mjs";

export function regularFile(path, label, root) {
  let metadata;
  try {
    metadata = lstatSync(path);
  } catch (error) {
    throw new Error(`release native aggregate ${label} is missing: ${relative(root, path)}`, {
      cause: error,
    });
  }
  if (metadata.isSymbolicLink() || !metadata.isFile()) {
    throw new Error(
      `release native aggregate ${label} is not a regular file: ${relative(root, path)}`,
    );
  }
  return path;
}

export function aggregateInputDirectory(root, cell) {
  const directory = join(root, AGGREGATE_INPUT_ROOT, `sytui-native-${cell.id}`);
  let metadata;
  try {
    metadata = lstatSync(directory);
  } catch (error) {
    throw new Error(`release native aggregate ${cell.id} input directory is missing`, {
      cause: error,
    });
  }
  if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
    throw new Error(`release native aggregate ${cell.id} input directory is invalid`);
  }
  return directory;
}

export function assertAggregateInputRoot(root, cells) {
  const inputRoot = join(root, AGGREGATE_INPUT_ROOT);
  let metadata;
  try {
    metadata = lstatSync(inputRoot);
  } catch (error) {
    throw new Error("release native aggregate input root is missing", { cause: error });
  }
  if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
    throw new Error("release native aggregate input root is invalid");
  }
  const expected = new Set(cells.map((cell) => `sytui-native-${cell.id}`));
  const actual = readdirSync(inputRoot, { withFileTypes: true }).map((entry) => {
    if (entry.isSymbolicLink() || !entry.isDirectory()) {
      throw new Error("release native aggregate input root contains a non-cell entry");
    }
    return entry.name;
  });
  if (actual.length !== expected.size || actual.some((name) => !expected.has(name))) {
    throw new Error("release native aggregate input root does not match the declared cells");
  }
}

export function aggregateInputFile(directory, logicalPath, root, label) {
  const candidates = [join(directory, logicalPath), join(directory, basename(logicalPath))].filter(
    (path) => existsSync(path),
  );
  if (candidates.length !== 1) {
    throw new Error(`release native aggregate ${label} does not have one preserved file`);
  }
  return regularFile(candidates[0], label, root);
}

function aggregateInputFiles(directory, root) {
  const files = [];
  function visit(path) {
    const entries = readdirSync(path, { withFileTypes: true }).toSorted((left, right) =>
      left.name.localeCompare(right.name),
    );
    for (const entry of entries) {
      const entryPath = join(path, entry.name);
      if (entry.isDirectory()) {
        if (entry.isSymbolicLink()) {
          throw new Error(
            `release native aggregate input contains a symlink: ${relative(root, entryPath)}`,
          );
        }
        visit(entryPath);
      } else if (entry.isFile()) {
        files.push(entryPath);
      } else {
        throw new Error(
          `release native aggregate input contains a non-file entry: ${relative(root, entryPath)}`,
        );
      }
    }
  }
  visit(directory);
  return files;
}

export function assertAggregateInputFileSet(directory, config, cell, root) {
  const expected = [
    cell.artifact,
    cell.attestation,
    `${cell.artifact}.sha256`,
    nativeProvenanceSchema.paths.buildRecords.manifest,
    nativeProvenanceSchema.paths.buildRecords.checksums,
    nativeProvenanceSchema.paths.buildRecords.provenance,
  ];
  if (cell.artifact === config.compatibilityArtifact) {
    expected.push(nativeProvenanceSchema.paths.compatibilityAttestation);
  }
  const allowed = new Set(expected.flatMap((path) => [path, basename(path)]));
  for (const path of aggregateInputFiles(directory, root)) {
    const relativePath = relative(directory, path).replaceAll("\\", "/");
    if (!allowed.has(relativePath)) {
      throw new Error(
        `release native aggregate ${cell.id} input contains unexpected file: ${relativePath}`,
      );
    }
  }
}
