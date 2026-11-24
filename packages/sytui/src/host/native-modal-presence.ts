import { patchStep } from "../runtime/array-patch.ts";
import type { NativeInteractionGeometry } from "./native.ts";

const MODAL_SCOPE_PLACEMENTS = new WeakMap<object, boolean>();
const MODAL_SCOPE_REGIONS = new WeakMap<object, boolean>();

/**
 * Whether `list` holds a modal-scoped entry. An array patched from one known to hold none holds
 * one only if a replaced entry does, so each array is scanned once and a patch costs its entries.
 */
function listHasModalScope<Entry extends object>(
  list: readonly Entry[],
  known: WeakMap<object, boolean>,
  scoped: (entry: Entry) => boolean,
): boolean {
  const cached = known.get(list);
  if (cached !== undefined) return cached;
  const patch = patchStep(list);
  const base = patch === undefined ? undefined : known.get(patch.base);
  const result =
    patch !== undefined && base === false
      ? patch.changed.some((position) => {
          const entry = list[position];
          return entry !== undefined && scoped(entry);
        })
      : list.some(scoped);
  known.set(list, result);
  return result;
}

// The assembler reuses unchanged placement and hit-region arrays, so each is scanned once.
export function geometryHasModalScope(geometry: NativeInteractionGeometry | undefined): boolean {
  if (geometry === undefined) return false;
  const placements = listHasModalScope(
    geometry.placements,
    MODAL_SCOPE_PLACEMENTS,
    (placement) => placement.modalScope !== undefined && placement.modalScope !== null,
  );
  if (placements || geometry.hitRegions === undefined) return placements;
  return listHasModalScope(
    geometry.hitRegions,
    MODAL_SCOPE_REGIONS,
    (region) => region.modalScope !== undefined && region.modalScope !== null,
  );
}
