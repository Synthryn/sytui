import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join, resolve as resolvePath } from "node:path";

import { packageRoot } from "./package-root.ts";
import {
  collectNativeTestReadinessReceipts,
  type NativeTestReadinessOptions,
  type NativeTestReadinessStream,
} from "./native-test-readiness.ts";

import {
  assertRegularFile,
  digest,
  HELPER_PROTOCOL_REVISION,
  isRecord,
  isResponse,
  NativeTestHelperError,
  readProvenance,
  realpath,
  validateHandshake,
  type NativeTestHelperResponse,
} from "./native-test-helper-provenance.ts";

export type { NativeTestHelperResponse } from "./native-test-helper-provenance.ts";

export {
  collectNativeTestReadinessReceipts,
  NATIVE_TEST_READINESS_SCHEMA,
  type NativeTestReadinessOptions,
  type NativeTestFinalizedReadinessReceipt,
  type NativeTestReadinessReceipt,
  type NativeTestReadinessReceiptPage,
  type NativeTestReadinessStream,
  type NativeTestWorkerCompletionPhases,
} from "./native-test-readiness.ts";

const PACKAGE_ROOT = packageRoot();
const REPOSITORY_ROOT = resolvePath(PACKAGE_ROOT, "../..");
const EXECUTABLE =
  process.platform === "win32" ? "sytui-native-test.exe" : "sytui-native-test";
const MAX_HANDSHAKE_BYTES = 64 * 1024;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_STDERR_BYTES = 64 * 1024;
const MAX_ARTIFACT_BYTES = 128 * 1024 * 1024;
const MAX_PROVENANCE_BYTES = 64 * 1024;
const MAX_REQUESTS = 1_000_000;
const ENVELOPE_FIELDS = new Set([
  "requestId",
  "request_id",
  "op",
  "operation",
  "protocol",
  "protocolRevision",
  "protocol_revision",
  "buildDigest",
  "build_digest",
  "sessionId",
  "session_id",
]);

export interface NativeTestHelper {
  readonly buildDigest: string;
  readonly artifactHash: string;
  readonly sessionId: string | undefined;
  request(
    operation: string,
    payload?: Readonly<Record<string, unknown>>,
  ): Promise<NativeTestHelperResponse>;
  readinessReceipts(
    options?: NativeTestReadinessOptions,
  ): Promise<NativeTestReadinessStream>;
  send(envelope: unknown): Promise<NativeTestHelperResponse>;
  close(): Promise<void>;
}

export { NativeTestHelperError } from "./native-test-helper-provenance.ts";

export interface NativeTestHelperLocation {
  readonly profile?: "debug" | "release";
  /** The cargo `--target` triple, when the helper was built for one. */
  readonly target?: string;
  /** The cargo target directory; relative paths resolve against the repository root. */
  readonly targetDirectory?: string;
}

/** Start the one canonical, build-attested helper without loading a test addon. */
export async function createNativeTestHelper(
  location: NativeTestHelperLocation = {},
): Promise<NativeTestHelper> {
  const PROFILE = location.profile ?? "debug";
  const TARGET = location.target;
  const DEFAULT_ARTIFACT = join(
    resolvePath(REPOSITORY_ROOT, location.targetDirectory ?? "target"),
    ...(TARGET === undefined ? [] : [TARGET]),
    PROFILE,
    EXECUTABLE,
  );
  assertRegularFile(DEFAULT_ARTIFACT, "native test helper", MAX_ARTIFACT_BYTES);
  const artifact = realpath(DEFAULT_ARTIFACT, "native test helper");
  const provenancePath = `${artifact}.provenance.json`;
  assertRegularFile(
    provenancePath,
    "native test helper provenance",
    MAX_PROVENANCE_BYTES,
  );
  const provenance = readProvenance(provenancePath, TARGET, PROFILE);
  if (provenance.artifact !== artifact || provenance.profile !== PROFILE) {
    throw new NativeTestHelperError(
      "helper provenance does not name the canonical artifact",
    );
  }
  const metadata = statSync(artifact);
  if (!metadata.isFile() || metadata.size !== provenance.bytes) {
    throw new NativeTestHelperError(
      "helper artifact size does not match provenance",
    );
  }
  const bytes = readFileSync(artifact);
  if (digest(bytes) !== provenance.sha256) {
    throw new NativeTestHelperError(
      "helper artifact digest does not match provenance",
    );
  }
  const transport = new HelperTransport(artifact);
  try {
    const handshake = await transport.readHandshake();
    validateHandshake(handshake, provenance, MAX_RESPONSE_BYTES);
    return transport.bind(provenance.buildDigest, provenance.sha256);
  } catch (cause: unknown) {
    await transport.close();
    if (cause instanceof NativeTestHelperError) throw cause;
    throw new NativeTestHelperError(
      `helper startup failed (${cause instanceof Error ? cause.message : "unknown error"})`,
    );
  }
}

class HelperTransport {
  readonly #child: ChildProcessWithoutNullStreams;
  readonly #iterator: AsyncIterator<Uint8Array>;
  #buffer = Buffer.alloc(0);
  #busy = false;
  #closed = false;
  #nextRequest = 1;
  #sessionId: string | undefined;
  #stderr = "";

