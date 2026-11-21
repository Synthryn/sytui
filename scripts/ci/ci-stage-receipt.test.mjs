import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  recordStage,
  runRecordedRust,
  runStageReceipt,
  stageMemoryCounters,
} from "./ci-stage-receipt.mjs";

const memory = { currentBytes: 17, peakBytes: 23, events: { oom: 0, oom_kill: 0 } };
function fixture(run) {
  const directory = mkdtempSync(join(tmpdir(), "sytui-stage-receipt-"));
  const dependencies = { directory, counters: () => memory, clock: () => 100 };
  try {
    run(dependencies);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
function records(directory, stage) {
  return readFileSync(join(directory, `${stage}.jsonl`), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}

void test("stage start is durable before execution and completion preserves the exit", () => {
  fixture((dependencies) => {
    const status = runStageReceipt(["main", "--", "command-private", "argument-private"], {
      ...dependencies,
      spawn: () => {
        assert.deepEqual(records(dependencies.directory, "main"), [
          { stage: "main", event: "start", elapsedMilliseconds: 0, memory },
        ]);
        return { status: 17, signal: null, stdout: "output-private", stderr: "error-private" };
      },
    });
    assert.equal(status, 17);
    const receipt = records(dependencies.directory, "main");
    assert.deepEqual(receipt[1], {
      stage: "main",
      event: "end",
      elapsedMilliseconds: 0,
      memory,
      outcome: "failed",
      status: 17,
      signal: null,
      error: null,
    });
    assert.doesNotMatch(JSON.stringify(receipt), /private/u);
  });
});

void test("zero exit records successful completion without retaining subprocess output", () => {
  fixture((dependencies) => {
    assert.equal(
      runStageReceipt(["runtime-host", "--", "pnpm", "run", "smoke"], {
        ...dependencies,
        spawn: () => ({ status: 0, signal: null, stdout: "private output" }),
      }),
      0,
    );
    assert.equal(records(dependencies.directory, "runtime-host")[1].outcome, "passed");
    assert.doesNotMatch(
      readFileSync(join(dependencies.directory, "runtime-host.jsonl"), "utf8"),
      /private output/u,
    );
  });
});

void test("signals and missing exit statuses cannot produce successful qualification", () => {
  for (const signal of ["SIGTERM", "SIGKILL", null]) {
    fixture((dependencies) => {
      assert.equal(
        runStageReceipt(["runtime-pty", "--", "command"], {
          ...dependencies,
          spawn: () => ({ status: null, signal }),
        }),
        1,
      );
      const end = records(dependencies.directory, "runtime-pty")[1];
      assert.equal(end.outcome, "failed");
      assert.equal(end.status, null);
      assert.equal(end.signal, signal);
    });
  }
});

void test("spawn errors fail while artifact error fields cannot disclose messages or paths", () => {
  for (const thrown of [false, true]) {
    fixture((dependencies) => {
      const error = new Error("private credential or path");
      assert.throws(
        () =>
          runStageReceipt(["main", "--", "command"], {
            ...dependencies,
            spawn: () => {
              if (thrown) throw error;
              return { status: null, signal: null, error };
            },
          }),
        (caught) => caught === error,
      );
      const end = records(dependencies.directory, "main")[1];
      assert.equal(end.error, "spawn-error");
      assert.equal(end.outcome, "failed");
      assert.doesNotMatch(JSON.stringify(end), /credential|path/u);
    });
  }
});

void test("unknown stages and existing receipts refuse before executing a child", () => {
  fixture((dependencies) => {
    let calls = 0;
    const options = {
      ...dependencies,
      spawn: () => {
        calls += 1;
        return { status: 0, signal: null };
      },
    };
    assert.throws(
      () => runStageReceipt(["../secret", "--", "command"], options),
      /Unknown CI receipt stage/u,
    );
    assert.deepEqual(readdirSync(dependencies.directory), []);
    const path = join(dependencies.directory, "main.jsonl");
    writeFileSync(path, "retained start\n");
    assert.throws(() => runStageReceipt(["main", "--", "command"], options), { code: "EEXIST" });
    assert.equal(calls, 0);
    assert.equal(readFileSync(path, "utf8"), "retained start\n");
  });
});

void test("Rust qualification retains the first failing stage and stops later gates", () => {
  fixture((dependencies) => {
    const status = runRecordedRust({
      ...dependencies,
      environment: {},
      spawn: (_command, args) => ({ status: args[0] === "clippy" ? 19 : 0, signal: null }),
    });
    assert.equal(status, 19);
    assert.deepEqual(readdirSync(dependencies.directory).toSorted(), [
      "rust-clippy.jsonl",
      "rust-fmt.jsonl",
    ]);
    assert.equal(records(dependencies.directory, "rust-fmt")[1].outcome, "passed");
    assert.equal(records(dependencies.directory, "rust-clippy")[1].status, 19);
  });
});

void test("Rust qualification with the tests scope leaves fmt and clippy to the light tier", () => {
  fixture((dependencies) => {
    assert.equal(
      runRecordedRust({
        ...dependencies,
        environment: {},
        scope: "tests",
        spawn: () => ({
          status: 0,
          signal: null,
          stdout: JSON.stringify({ packages: [{ name: "p", targets: [{ kind: ["lib"] }] }] }),
        }),
      }),
      0,
    );
    assert.deepEqual(readdirSync(dependencies.directory).toSorted(), [
      "rust-metadata.jsonl",
      "rust-test.jsonl",
    ]);
  });
});

void test("completed Rust qualification records every original gate", () => {
  fixture((dependencies) => {
    assert.equal(
      runRecordedRust({
        ...dependencies,
        environment: {},
        // `cargo metadata` output drives the per-binary test runs, so it must parse.
        spawn: () => ({
          status: 0,
          signal: null,
          stdout: JSON.stringify({ packages: [{ name: "p", targets: [{ kind: ["lib"] }] }] }),
        }),
      }),
      0,
    );
    assert.deepEqual(readdirSync(dependencies.directory).toSorted(), [
      "rust-clippy.jsonl",
      "rust-fmt.jsonl",
      "rust-metadata.jsonl",
      "rust-test.jsonl",
    ]);
    for (const file of readdirSync(dependencies.directory)) {
      assert.equal(
        records(dependencies.directory, file.replace(/\.jsonl$/u, ""))[1].outcome,
        "passed",
      );
    }
    // --no-run build, then lib and doc-tests runs: all three share the one stage file.
    assert.equal(records(dependencies.directory, "rust-test").length, 6);
  });
});

void test("cgroup receipts admit only bounded numeric counters and allowlisted events", () => {
  const files = new Map([
    ["/sys/fs/cgroup/memory.current", "123\n"],
    ["/sys/fs/cgroup/memory.peak", "456\n"],
    ["/sys/fs/cgroup/memory.events", "oom 2\noom_kill 1\nprivate credential\n"],
  ]);
  assert.deepEqual(
    stageMemoryCounters((path) => files.get(path)),
    { currentBytes: 123, peakBytes: 456, events: { oom: 2, oom_kill: 1 } },
  );
  for (const malformed of [
    null,
    "-1",
    "1.5",
    "max",
    "9007199254740992",
    "1 private",
    "x".repeat(4097),
  ]) {
    assert.deepEqual(
      stageMemoryCounters(() => malformed),
      { currentBytes: "unavailable", peakBytes: "unavailable", events: "unavailable" },
    );
  }
  for (const events of ["oom -1", "oom 1 extra", "oom 1\noom 2", "unknown 7"]) {
    assert.equal(
      stageMemoryCounters((path) => (path.endsWith("events") ? events : "1")).events,
      "unavailable",
    );
  }
});

void test("unknown signal text and thrown errors do not enter the artifact", () => {
  fixture((dependencies) => {
    const result = recordStage(
      "runtime-showcase",
      "command",
      [],
      {},
      { ...dependencies, spawn: () => ({ status: null, signal: "private signal" }) },
    );
    assert.equal(result.status, null);
    const end = records(dependencies.directory, "runtime-showcase")[1];
    assert.equal(end.signal, null);
    assert.equal(end.outcome, "failed");
    assert.doesNotMatch(JSON.stringify(end), /private/u);
  });
});

void test("an interrupted process retains a started stage without a successful end", () => {
  fixture((dependencies) => {
    const source = `
      const { recordStage } = await import(${JSON.stringify(new URL("./ci-stage-receipt.mjs", import.meta.url).href)});
      recordStage("main", "unused", [], {}, {
        directory: ${JSON.stringify(dependencies.directory)},
        counters: () => ({ currentBytes: "unavailable", peakBytes: "unavailable", events: "unavailable" }),
        clock: () => 100,
        spawn: () => process.kill(process.pid, "SIGKILL"),
      });
    `;
    const result = spawnSync(process.execPath, ["--input-type=module", "--eval", source], {
      timeout: 3000,
      encoding: "utf8",
    });
    assert.equal(result.error, undefined);
    assert.notEqual(result.status, 0);
    assert.deepEqual(
      records(dependencies.directory, "main").map((record) => record.event),
      ["start"],
    );
  });
});
