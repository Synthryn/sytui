/** Legacy marker retained for source compatibility; it is not lease authority. */
export const SSH_RESOURCE_LEASE = Symbol("sytui.ssh.remote-resource-lease");

const SSH_RESOURCE_LEASE_REGISTRY = Symbol.for("sytui.ssh.remote-resource-lease-registry");

// Legitimate package copies share this immutable closure authority. A caller
// that executes arbitrary code before host admission remains outside the JS
// trust boundary; raw or mutable preseeded storage is never accepted.

export interface SshResourceLease {
  readonly claimed: boolean;
  readonly retired: boolean;
  claim(owner: object): void;
  release(owner: object): void;
  retire(owner: object): void;
}

interface LeaseAuthority {
  readonly get: (resource: object) => SshResourceLease | undefined;
  readonly ensure: (resource: object) => SshResourceLease;
}

const leaseAuthority = getLeaseAuthority();

/** Reserve a caller resource for the host's internal session lease. */
export function ensureSshResourceLease(resource: object): SshResourceLease {
  return leaseAuthority.ensure(resource);
}

/** Claim one resource for one session owner; the returned lease is idempotent. */
export function claimSshResourceLease(
  resource: object,
  owner: object,
  suppliedLease?: SshResourceLease,
): SshResourceLease {
  const current = leaseAuthority.get(resource);
  if (suppliedLease !== undefined && current !== suppliedLease) {
    throw new Error("SSH resource leases are host-owned");
  }
  const lease = current ?? leaseAuthority.ensure(resource);
  lease.claim(owner);
  return lease;
}

function getLeaseAuthority(): LeaseAuthority {
  const root = globalThis as typeof globalThis & {
    [SSH_RESOURCE_LEASE_REGISTRY]?: unknown;
  };
  const descriptor = Object.getOwnPropertyDescriptor(root, SSH_RESOURCE_LEASE_REGISTRY);
  if (descriptor !== undefined) {
    if ("value" in descriptor && isLeaseAuthority(descriptor.value)) return descriptor.value;
    if (!descriptor.configurable) {
      throw new Error("SYTUI_SSH_RESOURCE_REGISTRY: occupied slot is not host-owned");
    }
  }

  const resources = new WeakMap<object, SshResourceLease>();
  const authority: LeaseAuthority = Object.freeze({
    get: (resource: object) => resources.get(resource),
    ensure: (resource: object) => {
      const current = resources.get(resource);
      if (current !== undefined) return current;
      const lease = createLease();
      resources.set(resource, lease);
      return lease;
    },
  });
  try {
    Object.defineProperty(root, SSH_RESOURCE_LEASE_REGISTRY, {
      configurable: false,
      enumerable: false,
      value: authority,
      writable: false,
    });
  } catch (cause: unknown) {
    throw new Error("SYTUI_SSH_RESOURCE_REGISTRY: could not install host-owned authority", {
      cause,
    });
  }
  return authority;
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

function isLeaseAuthority(value: unknown): value is LeaseAuthority {
  if (value === null || typeof value !== "object" || !Object.isFrozen(value)) return false;
  const candidate = value as { readonly get?: unknown; readonly ensure?: unknown };
  return typeof candidate.get === "function" && typeof candidate.ensure === "function";
}
