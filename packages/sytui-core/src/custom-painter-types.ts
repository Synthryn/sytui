import type { ContractResult } from "@sytui/spec";

import type {
  CUSTOM_PAINT_CONTRACT_ID,
  CustomPaintColor,
  CustomPaintFallback,
  CustomPaintNode,
  CustomPaintPathCommand,
  CustomPaintPayloadKind,
  CustomPaintPoint,
  CustomPaintRect,
  CustomPaintRegistry,
  CustomPaintSemanticRole,
  CustomPaintSemantics,
} from "./custom-paint.ts";

export type CustomPaintPainterInvalidationReason = "draw" | "clip" | "semantics" | "explicit";

/** One bounded repaint request emitted by a retained painter. */
export interface CustomPaintPainterInvalidation {
  readonly kind: "custom-paint-invalidation";
  readonly painterId: string;
  readonly revision: string;
  readonly rect: CustomPaintRect;
  readonly reason: CustomPaintPainterInvalidationReason;
  readonly sequence: number;
}

/** Stable, payload-free provenance for one painter snapshot. */
export interface CustomPaintPainterProvenance {
  readonly contractId: typeof CUSTOM_PAINT_CONTRACT_ID;
  readonly painterId: string;
  readonly revision: string;
  readonly operationCount: number;
  readonly invalidationEpoch: string;
}

/** A PaintIR node emitted by a retained TypeScript painter. */
export type CustomPaintPainterNode = CustomPaintNode & {
  readonly provenance: CustomPaintPainterProvenance;
};

/** Configuration for one retained, registry-backed painter. */
export interface CustomPaintPainterOptions {
  readonly registry: CustomPaintRegistry;
  readonly id: string;
  readonly revision?: string;
  readonly bounds: CustomPaintRect;
  readonly clip?: CustomPaintRect | null;
  readonly damage?: CustomPaintRect;
  readonly fallback: CustomPaintFallback;
  readonly semantics?: CustomPaintSemantics;
  /** Select a payload schema before the first draw operation. */
  readonly payload?: CustomPaintPayloadKind;
}

/** Retained Canvas-like command recorder for one custom PaintIR node. */
export interface CustomPaintPainter {
  readonly id: string;
  readonly revision: string;
  readonly bounds: CustomPaintRect;
  readonly clip: CustomPaintRect | null;
  readonly damage: CustomPaintRect;
  readonly fallback: CustomPaintFallback;
  readonly semantics: CustomPaintSemantics;
  readonly payloadKind: CustomPaintPayloadKind | null;
  readonly dirty: boolean;
  readonly invalidationEpoch: bigint;
  readonly invalidations: readonly CustomPaintPainterInvalidation[];
  readonly operations: number;
  readonly provenance: CustomPaintPainterProvenance;
  clear(): CustomPaintPainter;
  fillRect(rect: CustomPaintRect, color: CustomPaintColor): CustomPaintPainter;
  fillRect(
    x: number,
    y: number,
    width: number,
    height: number,
    color: CustomPaintColor,
  ): CustomPaintPainter;
  drawRect(rect: CustomPaintRect, color: CustomPaintColor): CustomPaintPainter;
  drawRect(
    x: number,
    y: number,
    width: number,
    height: number,
    color: CustomPaintColor,
  ): CustomPaintPainter;
  drawLine(
    from: CustomPaintPoint,
    to: CustomPaintPoint,
    color: CustomPaintColor,
  ): CustomPaintPainter;
  solid(color: CustomPaintColor): CustomPaintPainter;
  drawText(text: string): CustomPaintPainter;
  fillText(text: string): CustomPaintPainter;
  setText(text: string): CustomPaintPainter;
  beginPath(): CustomPaintPainter;
  moveTo(point: CustomPaintPoint): CustomPaintPainter;
  lineTo(point: CustomPaintPoint): CustomPaintPainter;
  quadTo(control: CustomPaintPoint, to: CustomPaintPoint): CustomPaintPainter;
  quadraticCurveTo(control: CustomPaintPoint, to: CustomPaintPoint): CustomPaintPainter;
  cubicTo(
    controlA: CustomPaintPoint,
    controlB: CustomPaintPoint,
    to: CustomPaintPoint,
  ): CustomPaintPainter;
  bezierCurveTo(
    controlA: CustomPaintPoint,
    controlB: CustomPaintPoint,
    to: CustomPaintPoint,
  ): CustomPaintPainter;
  closePath(): CustomPaintPainter;
  drawPath(commands: readonly CustomPaintPathCommand[], fill: CustomPaintColor): CustomPaintPainter;
  fillPath(commands: readonly CustomPaintPathCommand[], fill: CustomPaintColor): CustomPaintPainter;
  fill(color?: CustomPaintColor): CustomPaintPainter;
  /** Establishes the immutable node-wide clip before the first draw. */
  pushClip(rect: CustomPaintRect): CustomPaintPainter;
  clipRect(rect: CustomPaintRect): CustomPaintPainter;
  save(): CustomPaintPainter;
  popClip(): CustomPaintPainter;
  restore(): CustomPaintPainter;
  setSemantics(semantics: CustomPaintSemantics): CustomPaintPainter;
  setTextMetadata(metadata: {
    readonly label: string;
    readonly value?: string;
    readonly description?: string;
    readonly role?: CustomPaintSemanticRole;
  }): CustomPaintPainter;
  invalidate(
    rect?: CustomPaintRect,
    reason?: CustomPaintPainterInvalidationReason,
  ): CustomPaintPainterInvalidation;
  drainInvalidations(): readonly CustomPaintPainterInvalidation[];
  /** Return the current validated node; repeat calls are stable. */
  paint(): ContractResult<CustomPaintPainterNode>;
  render(): ContractResult<CustomPaintPainterNode>;
  toNode(): ContractResult<CustomPaintPainterNode>;
  toPaintIR(): ContractResult<CustomPaintPainterNode>;
  snapshot(): ContractResult<CustomPaintPainterNode>;
  /** Consume pending removal/clip changes; idle and empty painters emit null. */
  flush(): ContractResult<CustomPaintPainterNode | null>;
  build(): ContractResult<CustomPaintPainterNode>;
  fallbackValue(): CustomPaintFallback;
}
