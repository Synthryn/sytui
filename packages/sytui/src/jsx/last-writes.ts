import type { SliceMutation } from "./mutation-slice.ts";

/** One life of a node, as far as a list of mutations tells it. */
interface Life {
  readonly isNew: boolean;
  isGone: boolean;
  /** Whether something that stays names it. */
  isNeeded: boolean;
  parent: Life | null;
  readonly children: Set<Life>;
  /** The mutations that make, place and delete it. */
  readonly places: number[];
}

function newLife(isNew: boolean): Life {
  return {
    isNew,
    isGone: false,
    isNeeded: false,
    parent: null,
    children: new Set(),
    places: [],
  };
}

function end(life: Life): void {
  life.isGone = true;
  life.children.forEach(end);
}

const isPassing = (life: Life | null): boolean =>
  life !== null && life.isNew && life.isGone && !life.isNeeded;

/**
 * `operations` without the nodes that are both made and deleted in them. One that a mutation of
 * another node names, as its parent or its next sibling, is still made, placed and deleted.
 */
export function withoutPassing(operations: readonly SliceMutation[]): readonly SliceMutation[] {
  const lives = new Map<bigint, Life>();
  const lifeOf = (node: bigint): Life => {
    let life = lives.get(node);
    if (life === undefined) lives.set(node, (life = newLife(false)));
    return life;
  };
  const subjects: Array<Life | null> = [];
  const named: Array<readonly Life[]> = [];
  for (const [index, operation] of operations.entries()) {
    const isMade =
      operation.kind === "create-root" ||
      operation.kind === "create-view" ||
      operation.kind === "create-text";
    if (isMade) lives.set(operation.handle.node, newLife(true));
    let subject: Life | null = null;
    if ("child" in operation) subject = lifeOf(operation.child.node);
    else if ("handle" in operation) subject = lifeOf(operation.handle.node);
    const parent = "parent" in operation ? lifeOf(operation.parent.node) : null;
    const names: Life[] = parent === null ? [] : [parent];
    if ("before" in operation) names.push(lifeOf(operation.before.node));
    subjects.push(subject);
    named.push(names);
    if (subject === null || (!isMade && parent === null && operation.kind !== "delete")) continue;
    subject.places.push(index);
    subject.parent?.children.delete(subject);
    subject.parent = operation.kind === "remove" ? null : parent;
    subject.parent?.children.add(subject);
    if (operation.kind === "delete") end(subject);
  }
  const needed: Life[] = [];
  const need = (index: number): void => {
    for (const life of named[index] ?? []) {
      if (!isPassing(life)) continue;
      life.isNeeded = true;
      needed.push(life);
    }
  };
  for (const [index, subject] of subjects.entries()) if (!isPassing(subject)) need(index);
  const places = new Set<number>();
  for (let life = needed.pop(); life !== undefined; life = needed.pop()) {
    for (const index of life.places) {
      places.add(index);
      need(index);
    }
  }
  return operations.filter((_, index) => {
    const life = subjects[index] ?? null;
    return !(life !== null && life.isNew && life.isGone) || places.has(index);
  });
}

/**
 * `operations` without the texts and properties that a later one of the same list replaces. All
 * else stays, in its order, and a node made anew under a used handle starts over.
 */
export function lastWrites(operations: readonly SliceMutation[]): SliceMutation[] {
  const texts = new Set<bigint>();
  const properties = new Map<bigint, Set<string>>();
  const kept: SliceMutation[] = [];
  for (let index = operations.length - 1; index >= 0; index -= 1) {
    const operation = operations[index];
    if (operation === undefined) continue;
    const { kind } = operation;
    if (kind === "set-text" || kind === "insert-text" || kind === "delete-text") {
      // An edit is of the text before it.
      if (texts.has(operation.handle.node)) continue;
      if (kind === "set-text") texts.add(operation.handle.node);
    } else if (kind === "set-property" || kind === "remove-property") {
      const { node } = operation.handle;
      let names = properties.get(node);
      if (names === undefined) {
        names = new Set();
        properties.set(node, names);
      }
      if (names.has(operation.name)) continue;
      names.add(operation.name);
    } else if (
      kind === "create-root" ||
      kind === "create-view" ||
      kind === "create-text" ||
      kind === "delete"
    ) {
      texts.delete(operation.handle.node);
      properties.delete(operation.handle.node);
    }
    kept.push(operation);
  }
  return kept.toReversed();
}
