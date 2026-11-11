import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";

import {
  sha256CanonicalJson,
  serializeCanonicalJson,
  type JsonValue,
} from "../../../src/spec/index.ts";

import {
  LARGE_LIST_CONTROL_INTERFACE_REVISION,
  LARGE_LIST_FIXTURE_REVISION,
  largeListControlOperations,
  runLargeListControlAdapter,
  validateLargeListFixture,
  type LargeListControlFrame,
  type LargeListControlOperation,
  type LargeListFixture,
} from "./list-control-fixture.ts";

export const LIST_CONTROL_PROTOCOL_REVISION = "0.1" as const;

export interface ListControlProcessOptions {
  readonly controlExecutable?: string;
  readonly controlArguments?: readonly string[];
  readonly controlCwd?: string;
  readonly controlTimeoutMs?: number;
}

export interface ListControlProcessRunOptions extends ListControlProcessOptions {
  readonly fixture: LargeListFixture;
  readonly operations: readonly LargeListControlOperation[];
}

interface ListControlExecutableBinding {
  readonly executable: string;
  readonly arguments: readonly string[];
  readonly cwd: string;
}

interface ListControlProcessRequest {
  readonly kind: "list-control";
  readonly protocolRevision: typeof LIST_CONTROL_PROTOCOL_REVISION;
  readonly requestId: string;
  readonly fixture: LargeListFixture;
  readonly operations: readonly LargeListControlOperation[];
  readonly fixtureDigest: string;
  readonly operationsDigest: string;
  readonly executableBinding: ListControlExecutableBinding;
}

const MAX_TIMEOUT_MS = 120_000;
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

export async function runListControlProcess(
  options: ListControlProcessRunOptions,
): Promise<readonly LargeListControlFrame[]> {
  const fixture = snapshotFixture(options.fixture);
  const expectedOperations = largeListControlOperations(fixture);
  if (
    serializeCanonicalJson(options.operations.map(operationPayload)) !==
    serializeCanonicalJson(expectedOperations.map(operationPayload))
  ) {
    throw new Error("list control invocation operations are stale or mismatched");
  }
  const binding = resolveBinding(options);
  const request = createRequest(fixture, expectedOperations, binding);
  const response = await invoke(request, binding, boundedTimeout(options.controlTimeoutMs));
  if (!isRecord(response)) throw new Error("list control process returned a non-object result");
  if (response.kind !== "list-control-result") {
    throw new Error("list control process returned an unsupported result kind");
  }
  if (response.protocolRevision !== LIST_CONTROL_PROTOCOL_REVISION) {
    throw new Error("list control result protocol revision is stale or unsupported");
  }
  if (response.requestId !== request.requestId) {
    throw new Error("list control result request identity does not match its invocation");
  }
  if (response.fixtureDigest !== request.fixtureDigest) {
    throw new Error("list control result fixture digest is stale or mismatched");
  }
  if (response.operationsDigest !== request.operationsDigest) {
    throw new Error("list control result operation digest is stale or mismatched");
  }
  const resultFixture = response.fixture;
  validateLargeListFixture(resultFixture);
  if (fixtureDigest(resultFixture) !== request.fixtureDigest) {
    throw new Error("list control result fixture does not match its invocation");
  }
  return runLargeListControlAdapter(
    {
      boundary: "native-frame",
      controlInterfaceRevision: LARGE_LIST_CONTROL_INTERFACE_REVISION,
      fixtureRevision: LARGE_LIST_FIXTURE_REVISION,
      name: "external-process-validation",
      run: () => response.frames,
    },
    fixture,
  );
}

function createRequest(
  fixture: LargeListFixture,
  operations: readonly LargeListControlOperation[],
  binding: ListControlExecutableBinding,
): ListControlProcessRequest {
  return Object.freeze({
    executableBinding: binding,
    fixture,
    fixtureDigest: fixtureDigest(fixture),
    kind: "list-control",
    operations,
    operationsDigest: operationsDigest(operations),
    protocolRevision: LIST_CONTROL_PROTOCOL_REVISION,
    requestId: sha256CanonicalJson({
      fixture: fixtureDigest(fixture),
      operations: operationsDigest(operations),
      protocolRevision: LIST_CONTROL_PROTOCOL_REVISION,
    }),
  });
}

function snapshotFixture(fixture: LargeListFixture): LargeListFixture {
  validateLargeListFixture(fixture);
  return Object.freeze({
    ...fixture,
    initialViewport: Object.freeze({ ...fixture.initialViewport }),
    resizeStorm: Object.freeze(
      fixture.resizeStorm.map((viewport) => Object.freeze({ ...viewport })),
    ),
  });
}

