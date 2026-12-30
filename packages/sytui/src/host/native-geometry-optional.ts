import type { NativeGeometryFailure } from "./native-geometry.ts";
import type {
  NativeGeometryPixelBox,
  NativeGeometryPlacement,
  NativeGeometrySides,
} from "./native-geometry-model.ts";
import { isInt32, isPositiveCount, isRecord, isUint32 } from "../runtime/guards.ts";

function nativeGeometrySides(
  value: unknown,
  label: string,
  artifactPath: string,
  fail: NativeGeometryFailure,
): NativeGeometrySides {
  if (isRecord(value)) {
    const { top, right, bottom, left } = value;
    if (isInt32(top) && isInt32(right) && isInt32(bottom) && isInt32(left)) {
      return Object.freeze({ top, right, bottom, left });
    }
  }
  throw fail(`the artifact returned a malformed native ${label}`, artifactPath);
}

function nativeGeometryPixelBox(
  value: unknown,
  label: string,
  artifactPath: string,
  fail: NativeGeometryFailure,
): NativeGeometryPixelBox {
  if (isRecord(value)) {
    const { left, top, width, height, cellWidth, cellHeight } = value;
    if (
      isInt32(left) &&
      isInt32(top) &&
      isUint32(width) &&
      isUint32(height) &&
      isPositiveCount(cellWidth) &&
      isPositiveCount(cellHeight)
    ) {
      return Object.freeze({ left, top, width, height, cellWidth, cellHeight });
    }
  }
  throw fail(`the artifact returned a malformed native ${label}`, artifactPath);
}

/** The scroll styles and the pixel box a placement has; one it does not have adds no key. */
export function nativeGeometryOptionalFields(
  value: Readonly<Record<string, unknown>>,
  artifactPath: string,
  index: number,
  fail: NativeGeometryFailure,
): Pick<NativeGeometryPlacement, "scrollMargin" | "scrollPadding" | "scrollLocked" | "pixelBox"> {
  const label = `geometry placement ${index}`;
  const margin = value.scrollMargin ?? null;
  const padding = value.scrollPadding ?? null;
  const locked = value.scrollLocked ?? null;
  const pixelBox = value.pixelBox ?? null;
  const columns = isRecord(locked) ? locked.columns : undefined;
  const rows = isRecord(locked) ? locked.rows : undefined;
  if (locked !== null && (typeof columns !== "boolean" || typeof rows !== "boolean")) {
    throw fail(`the artifact returned malformed native ${label} scroll locks`, artifactPath);
  }
  const sides = (of: unknown, name: string): NativeGeometrySides =>
    nativeGeometrySides(of, `${label} scroll ${name}`, artifactPath, fail);
  return {
    ...(margin === null ? {} : { scrollMargin: sides(margin, "margin") }),
    ...(padding === null ? {} : { scrollPadding: sides(padding, "padding") }),
    ...(typeof columns === "boolean" && typeof rows === "boolean"
      ? { scrollLocked: Object.freeze({ columns, rows }) }
      : {}),
    ...(pixelBox === null
      ? {}
      : {
          pixelBox: nativeGeometryPixelBox(pixelBox, `${label} pixel box`, artifactPath, fail),
        }),
  };
}
