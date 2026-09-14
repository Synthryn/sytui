import type { UIKey } from "@sytui/jsx";

const COLLECTION_TARGET = Symbol("sytui.collectionTarget");

type CollectionTargetCarrier = {
  readonly [COLLECTION_TARGET]?: UIKey;
};

/** Attach a composite-owned semantic target without widening public item types. */
export function attachCollectionTarget<Item extends object>(
  item: Item,
  targetId: UIKey | undefined,
): Item {
  if (targetId === undefined) return item;
  Object.defineProperty(item, COLLECTION_TARGET, {
    configurable: false,
    enumerable: false,
    value: targetId,
    writable: false,
  });
  return item;
}

export function collectionTarget(item: object): UIKey | undefined {
  return (item as CollectionTargetCarrier)[COLLECTION_TARGET];
}
