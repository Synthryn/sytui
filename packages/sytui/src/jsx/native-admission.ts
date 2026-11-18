import type {
  CustomSurfaceRenderDescriptor,
  CustomSurfaceSnapshot,
} from "../core/custom-surface.ts";
import type { ContractResult } from "../spec/index.ts";

import type { TextWrapProvider } from "./text-wrap.ts";
import type { RenderContext, UIViewport, ViewportLayoutMeasure } from "./types.ts";

export type NativeSurfaceAdmission = (
  descriptor: CustomSurfaceRenderDescriptor,
) => ContractResult<CustomSurfaceSnapshot>;

const ADMISSIONS = new WeakMap<object, NativeSurfaceAdmission>();

export function createRenderContext(
  viewport: UIViewport,
  admission?: NativeSurfaceAdmission,
  textWrap?: TextWrapProvider,
  measureLayout?: ViewportLayoutMeasure,
): RenderContext {
  const context = Object.freeze({
    viewport,
    ...(textWrap === undefined ? {} : { textWrap }),
    ...(measureLayout === undefined ? {} : { measureLayout }),
  });
  attach(context, admission);
  return context;
}

export function withNativeAdmission<Options extends object>(
  options: Options,
  admission: NativeSurfaceAdmission | undefined,
): Options {
  attach(options, admission);
  return options;
}

export function nativeAdmissionFor(value: object): NativeSurfaceAdmission | undefined {
  return ADMISSIONS.get(value);
}

function attach(value: object, admission: NativeSurfaceAdmission | undefined): void {
  if (admission === undefined) return;
  const existing = ADMISSIONS.get(value);
  if (existing !== undefined && existing !== admission) {
    throw new TypeError("native admission authority cannot be overwritten");
  }
  if (existing === undefined) ADMISSIONS.set(value, admission);
}

/** The same renderer authority with `columns` as the viewport width a nested factory lays out into. */
export function narrowRenderContext(context: RenderContext, columns: number): RenderContext {
  const narrowed = Object.freeze({
    ...context,
    viewport: Object.freeze({ ...context.viewport, columns }),
  });
  attach(narrowed, ADMISSIONS.get(context));
  return narrowed;
}
