export interface HostTreeRecord {
  readonly parentIdentity: string | null;
  readonly handle: unknown;
}

export function hasRemovedAncestor<Record extends HostTreeRecord>(
  previous: Record,
  removed: ReadonlySet<string>,
  current: ReadonlyMap<string, Record>,
  next: ReadonlyMap<string, Record>,
): boolean {
  let parentIdentity = previous.parentIdentity;
  while (parentIdentity !== null) {
    const parent = current.get(parentIdentity);
    if (parent === undefined || removed.has(parentIdentity)) return true;
    const nextParent = next.get(parentIdentity);
    if (nextParent === undefined || nextParent.handle !== parent.handle) return true;
    parentIdentity = parent.parentIdentity;
  }
  return false;
}

export function hasReplacedAncestor<Record extends HostTreeRecord>(
  previous: Record,
  current: ReadonlyMap<string, Record>,
  next: ReadonlyMap<string, Record>,
): boolean {
  let parentIdentity = previous.parentIdentity;
  while (parentIdentity !== null) {
    const parent = current.get(parentIdentity);
    const nextParent = next.get(parentIdentity);
    if (parent === undefined || nextParent === undefined || parent.handle !== nextParent.handle) {
      return true;
    }
    parentIdentity = parent.parentIdentity;
  }
  return false;
}