  constructor(artifact: string) {
    this.#child = spawn(artifact, [], {
      cwd: REPOSITORY_ROOT,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.#iterator = this.#child.stdout[Symbol.asyncIterator]();
    this.#child.stderr.setEncoding("utf8");
    this.#child.stderr.on("data", (chunk: string) => {
      if (this.#stderr.length < MAX_STDERR_BYTES) {
        this.#stderr += chunk.slice(0, MAX_STDERR_BYTES - this.#stderr.length);
      }
    });
  }

  async readHandshake(): Promise<Readonly<Record<string, unknown>>> {
    const value = await this.#readJson(MAX_HANDSHAKE_BYTES);
    if (!isRecord(value))
      throw new NativeTestHelperError("helper handshake is not an object");
    return value;
  }

  bind(buildDigest: string, artifactHash: string): NativeTestHelper {
    const sessionId = (): string | undefined => this.#sessionId;
    const request = (
      operation: string,
      payload: Readonly<Record<string, unknown>> = {},
    ): Promise<NativeTestHelperResponse> => {
      if (
        typeof operation !== "string" ||
        operation.length === 0 ||
        operation.length > 64
      ) {
        return Promise.reject(
          new NativeTestHelperError("helper operation is invalid"),
        );
      }
      if (Object.keys(payload).some((key) => ENVELOPE_FIELDS.has(key))) {
        return Promise.reject(
          new NativeTestHelperError(
            "helper payload contains an envelope field",
          ),
        );
      }
      if (this.#nextRequest > MAX_REQUESTS) {
        return Promise.reject(
          new NativeTestHelperError("helper request budget is exhausted"),
        );
      }
      const requestId = String(this.#nextRequest++);
      const operationResponse = this.send({
        ...payload,
        requestId,
        op: operation,
        protocol: "sytui-native-test",
        protocolRevision: HELPER_PROTOCOL_REVISION,
        buildDigest,
        ...(this.#sessionId === undefined
          ? {}
          : { sessionId: this.#sessionId, sessionGeneration: this.#sessionId }),
      });
      return operationResponse.then((response) => {
        if (
          response.requestId !== undefined &&
          response.requestId !== requestId
        ) {
          throw new NativeTestHelperError(
            "helper response request ID does not match",
          );
        }
        return response;
      });
    };
    const readinessReceipts = (
      options?: NativeTestReadinessOptions,
    ): Promise<NativeTestReadinessStream> =>
      collectNativeTestReadinessReceipts(
        request,
        buildDigest,
        artifactHash,
        options,
      );
    return Object.freeze({
      buildDigest,
      artifactHash,
      get sessionId(): string | undefined {
        return sessionId();
      },
      request,
      readinessReceipts,
      send: (envelope: unknown): Promise<NativeTestHelperResponse> =>
        this.send(envelope),
      close: (): Promise<void> => this.close(),
    });
  }

  async send(envelope: unknown): Promise<NativeTestHelperResponse> {
    if (this.#closed) throw new NativeTestHelperError("helper is closed");
    if (this.#busy)
      throw new NativeTestHelperError("helper already has an active request");
    let line: string;
    try {
      line = `${JSON.stringify(envelope)}\n`;
    } catch (cause: unknown) {
      throw new NativeTestHelperError(
        `helper request is not JSON (${cause instanceof Error ? cause.message : "encode failed"})`,
      );
    }
    if (Buffer.byteLength(line) > 1024 * 1024) {
      throw new NativeTestHelperError("helper request exceeds its byte limit");
    }
    this.#busy = true;
    try {
      await write(this.#child, line);
      const value = await this.#readJson(MAX_RESPONSE_BYTES);
      if (!isResponse(value))
        throw new NativeTestHelperError("helper response is malformed");
      const result = value.result;
      if (value.ok && isRecord(result)) {
        const sessionId = result.sessionId;
        if (typeof sessionId === "string") this.#sessionId = sessionId;
        if (result.disposed === true) this.#sessionId = undefined;
      }
      return value;
    } finally {
      this.#busy = false;
    }
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#child.stdin.end();
    if (this.#child.exitCode !== null) return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#child.kill();
        reject(
          new NativeTestHelperError("helper did not exit after stdin closed"),
        );
      }, 5_000);
      timer.unref();
      this.#child.once("exit", (code, signal) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else {
          reject(
            new NativeTestHelperError(
              `helper exited with ${String(code ?? signal)}${this.#stderr === "" ? "" : `: ${this.#stderr.trim()}`}`,
            ),
          );
        }
      });
      this.#child.once("error", (cause) => {
        clearTimeout(timer);
        reject(
          new NativeTestHelperError(
            `helper process failed (${cause instanceof Error ? cause.message : "unknown error"})`,
          ),
        );
      });
    });
  }

  async #readJson(maximum: number): Promise<unknown> {
    for (;;) {
      const newline = this.#buffer.indexOf(0x0a);
      if (newline !== -1) {
        if (newline > maximum)
          throw new NativeTestHelperError("helper response exceeds its bound");
        const line = this.#buffer.subarray(0, newline);
        this.#buffer = this.#buffer.subarray(newline + 1);
        try {
          return JSON.parse(line.toString("utf8")) as unknown;
        } catch (cause: unknown) {
          throw new NativeTestHelperError(
            `helper response is invalid JSON (${cause instanceof Error ? cause.message : "parse failed"})`,
          );
        }
      }
      if (this.#buffer.byteLength > maximum) {
        throw new NativeTestHelperError("helper response exceeds its bound");
      }
      const chunk = await this.#iterator.next();
      if (chunk.done) {
        throw new NativeTestHelperError(
          `helper closed before responding${this.#stderr === "" ? "" : `: ${this.#stderr.trim()}`}`,
        );
      }
      this.#buffer = Buffer.concat([this.#buffer, Buffer.from(chunk.value)]);
    }
  }
}

function write(
  child: ChildProcessWithoutNullStreams,
  line: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    child.stdin.write(line, "utf8", (cause) => {
      if (cause === null || cause === undefined) resolve();
      else
        reject(
          new NativeTestHelperError(
            `helper request write failed (${cause.message})`,
          ),
        );
    });
  });
}
