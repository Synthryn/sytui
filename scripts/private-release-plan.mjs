#!/usr/bin/env node

import { createHash, createPublicKey, verify as verifySignature } from "node:crypto";
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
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
const PUBLIC_KEY_FILE = "release-plan-public-key.pem";
const PUBLIC_KEY_PLACEHOLDER = "SYTUI_RELEASE_PLAN_PUBLIC_KEY_NOT_PROVISIONED";
const MAX_PUBLIC_KEY_BYTES = 4096;
const ED25519_SIGNATURE_BYTES = 64;

function sha256(contents) {
  return createHash("sha256").update(contents).digest("hex");
}

function assertInput(value, pattern, label) {
  if (typeof value !== "string" || !pattern.test(value)) {
    throw new Error(`private release ${label} is invalid`);
  }
}

function readRegularFile(path, label, minimumBytes, maximumBytes) {
  let descriptor;
  try {
    descriptor = openSync(path, constants.O_RDONLY | NO_FOLLOW);
  } catch (error) {
    throw new Error(`private release ${label} is not a regular file`, { cause: error });
  }
  try {
    const metadata = fstatSync(descriptor);
    if (!metadata.isFile() || metadata.size < minimumBytes || metadata.size > maximumBytes) {
      throw new Error(`private release ${label} is not a bounded regular file`);
    }
    return readFileSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

function publicKey(path) {
  const encoded = readRegularFile(path, "plan public key", 1, MAX_PUBLIC_KEY_BYTES);
  if (encoded.toString("utf8").trim() === PUBLIC_KEY_PLACEHOLDER) {
    throw new Error("private release plan public key is not provisioned");
  }
  let key;
  try {
    key = createPublicKey({ key: encoded, format: "pem", type: "spki" });
    const der = key.export({ format: "der", type: "spki" });
    const canonicalPem = createPublicKey({ key: der, format: "der", type: "spki" }).export({
      format: "pem",
      type: "spki",
    });
    if (!encoded.equals(Buffer.from(canonicalPem))) {
      throw new Error("public key is not canonical SPKI PEM");
    }
  } catch (error) {
    throw new Error("private release plan public key is invalid", { cause: error });
  }
  if (key.asymmetricKeyType !== "ed25519") {
    throw new Error("private release plan public key is not Ed25519");
  }
  return key;
}

function descriptorContents(descriptor, byteLength) {
  const contents = Buffer.alloc(byteLength);
  let offset = 0;
  while (offset < contents.byteLength) {
    const read = readSync(descriptor, contents, offset, contents.byteLength - offset, offset);
    if (read === 0) throw new Error("private release PLAN.md could not be reread");
    offset += read;
  }
  return contents;
}

export function privateReleasePlanSignaturePayload({ planSha256, sourceSha }) {
  assertInput(sourceSha, SOURCE_SHA_PATTERN, "source SHA");
  assertInput(planSha256, SHA256_PATTERN, "plan SHA-256");
  return Buffer.from(
    `sytui-private-release-plan-v1\nsource-sha:${sourceSha}\nplan-sha256:${planSha256}\n`,
    "utf8",
  );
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
  publicKeyPath = join(resolve(root), PUBLIC_KEY_FILE),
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
  const entries = readdirSync(directory).toSorted();
  if (JSON.stringify(entries) !== JSON.stringify(["PLAN.md", "PLAN.md.sig"])) {
    throw new Error("private release plan artifact must contain only PLAN.md and PLAN.md.sig");
  }

  const artifactPlan = join(directory, "PLAN.md");
  const contents = readRegularFile(artifactPlan, "artifact PLAN.md", 1, MAX_PLAN_FILE_BYTES);
  if (sha256(contents) !== planSha256) {
    throw new Error("private release plan SHA-256 does not match the artifact");
  }
  const signature = readRegularFile(
    join(directory, "PLAN.md.sig"),
    "artifact PLAN.md.sig",
    ED25519_SIGNATURE_BYTES,
    ED25519_SIGNATURE_BYTES,
  );
  if (
    !verifySignature(
      null,
      privateReleasePlanSignaturePayload({ planSha256, sourceSha }),
      publicKey(publicKeyPath),
      signature,
    )
  ) {
    throw new Error("private release plan signature is invalid");
  }

  const destination = join(resolve(root), "PLAN.md");
  let descriptor;
  try {
    descriptor = openSync(
      destination,
      constants.O_CREAT | constants.O_EXCL | constants.O_RDWR | NO_FOLLOW,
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
    if (sha256(descriptorContents(descriptor, materialized.size)) !== planSha256) {
      throw new Error("private release materialized PLAN.md failed digest verification");
    }
    const linked = lstatSync(destination);
    if (
      linked.isSymbolicLink() ||
      !linked.isFile() ||
      linked.dev !== materialized.dev ||
      linked.ino !== materialized.ino
    ) {
      throw new Error("private release materialized PLAN.md identity changed");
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
