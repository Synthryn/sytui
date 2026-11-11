export interface HostIdentityStats {
  readonly reconciliations: number;
  readonly visitedElements: number;
  readonly reusedElements: number;
  readonly reusedSubtrees: number;
  readonly draftLookups: number;
  readonly createdNodes: number;
  readonly updatedNodes: number;
  readonly removedNodes: number;
}

export interface MutableHostIdentityStats {
  reconciliations: number;
  visitedElements: number;
  reusedElements: number;
  reusedSubtrees: number;
  draftLookups: number;
  createdNodes: number;
  updatedNodes: number;
  removedNodes: number;
}

export function emptyStats(): HostIdentityStats {
  return Object.freeze(createStats(0));
}

export function createStats(reconciliations: number): MutableHostIdentityStats {
  return {
    reconciliations,
    visitedElements: 0,
    reusedElements: 0,
    reusedSubtrees: 0,
    draftLookups: 0,
    createdNodes: 0,
    updatedNodes: 0,
    removedNodes: 0,
  };
}

export function freezeStats(stats: MutableHostIdentityStats): HostIdentityStats {
  return Object.freeze({ ...stats });
}
