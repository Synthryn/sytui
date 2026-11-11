/** Private resource marker key; its value is a module-local token. */
export const SSH_RESOURCE_LEASE = Symbol.for("sytui.ssh.remote-resource-lease");

const LEGACY_REGISTRY_KEY = Symbol.for("sytui.ssh.remote-resource-lease-registry");
const MODULE_LEASE_TOKEN = Object.freeze({});
const LOCAL_LEASES = new WeakMap<object, SshResourceLease>();

export interface SshResourceLease {
  readonly claimed: boolean;
  readonly retired: boolean;
  claim(owner: object): void;
  release(owner: object): void;
  retire(owner: object): void;
}

assertNoLegacyRegistryPreseed();

/** Reserve a caller resource for the host's internal session lease. */
export function ensureSshResourceLease(resource: object): SshResourceLease {
  ensureResourceMarker(resource);
  const current = LOCAL_LEASES.get(resource);
  if (current !== undefined) return current;
  const lease = createLease();
  LOCAL_LEASES.set(resource, lease);
  return lease;
}

/** Claim one resource for one session owner; the returned lease is idempotent. */
export function claimSshResourceLease(
  resource: object,
  owner: object,
  suppliedLease?: SshResourceLease,
): SshResourceLease {
  const lease = ensureSshResourceLease(resource);
  if (suppliedLease !== undefined && suppliedLease !== lease) {
    throw new Error("SSH resource leases are host-owned");
  }
  lease.claim(owner);
  return lease;
}

function ensureResourceMarker(resource: object): void {
  const descriptor = Object.getOwnPropertyDescriptor(resource, SSH_RESOURCE_LEASE);
  if (descriptor !== undefined) {
    if ("value" in descriptor && descriptor.value === MODULE_LEASE_TOKEN) return;
    throw new Error("SSH resource has a foreign lease marker");
  }
  try {
    if (SSH_RESOURCE_LEASE in resource) {
      throw new Error("SSH resource has a foreign lease marker");
    }
    Object.defineProperty(resource, SSH_RESOURCE_LEASE, {
      configurable: false,
      enumerable: false,
      value: MODULE_LEASE_TOKEN,
      writable: false,
    });
  } catch (cause: unknown) {
    if (cause instanceof Error && cause.message === "SSH resource has a foreign lease marker") {
      throw cause;
    }
    throw new Error("SSH resource cannot install a host-owned lease marker", { cause });
  }
}

function createLease(): SshResourceLease {
  let owner: object | null = null;
  let retired = false;
  return Object.freeze({
    get claimed(): boolean {
      return owner !== null;
    },
    get retired(): boolean {
      return retired;
    },
    claim(nextOwner: object): void {
      if (retired) throw new Error("SSH resource has been retired");
      if (owner !== null && owner !== nextOwner) {
        throw new Error("SSH resource is already leased");
      }
      owner = nextOwner;
    },
    release(previousOwner: object): void {
      if (owner === previousOwner) owner = null;
    },
    retire(previousOwner: object): void {
      if (owner !== null && owner !== previousOwner) {
        throw new Error("SSH resource is leased by another owner");
      }
      retired = true;
      owner = null;
    },
  });
}

function assertNoLegacyRegistryPreseed(): void {
  if (Object.getOwnPropertyDescriptor(globalThis, LEGACY_REGISTRY_KEY) !== undefined) {
    throw new Error("SYTUI_SSH_RESOURCE_REGISTRY: occupied slot is not host-owned");
  }
}
