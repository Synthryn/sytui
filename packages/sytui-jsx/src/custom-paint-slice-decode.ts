import { SliceMutationError } from "./mutation-slice-error.ts";

import {
  SLICE_MAX_CUSTOM_PAINT_ID_BYTES,
  SLICE_MAX_CUSTOM_PAINT_TEXT_BYTES,
  SLICE_MAX_CUSTOM_PAINT_PATH_COMMANDS,
  type SliceCustomPaintNodeValue,
  type SliceCustomPaintPayload,
  type SliceCustomPaintPathCommand,
  type SliceCustomPaintRect,
  type SliceCustomPaintFallback,
  type SliceCustomPaintPoint,
  type SliceCustomPaintColor,
  type SliceCustomPaintSemanticRole,
  validateCustomPaintNode,
} from "./custom-paint-slice.ts";

const textEncoder = new TextEncoder();
const SLICE_MAX_TEXT_BYTES = 65_536;

export function readCustomPaintNode(
  view: DataView,
  offset: number,
): { readonly value: SliceCustomPaintNodeValue; readonly offset: number } {
  const id = readCustomText(view, offset, SLICE_MAX_CUSTOM_PAINT_ID_BYTES);
  const revision = {
    major: readU16(view, id.offset),
    minor: readU16(view, id.offset + 2),
  };
  let cursor = id.offset + 4;
  const payloadTag = readU8(view, cursor);
  cursor += 1;
  let payload: SliceCustomPaintPayload;
  if (payloadTag === 0) {
    const color = readCustomColor(view, cursor);
    payload = { kind: "solid", color: color.value };
    cursor = color.offset;
  } else if (payloadTag === 1) {
    const text = readCustomText(view, cursor, SLICE_MAX_CUSTOM_PAINT_TEXT_BYTES);
    payload = { kind: "text", text: text.value };
    cursor = text.offset;
  } else if (payloadTag === 2) {
    const count = readU32(view, cursor);
    cursor += 4;
    if (count > SLICE_MAX_CUSTOM_PAINT_PATH_COMMANDS) {
      throw new SliceMutationError("batch-limit", "custom paint path commands exceed their limit");
    }
    const commands: SliceCustomPaintPathCommand[] = [];
    for (let index = 0; index < count; index += 1) {
      const command = readCustomPaintPathCommand(view, cursor);
      commands.push(command.value);
      cursor = command.offset;
    }
    const fill = readCustomColor(view, cursor);
    payload = { kind: "path", commands, fill: fill.value };
    cursor = fill.offset;
  } else {
    throw new SliceMutationError("invalid-operation", "custom paint payload kind is unknown");
  }
  const bounds = readCustomRect(view, cursor);
  cursor = bounds.offset;
  const clipPresent = readU8(view, cursor);
  cursor += 1;
  let clip: SliceCustomPaintRect | null;
  if (clipPresent === 0) {
    clip = null;
  } else if (clipPresent === 1) {
    const value = readCustomRect(view, cursor);
    clip = value.value;
    cursor = value.offset;
  } else {
    throw new SliceMutationError("invalid-operation", "custom paint clip presence is invalid");
  }
  const damage = readCustomRect(view, cursor);
  cursor = damage.offset;
  const role = readCustomPaintSemanticRole(view, cursor);
  cursor = role.offset;
  const label = readCustomText(view, cursor, SLICE_MAX_CUSTOM_PAINT_TEXT_BYTES);
  cursor = label.offset;
  const semanticValue = readCustomOptionalText(view, cursor, SLICE_MAX_CUSTOM_PAINT_TEXT_BYTES);
  cursor = semanticValue.offset;
  const description = readCustomOptionalText(view, cursor, SLICE_MAX_CUSTOM_PAINT_TEXT_BYTES);
  cursor = description.offset;
  const fallback = readCustomFallback(view, cursor);
  cursor = fallback.offset;
  const value: SliceCustomPaintNodeValue = {
    id: id.value,
    revision,
    payload,
    bounds: bounds.value,
    clip,
    damage: damage.value,
    semantics: {
      role: role.value,
      label: label.value,
      value: semanticValue.value,
      description: description.value,
    },
    fallback: fallback.value,
  };
  validateCustomPaintNode(value);
  return { value, offset: cursor };
}

function readCustomPaintPathCommand(
  view: DataView,
  offset: number,
): { readonly value: SliceCustomPaintPathCommand; readonly offset: number } {
  const tag = readU8(view, offset);
  let cursor = offset + 1;
  if (tag === 0 || tag === 1) {
    const point = readCustomPoint(view, cursor);
    return {
      value: { kind: tag === 0 ? "move-to" : "line-to", point: point.value },
      offset: point.offset,
    };
  }
  if (tag === 2) {
    const control = readCustomPoint(view, cursor);
    const to = readCustomPoint(view, control.offset);
    return { value: { kind: "quad-to", control: control.value, to: to.value }, offset: to.offset };
  }
  if (tag === 3) {
    const controlA = readCustomPoint(view, cursor);
    const controlB = readCustomPoint(view, controlA.offset);
    const to = readCustomPoint(view, controlB.offset);
    return {
      value: { kind: "cubic-to", controlA: controlA.value, controlB: controlB.value, to: to.value },
      offset: to.offset,
    };
  }
  if (tag === 4) return { value: { kind: "close" }, offset: cursor };
  throw new SliceMutationError("invalid-operation", "custom paint path command kind is unknown");
}

