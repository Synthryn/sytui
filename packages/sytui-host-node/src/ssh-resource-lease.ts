/** Stable compatibility key; lease ownership never trusts caller-provided markers. */
export const SSH_RESOURCE_LEASE = Symbol.for("sytui.ssh.remote-resource-lease");

const SSH_RESOURCE_LEASE_REGISTRY = Symbol.for("sytui.ssh.remote-resource-lease-registry");
const SSH_RESOURCE_LEASE_REGISTRY_BRAND = Symbol.for(
  "sytui.ssh.remote-resource-lease-registry-brand",
);
const SSH_RESOURCE_LEASE_BRAND = Symbol.for("sytui.ssh.remote-resource-lease-brand");

export interface SshResourceLease {
  readonly claimed: boolean;
  readonly retired: boolean;
  claim(owner: object): void;
  release(owner: object): void;
  retire(owner: object): void;
}

type LeaseRegistry = WeakMap<object, SshResourceLease> & {
  readonly [SSH_RESOURCE_LEASE_REGISTRY_BRAND]: true;
};

const leaseRegistry = getLeaseRegistry();

/** Reserve a caller resource for the host's internal session lease. */
export function ensureSshResourceLease(resource: object): SshResourceLease {
  const current = getLease(resource);
  if (current !== undefined) return current;

  let owner: object | null = null;
  let retired = false;
  const lease: SshResourceLease = {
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
  };
  Object.defineProperty(lease, SSH_RESOURCE_LEASE_BRAND, {
    configurable: false,
    enumerable: false,
    value: true,
    writable: false,
  });
  Object.freeze(lease);

  setLease(resource, lease);
  return lease;
}

/** Claim one resource for one session owner; the returned lease is idempotent. */
export function claimSshResourceLease(
  resource: object,
  owner: object,
  suppliedLease?: SshResourceLease,
): SshResourceLease {
  const current = getLease(resource);
  if (suppliedLease !== undefined && current !== suppliedLease) {
    throw new Error("SSH resource leases are host-owned");
  }
  const lease = current ?? ensureSshResourceLease(resource);
  lease.claim(owner);
  return lease;
}

function getLeaseRegistry(): LeaseRegistry {
  const root = globalThis as typeof globalThis & {
    [SSH_RESOURCE_LEASE_REGISTRY]?: unknown;
  };
  const descriptor = Object.getOwnPropertyDescriptor(root, SSH_RESOURCE_LEASE_REGISTRY);
  if (descriptor !== undefined) {
    if ("value" in descriptor && isLeaseRegistry(descriptor.value)) return descriptor.value;
    if (!descriptor.configurable) {
      throw new Error("SYTUI_SSH_RESOURCE_REGISTRY: occupied slot is not host-owned");
    }
  }

  const created = new WeakMap<object, SshResourceLease>();
  try {
    Object.defineProperty(created, SSH_RESOURCE_LEASE_REGISTRY_BRAND, {
      configurable: false,
      enumerable: false,
      value: true,
      writable: false,
    });
    Object.defineProperty(root, SSH_RESOURCE_LEASE_REGISTRY, {
      configurable: false,
      enumerable: false,
      value: created,
      writable: false,
    });
  } catch (cause: unknown) {
    throw new Error("SYTUI_SSH_RESOURCE_REGISTRY: could not install host-owned registry", {
      cause,
    });
  }
  if (!isLeaseRegistry(created)) {
    throw new Error("SYTUI_SSH_RESOURCE_REGISTRY: registry branding failed");
  }
  return created;
}

function isLeaseRegistry(value: unknown): value is LeaseRegistry {
  try {
    WeakMap.prototype.get.call(value, {});
    return (
      value !== null &&
      (typeof value === "object" || typeof value === "function") &&
      (value as { readonly [SSH_RESOURCE_LEASE_REGISTRY_BRAND]?: unknown })[
        SSH_RESOURCE_LEASE_REGISTRY_BRAND
      ] === true
    );
  } catch {
    return false;
  }
}

function getLease(resource: object): SshResourceLease | undefined {
  const value: unknown = WeakMap.prototype.get.call(leaseRegistry, resource);
  return isLeaseShape(value) ? value : undefined;
}

function setLease(resource: object, lease: SshResourceLease): void {
  WeakMap.prototype.set.call(leaseRegistry, resource, lease);
}

function isLeaseShape(value: unknown): value is SshResourceLease {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    (value as { readonly [SSH_RESOURCE_LEASE_BRAND]?: unknown })[SSH_RESOURCE_LEASE_BRAND] ===
      true &&
    typeof (value as { readonly claim?: unknown }).claim === "function" &&
    typeof (value as { readonly release?: unknown }).release === "function" &&
    typeof (value as { readonly retire?: unknown }).retire === "function"
  );
}
