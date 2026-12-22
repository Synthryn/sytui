import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { assertSpecHashes } from "./spec-hashes.mjs";

void test("spec hashes reject tampered, missing and unlisted current artifacts", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-spec-hashes-"));
  try {
    mkdirSync(join(root, "spec"));
    const path = join(root, "spec/current.json");
    writeFileSync(path, "current");
    const ledger = {
      hashAlgorithm: "sha256",
      current: { "spec/current.json": createHash("sha256").update("current").digest("hex") },
    };
    const ledgerPath = join(root, "spec/artifact-hashes.json");
    writeFileSync(ledgerPath, JSON.stringify({ ...ledger, history: {} }));
    assert.throws(() => assertSpecHashes(root), /does not close/u);
    writeFileSync(ledgerPath, JSON.stringify(ledger));
    assert.doesNotThrow(() => assertSpecHashes(root));
    writeFileSync(path, "tampered");
    assert.throws(() => assertSpecHashes(root), /hash mismatch/u);
    rmSync(path);
    assert.throws(() => assertSpecHashes(root), /does not close/u);
    writeFileSync(path, "current");
    writeFileSync(join(root, "spec/unlisted.json"), "extra");
    assert.throws(() => assertSpecHashes(root), /does not close/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