function readCustomPaintSemanticRole(
  view: DataView,
  offset: number,
): { readonly value: SliceCustomPaintSemanticRole; readonly offset: number } {
  const tag = readU8(view, offset);
  if (tag === 0) return { value: "graphic", offset: offset + 1 };
  if (tag === 1) return { value: "text", offset: offset + 1 };
  if (tag === 2) return { value: "status", offset: offset + 1 };
  if (tag === 3) return { value: "image", offset: offset + 1 };
  throw new SliceMutationError("invalid-operation", "custom paint semantic role is unknown");
}

function readCustomFallback(
  view: DataView,
  offset: number,
): { readonly value: SliceCustomPaintFallback | null; readonly offset: number } {
  const tag = readU8(view, offset);
  let cursor = offset + 1;
  if (tag === 0) return { value: null, offset: cursor };
  if (tag === 2) {
    const capability = readU8(view, cursor);
    if (capability !== 0) {
      throw new SliceMutationError("invalid-operation", "custom paint capability is unknown");
    }
    return { value: { kind: "unsupported", capability: "kitty" }, offset: cursor + 1 };
  }
  if (tag !== 1) {
    throw new SliceMutationError("invalid-operation", "custom paint fallback kind is unknown");
  }
  const cellTag = readU8(view, cursor);
  cursor += 1;
  if (cellTag === 0) {
    const color = readCustomColor(view, cursor);
    return {
      value: { kind: "cell", cell: { kind: "solid", color: color.value } },
      offset: color.offset,
    };
  }
  if (cellTag === 1) {
    const text = readCustomText(view, cursor, SLICE_MAX_CUSTOM_PAINT_TEXT_BYTES);
    const foreground = readCustomColor(view, text.offset);
    const background = readCustomColor(view, foreground.offset);
    return {
      value: {
        kind: "cell",
        cell: {
          kind: "text",
          text: text.value,
          foreground: foreground.value,
          background: background.value,
        },
      },
      offset: background.offset,
    };
  }
  throw new SliceMutationError("invalid-operation", "custom paint cell fallback kind is unknown");
}

function readCustomOptionalText(
  view: DataView,
  offset: number,
  maximum: number,
): { readonly value: string | null; readonly offset: number } {
  const present = readU8(view, offset);
  if (present === 0) return { value: null, offset: offset + 1 };
  if (present === 1) return readCustomText(view, offset + 1, maximum);
  throw new SliceMutationError("invalid-operation", "custom paint text presence is invalid");
}

function readCustomText(
  view: DataView,
  offset: number,
  maximum: number,
): { readonly value: string; readonly offset: number } {
  const text = readText(view, offset);
  if (textEncoder.encode(text.value).byteLength > maximum) {
    throw new SliceMutationError("batch-limit", "custom paint text exceeds its byte limit");
  }
  return text;
}

function readCustomColor(
  view: DataView,
  offset: number,
): { readonly value: SliceCustomPaintColor; readonly offset: number } {
  ensureAvailable(view, offset, 4);
  return {
    value: {
      red: view.getUint8(offset),
      green: view.getUint8(offset + 1),
      blue: view.getUint8(offset + 2),
      alpha: view.getUint8(offset + 3),
    },
    offset: offset + 4,
  };
}

function readCustomPoint(
  view: DataView,
  offset: number,
): { readonly value: SliceCustomPaintPoint; readonly offset: number } {
  return { value: { x: readI32(view, offset), y: readI32(view, offset + 4) }, offset: offset + 8 };
}

function readCustomRect(
  view: DataView,
  offset: number,
): { readonly value: SliceCustomPaintRect; readonly offset: number } {
  return {
    value: {
      x: readI32(view, offset),
      y: readI32(view, offset + 4),
      width: readU32(view, offset + 8),
      height: readU32(view, offset + 12),
    },
    offset: offset + 16,
  };
}

const textDecoder = new TextDecoder("utf-8", { fatal: true });

function ensureAvailable(view: DataView, offset: number, length: number): void {
  if (offset < 0 || length < 0 || offset > view.byteLength - length) {
    throw new SliceMutationError("truncated", "mutation operation is truncated");
  }
}

function readU8(view: DataView, offset: number): number {
  ensureAvailable(view, offset, 1);
  return view.getUint8(offset);
}

function readU16(view: DataView, offset: number): number {
  ensureAvailable(view, offset, 2);
  return view.getUint16(offset, true);
}

function readI32(view: DataView, offset: number): number {
  ensureAvailable(view, offset, 4);
  return view.getInt32(offset, true);
}

function readU32(view: DataView, offset: number): number {
  ensureAvailable(view, offset, 4);
  return view.getUint32(offset, true);
}

function readText(
  view: DataView,
  offset: number,
): { readonly value: string; readonly offset: number } {
  const length = readU32(view, offset);
  if (length > SLICE_MAX_TEXT_BYTES) {
    throw new SliceMutationError("batch-limit", "text exceeds its byte limit");
  }
  const textOffset = offset + 4;
  ensureAvailable(view, textOffset, length);
  try {
    return {
      value: textDecoder.decode(new Uint8Array(view.buffer, view.byteOffset + textOffset, length)),
      offset: textOffset + length,
    };
  } catch {
    throw new SliceMutationError("invalid-text", "text is not valid UTF-8");
  }
}
