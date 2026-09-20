import { createHash } from "node:crypto";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE_ROOT = resolvePath(dirname(fileURLToPath(import.meta.url)), "..");
const REPOSITORY_ROOT = resolvePath(PACKAGE_ROOT, "../..");
const PROFILE = process.env.SYTUI_NATIVE_TEST_PROFILE === "release" ? "release" : "debug";
const TARGET = process.env.CARGO_BUILD_TARGET?.trim();
const TARGET_ROOT = resolvePath(REPOSITORY_ROOT, process.env.CARGO_TARGET_DIR?.trim() || "target");
const EXECUTABLE = process.platform === "win32" ? "sytui-native-test.exe" : "sytui-native-test";
const DEFAULT_ARTIFACT = join(
  TARGET_ROOT,
  ...(TARGET === undefined ? [] : [TARGET]),
  PROFILE,
  EXECUTABLE,
);
const MAX_HANDSHAKE_BYTES = 64 * 1024;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_STDERR_BYTES = 64 * 1024;
const MAX_ARTIFACT_BYTES = 128 * 1024 * 1024;
const MAX_PROVENANCE_BYTES = 64 * 1024;
const MAX_REQUESTS = 1_000_000;
const HELPER_PROTOCOL_REVISION = Object.freeze({ major: 0, minor: 2 });
const SHA256 = /^[a-f0-9]{64}$/u;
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

export interface NativeTestHelperResponse {
  readonly requestId?: string;
  readonly ok: boolean;
  readonly result?: unknown;
  readonly error?: Readonly<Record<string, unknown>>;
}

export interface NativeTestHelper {
  readonly buildDigest: string;
  readonly sessionId: string | undefined;
  request(
    operation: string,
    payload?: Readonly<Record<string, unknown>>,
  ): Promise<NativeTestHelperResponse>;
  send(envelope: unknown): Promise<NativeTestHelperResponse>;
  close(): Promise<void>;
}

interface HelperProvenance {
  readonly artifact: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly buildDigest: string;
  readonly sourceDigest: string;
  readonly compilerVersion: string;
  readonly compilerDigest: string;
  readonly target: string;
  readonly profile: "debug" | "release";
  readonly cargoArgs: readonly string[];
}

export class NativeTestHelperError extends Error {
  readonly code = "SYTUI_NATIVE_TEST_HELPER_INVALID" as const;

  constructor(message: string) {
    super(`SYTUI_NATIVE_TEST_HELPER_INVALID: ${message}`);
    this.name = "NativeTestHelperError";
  }
}

