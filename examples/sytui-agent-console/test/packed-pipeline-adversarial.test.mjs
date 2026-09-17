import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { promisify } from "node:util";
import test from "node:test";

const execFileAsync = promisify(execFile);
const exampleRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const repositoryRoot = path.resolve(exampleRoot, "../..");
const smokePath = path.join(exampleRoot, "test/packed-install-smoke.mjs");

async function runSmoke(mutation) {
  const environment = { ...process.env };
  if (mutation === undefined) delete environment.SYTUI_PACKED_TEST_MUTATION;
  else environment.SYTUI_PACKED_TEST_MUTATION = mutation;
  try {
    const result = await execFileAsync(process.execPath, [smokePath, "node"], {
      cwd: exampleRoot,
      env: environment,
      maxBuffer: 2_000_000,
    });
    return { status: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    return {
      status: typeof error?.status === "number" && error.status !== 0 ? error.status : 1,
      stdout: typeof error?.stdout === "string" ? error.stdout : "",
      stderr: typeof error?.stderr === "string" ? error.stderr : String(error),
    };
  }
}

const successText = /sytui: packed external consumer gate passed/u;
const mutationDiagnostics = new Map([
  ["native-host-corrupt", /native provenance artifact bytes do not match attestation/u],
  ["native-host-missing", /native provenance artifact is missing:/u],
  ["native-host-extra", /native closure differs \(missing: ; extra: forged-host\.node\)/u],
  ["native-nonhost-corrupt", /native provenance attested manifest bytes are stale/u],
  ["native-nonhost-missing", /native provenance attested manifest bytes are stale/u],
  ["native-nonhost-extra", /native closure differs \(missing: ; extra: .*\.node\)/u],
  ["style-corrupt", /fresh style artifact changed: style-bundle\.bin/u],
]);

function diagnostics(result) {
  return `${result.stdout}\n${result.stderr}`;
}

void test("packed pipeline rejects host and non-host native closure mutations", async () => {
  for (const mutation of [
    "native-host-corrupt",
    "native-host-missing",
    "native-host-extra",
    "native-nonhost-corrupt",
    "native-nonhost-missing",
    "native-nonhost-extra",
  ]) {
    const result = await runSmoke(mutation);
    assert.notEqual(result.status, 0, mutation);
    assert.doesNotMatch(diagnostics(result), successText, mutation);
    assert.match(diagnostics(result), mutationDiagnostics.get(mutation), mutation);
  }
});

void test("packed pipeline ignores checkout style dist and regenerates fresh output", async () => {
  const stylePath = path.join(repositoryRoot, "packages/sytui-host-node/dist/style-bundle.bin");
  const original = await readFile(stylePath);
  try {
    await writeFile(stylePath, Buffer.from("stale checkout style"));
    const clean = await runSmoke(undefined);
    assert.equal(clean.status, 0, diagnostics(clean));
    assert.match(clean.stdout, successText);

    const corrupted = await runSmoke("style-corrupt");
    assert.notEqual(corrupted.status, 0);
    assert.doesNotMatch(diagnostics(corrupted), successText);
    assert.match(diagnostics(corrupted), mutationDiagnostics.get("style-corrupt"));
  } finally {
    await writeFile(stylePath, original);
  }
});
