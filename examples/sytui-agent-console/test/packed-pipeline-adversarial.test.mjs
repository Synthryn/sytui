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
    return `${result.stdout}\n${result.stderr}`;
  } catch (error) {
    return error instanceof Error
      ? `${error.message}\n${error.stdout ?? ""}\n${error.stderr ?? ""}`
      : String(error);
  }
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
    const diagnostics = await runSmoke(mutation);
    assert.match(diagnostics, /packed external consumer|native provenance/u, mutation);
  }
});

void test("packed pipeline ignores checkout style dist and regenerates fresh output", async () => {
  const stylePath = path.join(repositoryRoot, "packages/sytui-host-node/dist/style-bundle.bin");
  const original = await readFile(stylePath);
  try {
    await writeFile(stylePath, Buffer.from("stale checkout style"));
    const diagnostics = await runSmoke(undefined);
    assert.match(diagnostics, /packed external consumer gate passed/u);
    const corrupted = await runSmoke("style-corrupt");
    assert.match(corrupted, /fresh style artifact changed/u);
  } finally {
    await writeFile(stylePath, original);
  }
});
