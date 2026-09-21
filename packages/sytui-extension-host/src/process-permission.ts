export interface NodePermissionOptions {
  readonly allowFsRead?: readonly string[];
  readonly allowChildProcess?: boolean;
}

export interface NodeWorkerRuntime {
  readonly executable: string;
  readonly version: string;
  readonly permissionFlag: "--permission" | "--experimental-permission";
  readonly identity: NodeWorkerIdentity;
}

/** Kernel-visible identity captured before a worker is admitted. */
export interface NodeWorkerIdentity {
  readonly device: number;
  readonly inode: number;
  readonly size: number;
  readonly mode: number;
  readonly uid: number;
  readonly gid: number;
  readonly modifiedMs: number;
  readonly changedMs: number;
  readonly sha256: string;
}

export {
  nodePermissionArguments,
  nodePermissionArgumentsFor,
  nodePermissionArgumentsForTrusted,
  resolveNodeWorkerRuntime,
  resolveTrustedNodeWorkerRuntime,
} from "./process-permission-resolution.ts";
export {
  openNodeWorkerExecutable,
  verifyDarwinNodeWorkerProcessIdentity,
  verifyNodeWorkerIdentity,
  verifyNodeWorkerMetadata,
  verifyNodeWorkerProcessIdentity,
} from "./process-permission-trust.ts";
