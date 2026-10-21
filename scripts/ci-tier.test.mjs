import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { selectCiTier } from "./ci-tier.mjs";

void test("push and manual tiers follow the selected branch", () => {
  for (const eventName of ["push", "workflow_dispatch"]) {
    for (const tier of ["dev", "staging", "master"]) {
      assert.equal(selectCiTier({ eventName, ref: `refs/heads/${tier}` }), tier);
    }
  }
});

void test("pull requests follow base, never misleading head or merge refs", () => {
  for (const tier of ["dev", "staging", "master"]) {
    assert.equal(
      selectCiTier({
        eventName: "pull_request",
        ref: "refs/heads/dev",
        event: { pull_request: { base: { ref: tier }, head: { ref: "master" } } },
      }),
      tier,
    );
  }
});

void test("unknown contexts and manual downgrade attempts fail closed", () => {
  for (const input of [
    { eventName: "schedule", ref: "refs/heads/dev" },
    { eventName: "push", ref: "refs/tags/dev" },
    { eventName: "push", ref: "refs/heads/toString" },
    { eventName: "workflow_dispatch", ref: "refs/heads/topic" },
    { eventName: "pull_request", ref: "refs/heads/dev", event: {} },
    { eventName: "workflow_dispatch", ref: "refs/heads/master", requestedTier: "dev" },
    { eventName: "workflow_dispatch", ref: "refs/heads/staging", requestedTier: "dev" },
  ])
    assert.throws(() => selectCiTier(input));
});

void test("workflow output is emitted only for trusted branch selection", () => {
  const fixture = mkdtempSync(join(tmpdir(), "sytui-ci-tier-"));
  try {
    const eventPath = join(fixture, "event.json");
    const outputPath = join(fixture, "output");
    const run = (event) => {
      writeFileSync(eventPath, JSON.stringify(event));
      writeFileSync(outputPath, "");
      return spawnSync(process.execPath, [join(import.meta.dirname, "ci-tier.mjs")], {
        encoding: "utf8",
        env: {
          ...process.env,
          GITHUB_EVENT_NAME: "workflow_dispatch",
          GITHUB_REF: "refs/heads/master",
          GITHUB_EVENT_PATH: eventPath,
          GITHUB_OUTPUT: outputPath,
        },
      });
    };
    const accepted = run({ inputs: {} });
    assert.equal(accepted.status, 0, accepted.stderr);
    assert.equal(readFileSync(outputPath, "utf8"), "tier=master\n");
    for (const inputs of [{ tier: "dev" }, { qualification: "dev" }]) {
      const rejected = run({ inputs });
      assert.notEqual(rejected.status, 0);
      assert.equal(readFileSync(outputPath, "utf8"), "");
    }
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});
