#!/usr/bin/env node

import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { MAX_PLAN_FILE_BYTES } from "./plan-validator.mjs";
import { assertCleanReleaseSource } from "./release-check.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const SOURCE_SHA_PATTERN = /^[0-9a-f]{40}$/u;
const SHA256_PATTERN = /^[0-9a-f]{64}$/u;
const ID_PATTERN = /^[1-9][0-9]*$/u;
const NO_FOLLOW = constants.O_NOFOLLOW ?? 0;

function sha256(contents) {
  return createHash("sha256").update(contents).digest("hex");
}

function assertInput(value, pattern, label) {
  if (typeof value !== "string" || !pattern.test(value)) {
    throw new Error(`private release ${label} is invalid`);
  }
}

function readArtifactPlan(path) {
  let descriptor;
  try {
    descriptor = openSync(path, constants.O_RDONLY | NO_FOLLOW);
  } catch (error) {
    throw new Error("private release artifact PLAN.md is not a regular file", { cause: error });
  }
  try {
    const metadata = fstatSync(descriptor);
    if (!metadata.isFile() || metadata.size === 0 || metadata.size > MAX_PLAN_FILE_BYTES) {
      throw new Error("private release artifact PLAN.md is not a bounded regular file");
    }
    return readFileSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

export function validatePrivateReleasePlanInputs({ artifactId, planSha256, runId, sourceSha }) {
  assertInput(sourceSha, SOURCE_SHA_PATTERN, "source SHA");
  assertInput(planSha256, SHA256_PATTERN, "plan SHA-256");
  assertInput(runId, ID_PATTERN, "plan run ID");
  assertInput(artifactId, ID_PATTERN, "plan artifact ID");
  return Object.freeze({ artifactId, planSha256, runId, sourceSha });
}

export function materializePrivateReleasePlan({
  artifactDirectory,
  artifactId,
  planSha256,
  root = ROOT,
  runId,
  sourceSha,
}) {
  const identity = validatePrivateReleasePlanInputs({
    artifactId,
    planSha256,
    runId,
    sourceSha,
  });
  const source = assertCleanReleaseSource(root);
  if (source.revision !== sourceSha) {
    throw new Error("private release source SHA does not match the clean checkout");
  }

  if (typeof artifactDirectory !== "string" || artifactDirectory.length === 0) {
    throw new Error("private release plan artifact is missing");
  }
  const directory = resolve(artifactDirectory);
  let directoryMetadata;
  try {
    directoryMetadata = lstatSync(directory);
  } catch (error) {
    throw new Error("private release plan artifact is missing", { cause: error });
  }
  if (directoryMetadata.isSymbolicLink() || !directoryMetadata.isDirectory()) {
    throw new Error("private release plan artifact is not a regular directory");
  }
  const entries = readdirSync(directory);
  if (entries.length !== 1 || entries[0] !== "PLAN.md") {
    throw new Error("private release plan artifact must contain only PLAN.md");
  }

  const artifactPlan = join(directory, "PLAN.md");
  const contents = readArtifactPlan(artifactPlan);
  if (sha256(contents) !== planSha256) {
    throw new Error("private release plan SHA-256 does not match the artifact");
  }

  const destination = join(resolve(root), "PLAN.md");
  let descriptor;
  try {
    descriptor = openSync(
      destination,
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | NO_FOLLOW,
      0o600,
    );
  } catch (error) {
    throw new Error("private release checkout PLAN.md could not be created exclusively", {
      cause: error,
    });
  }

  try {
    writeFileSync(descriptor, contents);
    fchmodSync(descriptor, 0o600);
    fsyncSync(descriptor);
    const materialized = fstatSync(descriptor);
    if (!materialized.isFile() || materialized.size !== contents.byteLength) {
      throw new Error("private release PLAN.md was not materialized as a regular file");
    }
    if (process.platform !== "win32" && (materialized.mode & 0o777) !== 0o600) {
      throw new Error("private release PLAN.md permissions are not restrictive");
    }
    assertCleanReleaseSource(root, source);
  } catch (error) {
    closeSync(descriptor);
    descriptor = undefined;
    rmSync(destination, { force: true });
    throw error;
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
  return identity;
}

const invokedPath =
  process.argv[1] === undefined ? undefined : pathToFileURL(resolve(process.argv[1])).href;
if (invokedPath === import.meta.url) {
  try {
    if (process.argv.length !== 7) {
      throw new Error(
        "usage: private-release-plan <artifact-directory> <source-sha> <plan-sha256> <run-id> <artifact-id>",
      );
    }
    const [artifactDirectory, sourceSha, planSha256, runId, artifactId] = process.argv.slice(2);
    const identity = materializePrivateReleasePlan({
      artifactDirectory,
      artifactId,
      planSha256,
      runId,
      sourceSha,
    });
    process.stdout.write(
      `private release plan: sha256 ${identity.planSha256}; source ${identity.sourceSha}; run ${identity.runId}; artifact ${identity.artifactId}\n`,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`release: ${message}\n`);
    process.exitCode = 1;
  }
}
