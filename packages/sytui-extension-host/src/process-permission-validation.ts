import { type Stats } from "node:fs";

import type { NodeWorkerIdentity, NodeWorkerRuntime } from "./process-permission.ts";

export function isSha256Digest(value: string | undefined): value is string {
  return value !== undefined && /^[a-f0-9]{64}$/u.test(value);
}

export function parseLsofNumber(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  const parsed = /^0x[0-9a-f]+$/iu.test(trimmed)
    ? Number.parseInt(trimmed.slice(2), 16)
    : Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

export function parseNodeMajor(version: string): number | null {
  const match = /^(\d+)\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.exec(version);
  if (match?.[1] === undefined) return null;
  const major = Number(match[1]);
  return Number.isSafeInteger(major) ? major : null;
}

export function hasNodeFlag(help: string, flag: string): boolean {
  return help
    .split(/\r?\n/u)
    .some((line) => new RegExp(`^\\s*${flag}(?:[=,\\s]|$)`, "u").test(line));
}

export function isExecutableStats(stats: Stats): boolean {
  return (
    stats.isFile() &&
    Number.isSafeInteger(stats.dev) &&
    Number.isSafeInteger(stats.ino) &&
    Number.isSafeInteger(stats.size) &&
    Number.isSafeInteger(stats.mode) &&
    Number.isSafeInteger(stats.uid) &&
    Number.isSafeInteger(stats.gid) &&
    Number.isFinite(stats.mtimeMs) &&
    Number.isFinite(stats.ctimeMs)
  );
}

export function identityFromStats(stats: Stats, sha256: string): NodeWorkerIdentity {
  return {
    device: stats.dev,
    inode: stats.ino,
    size: stats.size,
    mode: stats.mode,
    uid: stats.uid,
    gid: stats.gid,
    modifiedMs: stats.mtimeMs,
    changedMs: stats.ctimeMs,
    sha256,
  };
}

export function sameNodeWorkerIdentity(
  left: NodeWorkerIdentity,
  right: NodeWorkerIdentity,
): boolean {
  return sameNodeWorkerMetadata(left, right) && left.sha256 === right.sha256;
}

export function sameNodeWorkerMetadata(
  left: NodeWorkerIdentity | Stats,
  right: NodeWorkerIdentity | Stats,
): boolean {
  const leftMetadata = nodeWorkerMetadata(left);
  const rightMetadata = nodeWorkerMetadata(right);
  return (
    leftMetadata.device === rightMetadata.device &&
    leftMetadata.inode === rightMetadata.inode &&
    leftMetadata.size === rightMetadata.size &&
    leftMetadata.mode === rightMetadata.mode &&
    leftMetadata.uid === rightMetadata.uid &&
    leftMetadata.gid === rightMetadata.gid &&
    leftMetadata.modifiedMs === rightMetadata.modifiedMs &&
    leftMetadata.changedMs === rightMetadata.changedMs
  );
}

function nodeWorkerMetadata(value: NodeWorkerIdentity | Stats): Omit<NodeWorkerIdentity, "sha256"> {
  if ("device" in value) {
    return {
      device: value.device,
      inode: value.inode,
      size: value.size,
      mode: value.mode,
      uid: value.uid,
      gid: value.gid,
      modifiedMs: value.modifiedMs,
      changedMs: value.changedMs,
    };
  }
  return {
    device: value.dev,
    inode: value.ino,
    size: value.size,
    mode: value.mode,
    uid: value.uid,
    gid: value.gid,
    modifiedMs: value.mtimeMs,
    changedMs: value.ctimeMs,
  };
}

export function detachNodeWorkerIdentity(identity: NodeWorkerIdentity): NodeWorkerIdentity {
  return {
    device: identity.device,
    inode: identity.inode,
    size: identity.size,
    mode: identity.mode,
    uid: identity.uid,
    gid: identity.gid,
    modifiedMs: identity.modifiedMs,
    changedMs: identity.changedMs,
    sha256: identity.sha256,
  };
}

export function detachNodeWorkerRuntime(runtime: NodeWorkerRuntime): NodeWorkerRuntime {
  return {
    executable: runtime.executable,
    version: runtime.version,
    permissionFlag: runtime.permissionFlag,
    identity: detachNodeWorkerIdentity(runtime.identity),
  };
}

export function freezeNodeWorkerRuntime(runtime: NodeWorkerRuntime): NodeWorkerRuntime {
  return Object.freeze({
    executable: runtime.executable,
    version: runtime.version,
    permissionFlag: runtime.permissionFlag,
    identity: Object.freeze(detachNodeWorkerIdentity(runtime.identity)),
  });
}
