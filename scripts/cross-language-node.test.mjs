import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { test } from "node:test";

const root = resolve(import.meta.dirname, "..");
const corpusPath = join(root, "spec", "sytui", "cross-language-corpus.json");

void test("Node conformance emits canonical host keyboard and action events", () => {
  const environment = {
    ...process.env,
    SYTUI_CONFORMANCE_CORPUS: corpusPath,
  };
  delete environment.SYTUI_CONFORMANCE_DROP_HANDLE;
  delete environment.SYTUI_CONFORMANCE_OMIT_CANCEL;
  delete environment.SYTUI_CONFORMANCE_INJECT_DIVERGENCE;
  const result = spawnSync(process.execPath, [join(root, "scripts", "cross-language-node.mjs")], {
    cwd: root,
    encoding: "utf8",
    env: environment,
    maxBuffer: 8 * 1024 * 1024,
  });
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, result.stderr || result.stdout);

  const output = JSON.parse(result.stdout);
  const corpus = JSON.parse(readFileSync(corpusPath, "utf8"));
  assert.equal(output.adapterId, "node");
  assert.equal(output.language, "node");
  assert.equal(output.fixtures.length, 8);
  for (const fixture of output.fixtures) {
    assert.deepEqual(fixture.events, corpus.defaults.events, fixture.fixtureId);
    assert.deepEqual(fixture.unsupported, {}, fixture.fixtureId);
  }
});