/** Start the one canonical, build-attested helper without loading a test addon. */
export async function createNativeTestHelper(): Promise<NativeTestHelper> {
  assertRegularFile(DEFAULT_ARTIFACT, "native test helper", MAX_ARTIFACT_BYTES);
  const artifact = realpath(DEFAULT_ARTIFACT, "native test helper");
  const provenancePath = `${artifact}.provenance.json`;
  assertRegularFile(provenancePath, "native test helper provenance", MAX_PROVENANCE_BYTES);
  const provenance = readProvenance(provenancePath);
  if (provenance.artifact !== artifact || provenance.profile !== PROFILE) {
    throw new NativeTestHelperError("helper provenance does not name the canonical artifact");
  }
  const metadata = statSync(artifact);
  if (!metadata.isFile() || metadata.size !== provenance.bytes) {
    throw new NativeTestHelperError("helper artifact size does not match provenance");
  }
  const bytes = readFileSync(artifact);
  if (digest(bytes) !== provenance.sha256) {
    throw new NativeTestHelperError("helper artifact digest does not match provenance");
  }
  const transport = new HelperTransport(artifact);
  try {
    const handshake = await transport.readHandshake();
    validateHandshake(handshake, provenance);
    return transport.bind(provenance.buildDigest);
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
    this.#child = spawn(artifact, [], { cwd: REPOSITORY_ROOT, stdio: ["pipe", "pipe", "pipe"] });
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
    if (!isRecord(value)) throw new NativeTestHelperError("helper handshake is not an object");
    return value;
  }

  bind(buildDigest: string): NativeTestHelper {
    const sessionId = (): string | undefined => this.#sessionId;
    const request = (
      operation: string,
      payload: Readonly<Record<string, unknown>> = {},
    ): Promise<NativeTestHelperResponse> => {
      if (typeof operation !== "string" || operation.length === 0 || operation.length > 64) {
        return Promise.reject(new NativeTestHelperError("helper operation is invalid"));
      }
      if (Object.keys(payload).some((key) => ENVELOPE_FIELDS.has(key))) {
        return Promise.reject(
          new NativeTestHelperError("helper payload contains an envelope field"),
        );
      }
      if (this.#nextRequest > MAX_REQUESTS) {
        return Promise.reject(new NativeTestHelperError("helper request budget is exhausted"));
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
        if (response.requestId !== undefined && response.requestId !== requestId) {
          throw new NativeTestHelperError("helper response request ID does not match");
        }
        return response;
      });
    };
    return Object.freeze({
      buildDigest,
      get sessionId(): string | undefined {
        return sessionId();
      },
      request,
      send: (envelope: unknown): Promise<NativeTestHelperResponse> => this.send(envelope),
      close: (): Promise<void> => this.close(),
    });
  }

  async send(envelope: unknown): Promise<NativeTestHelperResponse> {
    if (this.#closed) throw new NativeTestHelperError("helper is closed");
    if (this.#busy) throw new NativeTestHelperError("helper already has an active request");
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
      if (!isResponse(value)) throw new NativeTestHelperError("helper response is malformed");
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
        reject(new NativeTestHelperError("helper did not exit after stdin closed"));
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
        if (newline > maximum) throw new NativeTestHelperError("helper response exceeds its bound");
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

function readProvenance(path: string): HelperProvenance {
  const canonical = realpath(path, "native test helper provenance");
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(canonical, "utf8")) as unknown;
  } catch (cause: unknown) {
    throw new NativeTestHelperError(
      `helper provenance is invalid (${cause instanceof Error ? cause.message : "read failed"})`,
    );
  }
  if (
    !isRecord(value) ||
    value.schema !== "sytui.native-test-helper:0.1" ||
    typeof value.artifact !== "string" ||
    typeof value.sha256 !== "string" ||
    !SHA256.test(value.sha256) ||
    typeof value.bytes !== "number" ||
    !Number.isSafeInteger(value.bytes) ||
    value.bytes <= 0 ||
    typeof value.buildDigest !== "string" ||
    !SHA256.test(value.buildDigest) ||
    typeof value.sourceDigest !== "string" ||
    !SHA256.test(value.sourceDigest) ||
    typeof value.compilerVersion !== "string" ||
    value.compilerVersion.length === 0 ||
    value.compilerVersion.length > 256 ||
    typeof value.compilerDigest !== "string" ||
    !SHA256.test(value.compilerDigest) ||
    typeof value.target !== "string" ||
    (value.profile !== "debug" && value.profile !== "release") ||
    !isStringArray(value.cargoArgs) ||
    JSON.stringify(value.cargoArgs) !== JSON.stringify(expectedCargoArgs()) ||
    value.protocol !== "sytui-native-test" ||
    !isProtocolRevision(value.protocolRevision) ||
    value.productionPackageExcluded !== true
  ) {
    throw new NativeTestHelperError("helper provenance envelope is malformed");
  }
  return {
    artifact: value.artifact,
    sha256: value.sha256,
    bytes: value.bytes,
    buildDigest: value.buildDigest,
    sourceDigest: value.sourceDigest,
    compilerVersion: value.compilerVersion,
    compilerDigest: value.compilerDigest,
    target: value.target,
    profile: value.profile,
    cargoArgs: value.cargoArgs,
  };
}

function validateHandshake(
  value: Readonly<Record<string, unknown>>,
  provenance: HelperProvenance,
): void {
  const artifact = value.artifact;
  const build = value.build;
  const revision = value.protocolRevision;
  const limits = value.limits;
  if (
    value.kind !== "ready" ||
    value.protocol !== "sytui-native-test" ||
    value.buildDigest !== provenance.buildDigest ||
    !isRecord(artifact) ||
    artifact.kind !== "executable" ||
    artifact.digest !== provenance.sha256 ||
    artifact.bytes !== provenance.bytes ||
    !isRecord(build) ||
    build.digest !== provenance.buildDigest ||
    build.sourceDigest !== provenance.sourceDigest ||
    build.compilerVersion !== provenance.compilerVersion ||
    build.compilerDigest !== provenance.compilerDigest ||
    build.target !== provenance.target ||
    build.profile !== provenance.profile ||
    !isRecord(revision) ||
    revision.major !== 0 ||
    revision.minor !== HELPER_PROTOCOL_REVISION.minor ||
    !isRecord(limits) ||
    limits.maxRequestBytes !== 1024 * 1024 ||
    limits.maxResponseBytes !== MAX_RESPONSE_BYTES
  ) {
    throw new NativeTestHelperError("helper handshake does not match build provenance");
  }
}

function expectedCargoArgs(): readonly string[] {
  return [
    "build",
    "--locked",
    "--no-default-features",
    "--package",
    "sytui-native-test",
    ...(TARGET === undefined ? [] : ["--target", TARGET]),
    ...(PROFILE === "release" ? ["--release"] : []),
  ];
}

function isProtocolRevision(value: unknown): boolean {
  return (
    isRecord(value) &&
    value.major === HELPER_PROTOCOL_REVISION.major &&
    value.minor === HELPER_PROTOCOL_REVISION.minor
  );
}

function realpath(path: string, label: string): string {
  try {
    return realpathSync(path);
  } catch (cause: unknown) {
    throw new NativeTestHelperError(
      `${label} is unavailable (${cause instanceof Error ? cause.message : "read failed"})`,
    );
  }
}

function assertRegularFile(path: string, label: string, maximum: number): void {
  let metadata: ReturnType<typeof lstatSync>;
  try {
    metadata = lstatSync(path);
  } catch (cause: unknown) {
    throw new NativeTestHelperError(
      `${label} is unavailable (${cause instanceof Error ? cause.message : "read failed"})`,
    );
  }
  if (
    !metadata.isFile() ||
    metadata.isSymbolicLink() ||
    metadata.size <= 0 ||
    metadata.size > maximum
  ) {
    throw new NativeTestHelperError(`${label} must be a bounded regular file`);
  }
}

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

function isResponse(value: unknown): value is NativeTestHelperResponse {
  return (
    isRecord(value) &&
    typeof value.ok === "boolean" &&
    (value.requestId === undefined || typeof value.requestId === "string") &&
    (value.ok ? "result" in value && value.error === undefined : isRecord(value.error))
  );
}

function write(child: ChildProcessWithoutNullStreams, line: string): Promise<void> {
  return new Promise((resolve, reject) => {
    child.stdin.write(line, "utf8", (cause) => {
      if (cause === null || cause === undefined) resolve();
      else reject(new NativeTestHelperError(`helper request write failed (${cause.message})`));
    });
  });
}
