import type { CustomSurfaceRenderDescriptor, CustomSurfaceSnapshot } from "@sytui/core";
import type { ContractResult } from "@sytui/spec";

import type { RenderContext, UIViewport } from "./types.ts";

export type NativeSurfaceAdmission = (
  descriptor: CustomSurfaceRenderDescriptor,
) => ContractResult<CustomSurfaceSnapshot>;

const ADMISSIONS = new WeakMap<object, NativeSurfaceAdmission>();

export function createRenderContext(
  viewport: UIViewport,
  admission?: NativeSurfaceAdmission,
): RenderContext {
  const context = Object.freeze({ viewport });
  if (admission !== undefined) ADMISSIONS.set(context, admission);
  return context;
}

export function withNativeAdmission<Options extends object>(
  options: Options,
  admission: NativeSurfaceAdmission | undefined,
): Options {
  if (admission !== undefined) ADMISSIONS.set(options, admission);
  return options;
}

export function nativeAdmissionFor(value: object): NativeSurfaceAdmission | undefined {
  return ADMISSIONS.get(value);
}
