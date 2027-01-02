/** A side of the anchor an overlay is placed on. */
type NativeOverlaySide = "top" | "bottom" | "left" | "right";

/** Where the engine puts the border box of an overlay root, solved in the commit that carries it. Distances are cells. */
export type NativeOverlayPlacement =
  | Readonly<{
      /** Beside the anchor `node`; with `flip`, on the opposite side when that has more room. */
      readonly kind: "anchored";
      readonly node: string;
      readonly side: NativeOverlaySide;
      readonly align: "start" | "center" | "end";
      readonly offset: number;
      readonly crossOffset: number;
      readonly flip: boolean;
      /** Cells kept free at each viewport edge. */
      readonly padding: number;
    }>
  | Readonly<{
      /** Inset from the edges of the owner `node`, or of the viewport without one. */
      readonly kind: "within";
      readonly node?: string;
      readonly left?: number;
      readonly top?: number;
      readonly right?: number;
      readonly bottom?: number;
    }>
  | Readonly<{
      /** On the border cell of `overlay` that faces its anchor `node`, or with `gap` just outside it. */
      readonly kind: "arrow";
      readonly node: string;
      readonly overlay: string;
      readonly side: NativeOverlaySide;
      readonly gap: boolean;
    }>;

export interface NativeOverlayDescriptor {
  readonly kind: "retained";
  readonly id: string;
  readonly owner: string;
  readonly x: number;
  readonly y: number;
  readonly zIndex: number;
  /** Native retained overlay root; Rust owns translated clipping and scroll geometry. */
  readonly retainedRoot: string;
  /** Explicit stacking evidence identifying a passive backdrop. */
  readonly backdrop: boolean;
  /** On the root's own descriptor: where the engine places the root, in place of `x` and `y`. */
  readonly placement?: NativeOverlayPlacement;
}

interface NativeOverlayBinding {
  readonly semanticNode: string;
  readonly semanticOwner: string | null;
  readonly nativeNode: string;
  readonly generation: string;
  readonly nativeOwner: string | null;
  readonly ownerGeneration: string;
}

export interface NativeOverlayPlan {
  readonly overlays: readonly NativeOverlayDescriptor[];
  readonly bindings: ReadonlyMap<string, NativeOverlayBinding>;
  readonly retainedNativeNodes: ReadonlySet<string>;
}
