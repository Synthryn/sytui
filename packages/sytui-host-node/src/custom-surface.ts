import {
  admitCustomSurfaceNativeReceipt,
  type CustomSurfaceRenderDescriptor,
  type CustomSurfaceSnapshot,
  type CustomSurfaceStyle,
} from "@sytui/core";
import { createCustomSurfaceNativeReceipt } from "@sytui/core/internal";
import type { ContractResult } from "@sytui/spec";

import { bindNativeCustomSurfaceRequest } from "./native-custom-surface-receipt.ts";
import {
  consumeNativeCustomSurfaceReceipt,
  NativeLoaderError,
  type NativeCustomSurfaceCell,
  type NativeCustomSurfaceReceipt,
  type NativeCustomSurfaceRenderRequest,
  type NativeCustomSurfaceRun,
  type NativeCustomSurfaceStyle,
  type NativeSessionHandle,
} from "./native.ts";

/** Convert a core render descriptor into the native session request shape. */
export function nativeCustomSurfaceRequest(
  descriptor: CustomSurfaceRenderDescriptor,
): NativeCustomSurfaceRenderRequest {
  return bindNativeCustomSurfaceRequest(
    {
      cells: descriptor.content.cells.map(nativeCell),
      clip: descriptor.context.clip,
      columns: descriptor.context.viewport.columns,
      limits: {
        max_cells: descriptor.limits.maxCells,
        max_output_spans: descriptor.limits.maxOutputSpans,
        max_runs: descriptor.limits.maxRuns,
        max_text_bytes: descriptor.limits.maxTextBytes,
        max_text_units: descriptor.limits.maxTextUnits,
      },
      origin: descriptor.context.origin,
      profile: descriptor.context.profile,
      rows: descriptor.context.viewport.rows,
      runs: descriptor.content.runs.map(nativeRun),
    },
    { alt: descriptor.alt, protocol: descriptor.protocol },
  );
}

/** Admit a receipt issued by a loaded native session into a core snapshot. */
export function admitNativeCustomSurfaceReceipt(
  session: Pick<NativeSessionHandle, "isDisposed" | "renderCustomSurface">,
  descriptor: CustomSurfaceRenderDescriptor,
  receipt: NativeCustomSurfaceReceipt,
): ContractResult<CustomSurfaceSnapshot> {
  const request = nativeCustomSurfaceRequest(descriptor);
  const output = consumeNativeCustomSurfaceReceipt(receipt, request, session);
  return admitCustomSurfaceNativeReceipt(
    descriptor,
    createCustomSurfaceNativeReceipt(() => output),
  );
}

/** Render and admit one custom surface through the loaded native session. */
export function renderNativeCustomSurface(
  session: Pick<NativeSessionHandle, "isDisposed" | "renderCustomSurface">,
  descriptor: CustomSurfaceRenderDescriptor,
): ContractResult<CustomSurfaceSnapshot> {
  const render = session.renderCustomSurface;
  if (render === undefined) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_API_UNSUPPORTED",
      "the loaded native session does not support custom surfaces",
    );
  }
  return admitNativeCustomSurfaceReceipt(
    session,
    descriptor,
    render(nativeCustomSurfaceRequest(descriptor)),
  );
}

function nativeCell(
  cell: CustomSurfaceRenderDescriptor["content"]["cells"][number],
): NativeCustomSurfaceCell {
  return {
    column: cell.column,
    row: cell.row,
    text: cell.text,
    ...(cell.hitOwner === undefined ? {} : { hit_owner: cell.hitOwner }),
    ...(cell.semanticOwner === undefined ? {} : { semantic_owner: cell.semanticOwner }),
    ...(cell.style === undefined ? {} : { style: nativeStyle(cell.style) }),
  };
}

function nativeRun(
  run: CustomSurfaceRenderDescriptor["content"]["runs"][number],
): NativeCustomSurfaceRun {
  return {
    column: run.column,
    row: run.row,
    text: run.text,
    wrap: run.wrap ?? false,
    ...(run.hitOwner === undefined ? {} : { hit_owner: run.hitOwner }),
    ...(run.semanticOwner === undefined ? {} : { semantic_owner: run.semanticOwner }),
    ...(run.style === undefined ? {} : { style: nativeStyle(run.style) }),
  };
}

function nativeStyle(style: CustomSurfaceStyle): NativeCustomSurfaceStyle {
  return {
    attributes: style.attributes === undefined ? [] : [...style.attributes],
    ...(style.background === undefined ? {} : { background: style.background }),
    ...(style.foreground === undefined ? {} : { foreground: style.foreground }),
  };
}