function fixtureDigest(fixture: LargeListFixture): string {
  const value: JsonValue = {
    controlInterfaceRevision: fixture.controlInterfaceRevision,
    fixtureRevision: fixture.fixtureRevision,
    initialViewport: {
      columns: fixture.initialViewport.columns,
      rows: fixture.initialViewport.rows,
    },
    logicalRows: fixture.logicalRows,
    overscan: fixture.overscan,
    pointerJump: fixture.pointerJump,
    resizeStorm: fixture.resizeStorm.map((viewport) => ({
      columns: viewport.columns,
      rows: viewport.rows,
    })),
    rowHeight: fixture.rowHeight,
    selectionMoves: fixture.selectionMoves,
    streamUpdates: fixture.streamUpdates,
  };
  return sha256CanonicalJson(value);
}

function operationsDigest(operations: readonly LargeListControlOperation[]): string {
  return sha256CanonicalJson(operations.map(operationPayload));
}

function operationPayload(operation: LargeListControlOperation): JsonValue {
  switch (operation.kind) {
    case "stream":
      return { kind: operation.kind, revision: operation.revision };
    case "move":
      return { delta: operation.delta, kind: operation.kind };
    case "pointer-jump":
      return { index: operation.index, kind: operation.kind };
    case "resize":
      return {
        kind: operation.kind,
        viewport: { columns: operation.viewport.columns, rows: operation.viewport.rows },
      };
  }
}

function resolveBinding(options: ListControlProcessOptions): ListControlExecutableBinding {
  const cwd = realpathSync(options.controlCwd ?? process.cwd());
  const executablePath = options.controlExecutable ?? process.execPath;
  const candidate = isAbsolute(executablePath) ? executablePath : join(cwd, executablePath);
  const executable = realpathSync(candidate);
  if (!statSync(executable).isFile())
    throw new Error("list control executable must be a regular file");
  const args = options.controlArguments ?? [];
  if (args.length > 128 || args.some((arg) => typeof arg !== "string" || arg.length > 32_768)) {
    throw new Error("list control executable arguments are malformed or unbounded");
  }
  return Object.freeze({ arguments: Object.freeze([...args]), cwd, executable });
}

function boundedTimeout(value: number | undefined): number {
  const timeout = value ?? MAX_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeout) || timeout < 1_000 || timeout > MAX_TIMEOUT_MS) {
    throw new Error(`list control timeout must be an integer from 1000 through ${MAX_TIMEOUT_MS}`);
  }
  return timeout;
}

async function invoke(
  request: ListControlProcessRequest,
  binding: ListControlExecutableBinding,
  timeoutMs: number,
): Promise<unknown> {
  const child: ChildProcessWithoutNullStreams = spawn(binding.executable, binding.arguments, {
    cwd: binding.cwd,
    env: { PATH: process.env.PATH ?? "", NODE_OPTIONS: "" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (callback: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      callback();
    };
    const timer = setTimeout(
      () =>
        finish(() => {
          child.kill("SIGTERM");
          reject(new Error("list control process exceeded its bounded deadline"));
        }),
      timeoutMs,
    );
    const append = (current: string, chunk: Buffer | string): string => {
      const next = `${current}${chunk.toString()}`;
      if (Buffer.byteLength(next, "utf8") > MAX_OUTPUT_BYTES) {
        throw new Error("list control process exceeded its bounded output limit");
      }
      return next;
    };
    child.stdout.on("data", (chunk: Buffer | string) => {
      if (settled) return;
      try {
        stdout = append(stdout, chunk);
      } catch (cause) {
        finish(() => {
          child.kill("SIGTERM");
          reject(cause);
        });
      }
    });
    child.stderr.on("data", (chunk: Buffer | string) => {
      if (settled) return;
      try {
        stderr = append(stderr, chunk);
      } catch (cause) {
        finish(() => {
          child.kill("SIGTERM");
          reject(cause);
        });
      }
    });
    child.once("error", (cause) => finish(() => reject(cause)));
    child.once("close", (code, signal) =>
      finish(() => {
        if (code !== 0) {
          const detail = stderr.trim().slice(0, 512);
          reject(
            new Error(
              `list control process exited with ${signal ?? `status ${String(code)}`}${detail.length === 0 ? "" : `: ${detail}`}`,
            ),
          );
          return;
        }
        const lines = stdout
          .split("\n")
          .map((line) => line.trim())
          .filter((line) => line.length > 0);
        if (lines.length !== 1) {
          reject(new Error("list control process did not return exactly one JSON result"));
          return;
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(lines[0] ?? "");
        } catch {
          reject(new Error("list control process returned malformed JSON"));
          return;
        }
        resolve(parsed);
      }),
    );
    child.stdin.once("error", (cause) => finish(() => reject(cause)));
    child.stdin.end(`${JSON.stringify(request)}\n`);
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
