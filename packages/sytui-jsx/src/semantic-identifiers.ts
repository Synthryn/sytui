import { SemanticInputError } from "./semantic-errors.ts";
import { stringValue } from "./semantic-values.ts";
import type { UIElement, UIPropValue } from "./types.ts";

export const UINT64_MAX = 18_446_744_073_709_551_615n;

const DECIMAL_PATTERN = /^(?:0|[1-9][0-9]*)$/u;

export interface NodeIdentityInput {
  readonly key: string | null;
  readonly props: Readonly<{ readonly id?: UIPropValue }>;
}

export function nodeIdFor(
  element: NodeIdentityInput,
  path: string,
  parentScope: string,
  usedNodeIds: Set<string>,
): string {
  const supplied = element.props.id;
  return supplied === undefined
    ? nodeIdFromSeed(
        element.key === null ? `node:path:${path}` : `node:key:${parentScope}:${element.key}`,
        usedNodeIds,
      )
    : identifierValue(supplied, "node ID", usedNodeIds);
}

export function identifierValue(value: UIPropValue, label: string, used?: Set<string>): string {
  const raw =
    typeof value === "bigint"
      ? String(value)
      : typeof value === "number"
        ? String(value)
        : stringValue(value);
  if (raw === null || raw.length === 0 || raw.length > 128)
    throw new SemanticInputError(`${label} must be bounded`);
  const normalized = DECIMAL_PATTERN.test(raw) ? String(BigInt(raw)) : hashIdentifier(raw);
  if (BigInt(normalized) > UINT64_MAX)
    throw new SemanticInputError(`${label} exceeds unsigned 64-bit range`);
  if (used !== undefined) {
    if (used.has(normalized)) throw new SemanticInputError(`duplicate ${label} ${normalized}`);
    used.add(normalized);
  }
  return normalized;
}

export function nodeIdFromSeed(seed: string, used: Set<string>): string {
  let value = hashIdentifier(seed);
  for (let attempt = 0; attempt < 32; attempt += 1) {
    if (!used.has(value)) {
      used.add(value);
      return value;
    }
    value = String(BigInt(value) === UINT64_MAX ? 2n : BigInt(value) + 1n);
  }
  throw new SemanticInputError("stable node ID collision exceeds the retry bound");
}

export interface SceneIdentityLedger {
  readonly nodeIds: Set<string>;
  readonly portalGroups: Map<string, string[]>;
  readonly portalSurfaceIds: Map<string, string>;
  readonly usedSurfaceIds: Set<string>;
  readonly nodeIdFor: (element: NodeIdentityInput, path: string, parentScope: string) => string;
  readonly portalSurfaceId: (target: string) => string;
  readonly registerPortal: (target: string, id: string) => void;
  readonly syntheticRootId: (seed: string) => string;
  readonly portalRootId: (target: string, surfaceId: string) => string;
}

/** Keep scene identity admission in one place for projection and facade occupancy. */
export function createSceneIdentityLedger(): SceneIdentityLedger {
  const nodeIds = new Set<string>();
  const portalGroups = new Map<string, string[]>();
  const portalSurfaceIds = new Map<string, string>();
  const usedSurfaceIds = new Set<string>(["1"]);
  const ledger: SceneIdentityLedger = {
    nodeIds,
    portalGroups,
    portalSurfaceIds,
    usedSurfaceIds,
    nodeIdFor: (element, path, parentScope): string =>
      nodeIdFor(element, path, parentScope, nodeIds),
    portalSurfaceId: (target): string => {
      const existing = portalSurfaceIds.get(target);
      if (existing !== undefined) return existing;
      const id = nodeIdFromSeed(`surface:${target}`, usedSurfaceIds);
      portalSurfaceIds.set(target, id);
      return id;
    },
    registerPortal: (target, id): void => {
      const ids = portalGroups.get(target) ?? [];
      if (!ids.includes(id)) ids.push(id);
      portalGroups.set(target, ids);
    },
    syntheticRootId: (seed): string => nodeIdFromSeed(`synthetic:${seed}`, nodeIds),
    portalRootId: (target, surfaceId): string =>
      nodeIdFromSeed(`portal-root:${target}:${surfaceId}`, nodeIds),
  };
  return Object.freeze(ledger);
}

/** Enumerate the same scene IDs admitted by semantic projection for a resolved tree. */
export function collectSceneNodeIds(element: UIElement): ReadonlySet<string> {
  const ledger = createSceneIdentityLedger();
  const active = new Set<UIElement>();
  collectSceneNodeIdsAt(element, "0", "root", ledger, active);
  if (element.kind === "portal") ledger.syntheticRootId("main");
  for (const target of ledger.portalGroups.keys()) {
    const surfaceId = ledger.portalSurfaceId(target);
    ledger.portalRootId(target, surfaceId);
  }
  return new Set(ledger.nodeIds);
}

function collectSceneNodeIdsAt(
  element: UIElement,
  path: string,
  parentScope: string,
  ledger: SceneIdentityLedger,
  active: Set<UIElement>,
): string {
  if (active.has(element)) throw new SemanticInputError("semantic element tree contains a cycle");
  active.add(element);
  try {
    const id = ledger.nodeIdFor(element, path, parentScope);
    if (element.kind === "portal") {
      ledger.portalSurfaceId(stringValue(element.props.target) ?? "main");
    }
    const scope = nodeScope(element, id, path, parentScope);
    for (let index = 0; index < element.children.length; index += 1) {
      const child = element.children[index];
      if (child !== undefined) {
        collectSceneNodeIdsAt(child, `${path}.${index}`, scope, ledger, active);
      }
    }
    if (element.kind === "portal") {
      ledger.registerPortal(stringValue(element.props.target) ?? "main", id);
    }
    return id;
  } finally {
    active.delete(element);
  }
}

export function nodeScope(
  element: NodeIdentityInput,
  id: string,
  path: string,
  parentScope: string,
): string {
  if (element.props.id !== undefined) return `id:${id}`;
  if (element.key !== null) return `key:${parentScope}:${element.key}`;
  return `path:${parentScope}:${path}`;
}

function hashIdentifier(value: string): string {
  let hash = 14_695_981_039_346_656_037n;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= BigInt(value.charCodeAt(index));
    hash = (hash * 1_099_511_628_211n) & UINT64_MAX;
  }
  const normalized = hash === 0n || hash === 1n ? 2n : hash;
  return String(normalized);
}
