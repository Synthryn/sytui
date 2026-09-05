import type { UIElement, UIPropValue } from "./types.ts";
import { SemanticInputError } from "./semantic-errors.ts";

interface AnchorDraft {
  readonly element: UIElement;
  readonly hostIdentity: string;
  readonly id: string;
}

export function pathScopedAnchorId(
  value: UIPropValue,
  parentHostIdentity: string | null,
  drafts: readonly AnchorDraft[],
): string {
  const key = boundedUIKey(value, "anchor key");
  if (parentHostIdentity === null) {
    throw new SemanticInputError("path-scoped overlay anchors require a retained owner");
  }
  const prefix = `${parentHostIdentity}/`;
  const matches = drafts.filter(
    (draft) => draft.hostIdentity.startsWith(prefix) && draft.element.key === key,
  );
  if (matches.length !== 1) {
    throw new SemanticInputError("path-scoped overlay anchor key must identify one descendant");
  }
  const match = matches[0];
  if (match === undefined) {
    throw new SemanticInputError("path-scoped overlay anchor key must identify one descendant");
  }
  return match.id;
}

export function boundedUIKey(value: UIPropValue, label: string): string {
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "bigint") {
    throw new SemanticInputError(`${label} must be a bounded UI key`);
  }
  if (typeof value === "number" && !Number.isSafeInteger(value)) {
    throw new SemanticInputError(`${label} must be a bounded UI key`);
  }
  const key = String(value);
  if (key.length === 0 || key.length > 128) {
    throw new SemanticInputError(`${label} must be a bounded UI key`);
  }
  return key;
}
