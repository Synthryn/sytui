import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { constants, openSync, readSync } from "node:fs";
import {
  PRIVATE_RUNTIME_NOFOLLOW,
  consumeCleanupBudget,
  closePrivateRuntimeDescriptor,
  isErrno,
  type CleanupBudget,
} from "./private-runtime-shared.ts";
import { decodeProcessOutput, decodeUtf8, encodeUtf8 } from "./trusted-bytes.ts";

const REFLECT_APPLY = Reflect.apply;
const OBJECT_GET_OWN_PROPERTY_DESCRIPTOR = Object.getOwnPropertyDescriptor;
const OBJECT_HAS_OWN = Object.hasOwn;
const OBJECT_GET_PROTOTYPE_OF: (value: object) => object = Object.getPrototypeOf;
const HASH_FACTORY = createHash;
const HASH_PROBE = HASH_FACTORY("sha256");
const HASH_PROTOTYPE: object = OBJECT_GET_PROTOTYPE_OF(HASH_PROBE);
type Hash = ReturnType<typeof createHash>;
const HASH_UPDATE = captureMethod<Hash, [Uint8Array], Hash>(HASH_PROTOTYPE, "update");
const HASH_DIGEST = captureMethod<Hash, ["hex"], string>(HASH_PROTOTYPE, "digest");
const NODE_WORKER_PROBE_TIMEOUT_MS = 2_000;
const NODE_WORKER_PROBE_MAX_BUFFER = 64 * 1024;
const NODE_WORKER_ENV = {
  NODE_NO_WARNINGS: "1",
  NODE_OPTIONS: "",
  PATH: "/usr/bin:/bin",
};

export interface PrivateRuntimeProcessOwner {
  readonly pid: number;
  readonly startToken: string;
}

export type PrivateRuntimeProcessStatus = "live" | "dead" | "reused" | "unknown";

type ProcessStartTokenStatus =
  | Readonly<{ readonly kind: "live"; readonly token: string }>
  | Readonly<{ readonly kind: "dead" }>
  | Readonly<{ readonly kind: "unknown" }>;

export function privateRuntimeProcessStartToken(
  pid: number,
  budget: CleanupBudget | null = null,
): string | null {
  const status = processStartTokenStatus(pid, budget);
  return status.kind === "live" ? status.token : null;
}

export function privateRuntimeProcessStatus(
  owner: PrivateRuntimeProcessOwner,
  budget: CleanupBudget,
): PrivateRuntimeProcessStatus {
  const first = processStartTokenStatus(owner.pid, budget);
  if (first.kind === "dead") return "dead";
  if (first.kind !== "live") return "unknown";
  if (first.token === owner.startToken) return "live";

  const second = processStartTokenStatus(owner.pid, budget);
  if (second.kind === "dead") return "dead";
  if (second.kind !== "live" || second.token === owner.startToken || second.token !== first.token)
    return "unknown";
  return "reused";
}

function processStartTokenStatus(
  pid: number,
  budget: CleanupBudget | null,
): ProcessStartTokenStatus {
  if (process.platform === "linux") {
    try {
      const token = linuxProcessStartToken(readLinuxProcessStat(pid, budget));
      return token === null ? { kind: "unknown" } : { kind: "live", token };
    } catch (cause: unknown) {
      return isErrno(cause, "ENOENT") ? { kind: "dead" } : { kind: "unknown" };
    }
  }
  if (process.platform === "darwin") {
    const timeout = darwinProbeTimeout(budget);
    if (timeout === null) return { kind: "unknown" };
    let result: ReturnType<typeof spawnSync>;
    try {
      if (budget !== null) consumeCleanupBudget(budget);
      result = spawnSync("/bin/ps", ["-p", String(pid), "-o", "lstart="], {
        cwd: "/",
        env: { ...NODE_WORKER_ENV, LC_ALL: "C" },
        timeout,
        maxBuffer: NODE_WORKER_PROBE_MAX_BUFFER,
        windowsHide: true,
      });
    } catch {
      return { kind: "unknown" };
    }
    if (result.error !== undefined) return { kind: "unknown" };
    if (result.status === 1) return { kind: "dead" };
    if (result.status !== 0) return { kind: "unknown" };
    const output = decodeProcessOutput(result.stdout)?.trim();
    if (output === undefined || output.length === 0) return { kind: "unknown" };
    const hash = HASH_FACTORY("sha256");
    REFLECT_APPLY(HASH_UPDATE, hash, [encodeUtf8(output)]);
    return { kind: "live", token: REFLECT_APPLY(HASH_DIGEST, hash, ["hex"]) };
  }
  return { kind: "unknown" };
}

function darwinProbeTimeout(budget: CleanupBudget | null): number | null {
  if (budget === null) return NODE_WORKER_PROBE_TIMEOUT_MS;
  const remaining = budget.deadline - process.hrtime.bigint();
  if (remaining <= 0n || budget.work >= budget.maxWork) return null;
  const milliseconds = Number(remaining / 1_000_000n);
  return milliseconds > 0 ? Math.min(NODE_WORKER_PROBE_TIMEOUT_MS, milliseconds) : null;
}

function readLinuxProcessStat(pid: number, budget: CleanupBudget | null): string {
  if (budget !== null) consumeCleanupBudget(budget);
  const descriptor = openSync(
    `/proc/${String(pid)}/stat`,
    constants.O_RDONLY | PRIVATE_RUNTIME_NOFOLLOW,
  );
  try {
    const bytes = new Uint8Array(4_096);
    const count = readSync(descriptor, bytes, 0, bytes.byteLength, 0);
    return decodeUtf8(bytes.subarray(0, count));
  } finally {
    closePrivateRuntimeDescriptor(descriptor);
  }
}

function linuxProcessStartToken(value: string): string | null {
  const commandEnd = value.lastIndexOf(")");
  if (commandEnd < 0) return null;
  const fields = value
    .slice(commandEnd + 2)
    .trim()
    .split(/\s+/u);
  const startTime = fields[19];
  return startTime !== undefined && /^\d+$/u.test(startTime) ? startTime : null;
}

type CapturedMethod<Receiver, Arguments extends readonly unknown[], Result> = (
  this: Receiver,
  ...arguments_: Arguments
) => Result;

function captureMethod<Receiver, Arguments extends readonly unknown[], Result>(
  prototype: object,
  key: PropertyKey,
): CapturedMethod<Receiver, Arguments, Result> {
  const descriptor = OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(prototype, key);
  if (descriptor === undefined || !OBJECT_HAS_OWN(descriptor, "value"))
    throw new TypeError("required intrinsic method is unavailable");
  const candidate: unknown = descriptor.value;
  if (!isCapturedMethod<Receiver, Arguments, Result>(candidate))
    throw new TypeError("required intrinsic method is unavailable");
  return candidate;
}

function isCapturedMethod<Receiver, Arguments extends readonly unknown[], Result>(
  value: unknown,
): value is CapturedMethod<Receiver, Arguments, Result> {
  return typeof value === "function";
}
