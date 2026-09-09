import type { UIElement, UIKey } from "@sytui/jsx";

const UINT64_MAX = 18_446_744_073_709_551_615n;
const DECIMAL_PATTERN = /^(?:0|[1-9][0-9]*)$/u;

/** Mirror semantic node admission so generated attachment IDs cannot collide with a scene. */
export function collectSceneNodeIds(element: UIElement): ReadonlySet<string> {
  const used = new Set<string>();
  const portalTargets = new Set<string>();
  collectNodeIds(element, "0", "root", used, portalTargets, 0);
  if (element.kind === "portal") used.add(nodeIdFromSeed("synthetic:main", used));
  const usedSurfaceIds = new Set<string>(["1"]);
  for (const target of portalTargets) {
    const surfaceId = nodeIdFromSeed(`surface:${target}`, usedSurfaceIds);
    used.add(nodeIdFromSeed(`portal-root:${target}:${surfaceId}`, used));
  }
  return used;
}

function collectNodeIds(
  element: UIElement,
  path: string,
  parentScope: string,
  used: Set<string>,
  portalTargets: Set<string>,
  depth: number,
): void {
  if (depth > 256) return;
  const id = nodeId(element, path, parentScope, used);
  if (element.kind === "portal") portalTargets.add(stringValue(element.props.target) ?? "main");
  const scope = nodeScope(element, id, path, parentScope);
  for (let index = 0; index < element.children.length; index += 1) {
    const child = element.children[index];
    if (child !== undefined)
      collectNodeIds(child, `${path}.${index}`, scope, used, portalTargets, depth + 1);
  }
}

function nodeId(element: UIElement, path: string, parentScope: string, used: Set<string>): string {
  const supplied = element.props.id;
  return supplied === undefined
    ? nodeIdFromSeed(
        element.key === null ? `node:path:${path}` : `node:key:${parentScope}:${element.key}`,
        used,
      )
    : identifierValue(supplied, "node ID", used);
}

function nodeScope(element: UIElement, id: string, path: string, parentScope: string): string {
  if (element.props.id !== undefined) return `id:${id}`;
  if (element.key !== null) return `key:${parentScope}:${element.key}`;
  return `path:${parentScope}:${path}`;
}

function identifierValue(value: unknown, label: string, used: Set<string>): string {
  if (!isUIKey(value)) throw new TypeError(`${label} must be a bounded key`);
  const raw = String(value);
  if (raw.length === 0 || raw.length > 128) throw new TypeError(`${label} must be bounded`);
  const normalized = DECIMAL_PATTERN.test(raw) ? String(BigInt(raw)) : hashIdentifier(raw);
  if (BigInt(normalized) > UINT64_MAX)
    throw new TypeError(`${label} exceeds unsigned 64-bit range`);
  if (used.has(normalized)) throw new TypeError(`duplicate ${label} ${normalized}`);
  used.add(normalized);
  return normalized;
}

function nodeIdFromSeed(seed: string, used: Set<string>): string {
  let value = hashIdentifier(seed);
  for (let attempt = 0; attempt < 32; attempt += 1) {
    if (!used.has(value)) {
      used.add(value);
      return value;
    }
    value = String(BigInt(value) === UINT64_MAX ? 2n : BigInt(value) + 1n);
  }
  throw new TypeError("stable node ID collision exceeds the retry bound");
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

function isUIKey(value: unknown): value is UIKey {
  return typeof value === "string" || typeof value === "number" || typeof value === "bigint";
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}
