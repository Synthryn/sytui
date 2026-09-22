import { spawn, type ChildProcess } from "node:child_process";
import { closeSync } from "node:fs";
import type { Readable, Writable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";

import { COMPONENT_PROCESS_SOURCE } from "../src/process-source.ts";
import { openConfigurationFile } from "../src/process-launcher.ts";

function startProcess(artifact: string) {
  const configurationFd = openConfigurationFile(
    JSON.stringify({
      artifactBytes: artifact,
      allowedImports: [],
      memoryBytes: 512 * 1_048_576,
      stackBytes: 1 * 1_048_576,
      messageBytes: 4_096,
      outputBytes: 4_096,
    }),
  );
  let child: ChildProcess;
  try {
    child = spawn(
      process.execPath,
      [
        "--experimental-vm-modules",
        "--no-warnings",
        "--input-type=module",
        "-e",
        COMPONENT_PROCESS_SOURCE,
      ],
      {
        cwd: "/",
        env: { NODE_NO_WARNINGS: "1" },
        stdio: ["pipe", "pipe", "ignore", configurationFd],
      },
    );
  } finally {
    closeSync(configurationFd);
  }
  const input = child.stdin;
  const output = child.stdout;
  if (input === null || output === null) {
    child.kill("SIGKILL");
    throw new Error("component process pipes were unavailable");
  }
  return { child, input, output, ready: readProcessFrame(output) };
}

function writeProcessFrame(input: Writable, value: unknown): void {
  const payload = Buffer.from(JSON.stringify(value));
  const frame = Buffer.alloc(payload.byteLength + 4);
  frame.writeUInt32BE(payload.byteLength);
  payload.copy(frame, 4);
  input.write(frame);
}

function readProcessFrame(output: Readable): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let input = Buffer.alloc(0);
    const cleanup = (): void => {
      clearTimeout(timer);
      output.off("data", onData);
      output.off("end", onEnd);
      output.off("error", onError);
    };
    const onData = (chunk: Buffer): void => {
      input = Buffer.concat([input, chunk]);
      if (input.byteLength < 4) return;
      const length = input.readUInt32BE(0);
      if (length > 16_384) {
        cleanup();
        reject(new Error("component process diagnostic frame was oversized"));
        return;
      }
      if (input.byteLength < length + 4) return;
      cleanup();
      const value: unknown = JSON.parse(input.subarray(4, length + 4).toString("utf8"));
      resolve(value);
    };
    const onEnd = (): void => {
      cleanup();
      reject(new Error("component process exited before its response"));
    };
    const onError = (cause: Error): void => {
      cleanup();
      reject(cause);
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("component process response timed out"));
    }, 5_000);
    output.on("data", onData);
    output.once("end", onEnd);
    output.once("error", onError);
  });
}

function requestFrame(id: number, operation: "start" | "turn"): Readonly<Record<string, unknown>> {
  return {
    id,
    operation,
    requestFrame: JSON.stringify(operation === "start" ? { imports: [] } : {}),
  };
}

function diagnosticText(value: unknown): string {
  return JSON.stringify(value);
}

describe("Component process-source diagnostics", () => {
  let child: ChildProcess | null = null;

  afterEach(async () => {
    const runningChild = child;
    child = null;
    if (
      runningChild === null ||
      runningChild.exitCode !== null ||
      runningChild.signalCode !== null
    ) {
      return;
    }
    await new Promise<void>((resolve) => {
      runningChild.once("close", () => resolve());
      runningChild.kill("SIGKILL");
    });
  });

  it("redacts guest exceptions and rejected promises and bounds diagnostic fields", async () => {
    const secret = "API_KEY=component-secret";
    const oversizedName = `${secret}${"x".repeat(4_096)}`;
    const artifact = Buffer.from(
      [
        "export default function createComponentRunner() {",
        "  return {",
        `    start: () => { const error = new TypeError(${JSON.stringify(secret)});`,
        `      Object.defineProperties(error, { name: { get: () => ${JSON.stringify(secret)} }, code: { get: () => ${JSON.stringify(secret)} }, message: { get: () => ${JSON.stringify(secret)} }, stack: { get: () => ${JSON.stringify(secret)} } });`,
        "      throw error;",
        "    },",
        `    turn: () => { const error = new Error(${JSON.stringify(secret)});`,
        `      Object.defineProperties(error, { name: { value: ${JSON.stringify(oversizedName)} }, code: { get: () => ${JSON.stringify(secret)} }, message: { get: () => ${JSON.stringify(secret)} }, stack: { get: () => ${JSON.stringify(secret)} } });`,
        "      return Promise.reject(error);",
        "    },",
        "    stop: async () => undefined,",
        "    forceDispose: async () => undefined,",
        "  };",
        "}",
      ].join("\n"),
    ).toString("base64");
    const process = startProcess(artifact);
    child = process.child;

    await expect(process.ready).resolves.toEqual({ kind: "ready" });
    writeProcessFrame(process.input, requestFrame(1, "start"));
    const startResponse = await readProcessFrame(process.output);
    expect(startResponse).toEqual({
      id: 1,
      ok: false,
      reason: "runner",
      diagnostic: { code: "TypeError", operation: "start" },
    });
    expect(diagnosticText(startResponse)).not.toContain(secret);
    expect(diagnosticText(startResponse).length).toBeLessThan(256);

    writeProcessFrame(process.input, requestFrame(2, "turn"));
    const turnResponse = await readProcessFrame(process.output);
    expect(turnResponse).toEqual({
      id: 2,
      ok: false,
      reason: "runner",
      diagnostic: { code: "Error", operation: "turn" },
    });
    expect(diagnosticText(turnResponse)).not.toContain(secret);
    expect(diagnosticText(turnResponse).length).toBeLessThan(256);
  });
});
