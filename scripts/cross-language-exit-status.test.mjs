import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { captureRustCloseSnapshot, crossLanguageExitCode } from "./cross-language-exit-status.mjs";

const unavailable = { adapterId: "python", status: "unavailable" };
const passed = { adapterId: "rust", status: "passed" };
const root = resolve(import.meta.dirname, "..");
const PYTHON_STUB = `
class SytuiError(Exception):
    pass

class CallbackHandle:
    def cancel(self):
        pass

class CallbackRegistry:
    def register_with_token(self, token, callback, target):
        return CallbackHandle()
    def enqueue_events(self, batch):
        return type("Result", (), {"ignored": 0})()

class Session:
    def __init__(self):
        self.callbacks = CallbackRegistry()
        self.closed = False
    def session_id(self):
        return 1
    def submit(self, batch):
        major = int.from_bytes(batch[4:6], "little")
        minor = int.from_bytes(batch[6:8], "little")
        if (major, minor) != (0, 5):
            raise SytuiError(f"runtime.protocol: revision {major}.{minor} is not supported by 0.5")
    def dispatch_events(self, batch):
        pass
    def close(self):
        self.closed = True

def create_session(columns=80, rows=24):
    return Session()
`;

await test("an available mismatch fails even when another adapter is unavailable", () => {
  assert.equal(
    crossLanguageExitCode({
      probes: [passed, unavailable],
      report: report("mismatch", [{ adapterId: "node" }]),
      strict: false,
      injectedDivergence: undefined,
    }),
    1,
  );
});

await test("non-strict mode tolerates only unavailable adapters", () => {
  const input = {
    probes: [passed, unavailable],
    report: report("unavailable", []),
    injectedDivergence: undefined,
  };
  assert.equal(crossLanguageExitCode({ ...input, strict: false }), 0);
  assert.equal(crossLanguageExitCode({ ...input, strict: true }), 1);
});

await test("incomplete required observations fail the non-strict gate", () => {
  assert.equal(
    crossLanguageExitCode({
      probes: [passed],
      report: {
        equal: true,
        fixtures: [
          {
            status: "unsupported",
            equal: false,
            unobservedRequiredFields: ["focus"],
            requiredFields: ["focus"],
            adapters: [],
            differences: [],
          },
        ],
      },
      strict: false,
      injectedDivergence: undefined,
    }),
    1,
  );
});

await test("a false report equality fails even without a named difference", () => {
  assert.equal(
    crossLanguageExitCode({
      probes: [passed],
      report: {
        equal: false,
        fixtures: [
          {
            status: "passed",
            equal: true,
            unobservedRequiredFields: [],
            requiredFields: [],
            adapters: [],
            differences: [],
          },
        ],
      },
      strict: false,
      injectedDivergence: undefined,
    }),
    1,
  );
});

await test("injected divergence keeps its dedicated negative-control policy", () => {
  assert.equal(
    crossLanguageExitCode({
      probes: [passed],
      report: {
        equal: false,
        fixtures: [
          {
            status: "unsupported",
            equal: false,
            unobservedRequiredFields: ["focus"],
            requiredFields: ["focus"],
            adapters: [],
            differences: [{ adapterId: "node" }],
          },
        ],
      },
      strict: false,
      injectedDivergence: "node",
    }),
    0,
  );
});

await test("a cancellation mutation remains a failing observable divergence", () => {
  assert.equal(
    crossLanguageExitCode({
      probes: [passed],
      report: {
        equal: false,
        fixtures: [
          {
            status: "mismatch",
            equal: false,
            unobservedRequiredFields: [],
            requiredFields: ["cancel"],
            adapters: [{ status: "mismatch" }],
            differences: [{ adapterId: "node", field: "cancel" }],
          },
        ],
      },
      strict: false,
      injectedDivergence: undefined,
    }),
    1,
  );
});

await test("Rust close proof invokes both public disposal aliases", () => {
  const calls = [];
  let disposed = false;
  const snapshot = captureRustCloseSnapshot({
    close() {
      calls.push("close");
      disposed = true;
    },
    dispose() {
      calls.push("dispose");
    },
    isDisposed() {
      return disposed;
    },
  });

  assert.deepEqual(calls, ["close", "dispose"]);
  assert.deepEqual(snapshot, { idempotent: true, state: "closed" });
});

await test("one close plus a disposed flag cannot prove idempotence", () => {
  let disposed = false;
  const snapshot = captureRustCloseSnapshot({
    close() {
      disposed = true;
    },
    dispose() {
      throw new Error("repeated disposal rejected");
    },
    isDisposed() {
      return disposed;
    },
  });

  assert.deepEqual(snapshot, { idempotent: false, state: "closed" });
});

await test("adapter limit probes follow the record-count stimulus in real processes", () => {
  const corpus = JSON.parse(
    readFileSync(join(root, "spec", "sytui", "cross-language-corpus.json"), "utf8"),
  );
  const temporary = mkdtempSync(join(tmpdir(), "sytui-cross-language-limit-"));
  const pythonStub = join(temporary, "sytui.py");
  writeFileSync(pythonStub, PYTHON_STUB, "utf8");
  try {
    for (const maxRecords of [4_096, 4_097]) {
      const corpusPath = join(temporary, `corpus-${String(maxRecords)}.json`);
      writeFileSync(
        corpusPath,
        JSON.stringify({
          ...corpus,
          stimulusDefaults: {
            ...corpus.stimulusDefaults,
            limit: { maxRecords },
          },
        }),
        "utf8",
      );
      const expectedRejected = maxRecords > 4_096;
      const node = runProcess(
        process.execPath,
        [join(root, "scripts", "cross-language-node.mjs")],
        root,
        { SYTUI_CONFORMANCE_CORPUS: corpusPath },
      );
      assertLimitProbe(node, "node", expectedRejected);

      const go = runProcess("go", ["run", "./cmd/cross-language"], join(root, "bindings", "go"), {
        CGO_ENABLED: "1",
        SYTUI_CONFORMANCE_CORPUS: corpusPath,
      });
      assertLimitProbe(go, "go", expectedRejected);

      const python = runProcess(
        "python3",
        [join(root, "scripts", "cross-language-python.py")],
        root,
        {
          PYTHONPATH: [temporary, join(root, "crates", "sytui-pyo3", "python")].join(":"),
          SYTUI_CONFORMANCE_CORPUS: corpusPath,
        },
      );
      assertLimitProbe(python, "python", expectedRejected);
    }
  } finally {
    rmSync(temporary, { force: true, recursive: true });
  }
});

function report(status, differences) {
  return {
    fixtures: [{ adapters: [{ adapterId: "node", status }], differences }],
  };
}

function runProcess(command, args, cwd, environment) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...environment },
    maxBuffer: 8 * 1024 * 1024,
  });
  assert.equal(
    result.error,
    undefined,
    `${command} adapter process was unavailable: ${result.error?.message ?? "unknown error"}`,
  );
  assert.equal(
    result.status,
    0,
    `${command} adapter process failed:\n${result.stderr || result.stdout}`,
  );
  return JSON.parse(result.stdout);
}

function assertLimitProbe(output, adapterId, expectedRejected) {
  assert.equal(output.adapterId, adapterId);
  assert.equal(output.fixtures.length, 8);
  for (const fixture of output.fixtures) {
    assert.equal(fixture.error.invalidVersion.rejected, true, `${adapterId}/${fixture.fixtureId}`);
    assert.equal(
      fixture.error.limit.rejected,
      expectedRejected,
      `${adapterId}/${fixture.fixtureId} ignored maxRecords stimulus`,
    );
  }
}
