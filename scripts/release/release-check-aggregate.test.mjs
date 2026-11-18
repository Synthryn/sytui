import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  assertReleaseContract,
  assertNativeAggregateCandidate,
  runReleaseCheck,
} from "./release-check.mjs";
import { writeMinimalReleaseFixture } from "./release-check-fixture.mjs";
import { writeAggregateCandidate } from "./release-check-fixture-aggregate.mjs";
import {
  NATIVE_CELL_MUTATIONS,
  changeAggregateDuringTests,
  withRustExecution,
} from "./release-check-test-support.mjs";

void test("rejects aggregate native cell additions, removals, and substitutions", () => {
  for (const [label, mutate] of NATIVE_CELL_MUTATIONS) {
    const fixture = writeMinimalReleaseFixture();
    try {
      const manifestPath = join(fixture, "packages/sytui/dist/native/manifest.json");
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      manifest.cells = mutate(manifest.cells);
      writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`);
      assert.throws(
        () => assertNativeAggregateCandidate(fixture),
        /manifest declarations cells is not/u,
        label,
      );
    } finally {
      rmSync(fixture, { force: true, recursive: true });
    }
  }
});

void test("rejects native cell config changes instead of deriving a new release matrix", () => {
  for (const [label, mutate] of NATIVE_CELL_MUTATIONS) {
    const fixture = writeMinimalReleaseFixture();
    try {
      withRustExecution(fixture, (execution) => {
        const configPath = join(fixture, "packages/sytui/native-artifacts.json");
        const config = JSON.parse(readFileSync(configPath, "utf8"));
        config.cells = mutate(config.cells);
        writeFileSync(configPath, `${JSON.stringify(config)}\n`);
        assert.throws(
          () => assertReleaseContract(fixture, { rustExecution: execution }),
          /native artifact cells is not/u,
          label,
        );
      });
    } finally {
      rmSync(fixture, { force: true, recursive: true });
    }
  }
});

void test("fails when a child gate changes an aggregate file", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    assert.throws(
      () =>
        runReleaseCheck({
          root: fixture,
          execute: changeAggregateDuringTests.bind(null, fixture),
        }),
      /aggregate changed while the gate was running/u,
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("requires a complete aggregate candidate before executing the gate", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const manifestPath = join(fixture, "packages/sytui/dist/native/manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.aggregate = false;
    writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`);
    assert.throws(
      () => runReleaseCheck({ root: fixture, execute() {} }),
      /candidate must be an aggregate/u,
    );

    writeAggregateCandidate(fixture);
    rmSync(join(fixture, "packages/sytui/dist/native/sytui-napi-win32-x64.node"));
    assert.throws(() => assertNativeAggregateCandidate(fixture), /win32-x64 artifact is missing/u);
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});
