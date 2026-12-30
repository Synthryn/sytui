// Kitty graphics protocol model: replays the APC `_G` commands of a raw terminal byte stream
// against a store of images and placements. Cursor tracking is limited to absolute CUP
// (CSI r;c H), which is how placements are positioned.

import { inflateSync } from "node:zlib";

const ESC = "\u001b";
const APC_START = `${ESC}_G`;
const ST = `${ESC}\\`;
const CUP = new RegExp(`${ESC}\\[(\\d*)(?:;(\\d*))?H`, "gu");
const SCREEN_CLEAR = new RegExp(`${ESC}\\[[23]J`, "gu");

type Keys = Record<string, string | undefined>;

interface KittyCommand {
  action: string;
  imageId: string | undefined;
  placementId: string | undefined;
  keys: Keys;
  offset: number;
  row: number | undefined;
  col: number | undefined;
}

type IndexedCommand = KittyCommand & { index: number };

interface Cursor {
  row: number;
  col: number;
}

/** A placement on the screen: its cells (from 1), and the part and offset of the image it shows. */
export interface LivePlacement {
  content: boolean;
  id: string | undefined;
  row: number | undefined;
  col: number | undefined;
  c: number;
  r: number;
  z: number;
  /** The source rectangle in image pixels; all zero shows the whole image. */
  source: { x: number; y: number; width: number; height: number };
  /** The offset inside the first cell, in pixels. */
  offset: { x: number; y: number };
}

export interface GraphicsReplay {
  violations: string[];
  unmodelled: string[];
  livePlacements: LivePlacement[];
}

export interface RgbaImage {
  width: number;
  height: number;
  rgba: Buffer;
}

function parseKeys(control: string): Keys {
  const keys: Keys = {};
  for (const pair of control.split(",")) {
    const eq = pair.indexOf("=");
    if (eq > 0) {
      keys[pair.slice(0, eq)] = pair.slice(eq + 1);
    }
  }
  return keys;
}

/** Last absolute cursor position (1-based) in text, or the previous one. */
function trackCursor(text: string, previous: Cursor | undefined): Cursor | undefined {
  let cursor = previous;
  for (const match of text.matchAll(CUP)) {
    cursor = { row: Number(match[1] || 1), col: Number(match[2] || 1) };
  }
  return cursor;
}

/**
 * Whether a command with `keys` carries more of the transmission `opening` started. An upload's
 * later chunks name no action; those of a frame edit repeat `a=f` without the rectangle's size.
 */
function continues(opening: Keys, keys: Keys): boolean {
  if (keys.m === undefined) return false;
  return keys.a === undefined || (opening.a === "f" && keys.a === "f" && keys.s === undefined);
}

function parseGraphicsCommands(text: string): KittyCommand[] {
  const commands: KittyCommand[] = [];
  let cursor: Cursor | undefined;
  let position = 0;
  for (let apc = text.indexOf(APC_START); apc >= 0; apc = text.indexOf(APC_START, position)) {
    const end = text.indexOf(ST, apc);
    if (end < 0) {
      throw new Error(`unterminated APC graphics command at byte ${apc}`);
    }
    cursor = trackCursor(text.slice(position, apc), cursor);
    position = end + ST.length;
    const keys = parseKeys(text.slice(apc + APC_START.length, end).split(";", 1)[0] ?? "");
    // A terminal reply (OK / ENOENT), present in transcripts that record input.
    if (keys.a === undefined && keys.m === undefined) continue;
    commands.push({
      action: keys.a ?? "",
      imageId: keys.i,
      placementId: keys.p,
      keys,
      offset: apc,
      row: cursor?.row,
      col: cursor?.col,
    });
  }
  return commands;
}

function placementOf(command: KittyCommand, content: boolean): LivePlacement {
  const { keys } = command;
  return {
    content,
    id: command.imageId,
    row: command.row,
    col: command.col,
    c: Number(keys.c ?? 0),
    r: Number(keys.r ?? 0),
    z: Number(keys.z ?? 0),
    source: {
      x: Number(keys.x ?? 0),
      y: Number(keys.y ?? 0),
      width: Number(keys.w ?? 0),
      height: Number(keys.h ?? 0),
    },
    offset: { x: Number(keys.X ?? 0), y: Number(keys.Y ?? 0) },
  };
}

export function replayGraphics(bytes: Uint8Array | string): GraphicsReplay {
  const text = typeof bytes === "string" ? bytes : new TextDecoder("latin1").decode(bytes);
  const images = new Map<string | undefined, { probe: boolean }>();
  const placements = new Map<string, LivePlacement>();
  const violations: string[] = [];
  const unmodelled: string[] = [];
  let chunking: IndexedCommand | undefined;
  let lastDeleted: { id: string | undefined; index: number } | undefined;

  const placeCommand = (command: IndexedCommand): void => {
    const id = command.imageId;
    const image = images.get(id);
    if (image === undefined) {
      // Capability probe: placing the image just deleted must fail (ENOENT).
      if (
        lastDeleted !== undefined &&
        lastDeleted.id === id &&
        lastDeleted.index + 1 === command.index
      ) {
        return;
      }
      violations.push(`byte ${command.offset}: placement of unknown image ${id}`);
      return;
    }
    // A virtual placement keeps the image alive and shows nothing without placeholder cells.
    if (command.keys.U === "1") return;
    placements.set(`${id}/${command.placementId ?? "0"}`, placementOf(command, !image.probe));
  };

  const finishUpload = (command: IndexedCommand): void => {
    const { keys } = command;
    // A capability probe transmits its 1x1 image with a=T; every content upload, including a
    // uniform 1x1 surface that the placement footprint scales (a scrim), transmits with a=t.
    // (The a=q queries never reach the store.) The protocol action decides, not the size.
    images.set(command.imageId, {
      probe: command.action === "T" && keys.s === "1" && keys.v === "1",
    });
    if (command.action === "T") {
      placeCommand(command);
    }
  };

  // a=f replaces a rectangle of an uploaded image's root frame; the image keeps its id and size.
  const finishEdit = (command: IndexedCommand): void => {
    if (!images.has(command.imageId)) {
      violations.push(`byte ${command.offset}: edit of unknown image ${command.imageId}`);
    }
  };

  const finishTransmission = (command: IndexedCommand): void =>
    (command.action === "f" ? finishEdit : finishUpload)(command);

  const deleteCommand = (command: IndexedCommand): void => {
    const what = command.keys.d ?? "a";
    const id = command.imageId;
    if (what === "a" || what === "A") {
      placements.clear();
      if (what === "A") {
        images.clear();
      }
    } else if (what === "i" || what === "I") {
      for (const key of placements.keys()) {
        const [placementImage, placement] = key.split("/");
        if (
          placementImage === id &&
          (command.placementId === undefined || placement === command.placementId)
        ) {
          placements.delete(key);
        }
      }
      if (what === "I" && command.placementId === undefined) {
        images.delete(id);
      }
    } else {
      unmodelled.push(`byte ${command.offset}: unmodelled delete d=${what}`);
    }
  };

  // Kitty frees every image and placement on ED 2 / ED 3 (CSI 2 J, CSI 3 J).
  const clears = Array.from(text.matchAll(SCREEN_CLEAR), (match) => match.index);
  let clearIndex = 0;
  const applyClears = (before: number): void => {
    while ((clears[clearIndex] ?? Number.POSITIVE_INFINITY) < before) {
      images.clear();
      placements.clear();
      clearIndex += 1;
    }
  };

  for (const [index, parsed] of parseGraphicsCommands(text).entries()) {
    const command = { ...parsed, index };
    applyClears(command.offset);
    if (chunking !== undefined && continues(chunking.keys, command.keys)) {
      if (command.keys.m !== "1") {
        finishTransmission(chunking);
        chunking = undefined;
      }
      continue;
    }
    if (command.action === "t" || command.action === "T" || command.action === "f") {
      if (command.keys.m === "1") {
        chunking = command;
      } else {
        finishTransmission(command);
      }
    } else if (command.action === "p") {
      placeCommand(command);
    } else if (command.action === "d") {
      deleteCommand(command);
      lastDeleted = { id: command.imageId, index };
    } else if (command.action !== "q") {
      unmodelled.push(`byte ${command.offset}: unmodelled action a=${command.action}`);
    }
  }
  if (chunking) {
    violations.push("upload left unterminated (m=1 without final chunk)");
  }
  applyClears(Number.POSITIVE_INFINITY);
  return { violations, unmodelled, livePlacements: [...placements.values()] };
}

export interface RgbaDecoder {
  readonly uploads: Map<string, RgbaImage>;
  /** Returns the ids `text` uploaded or edited. */
  readonly feed: (text: string) => Set<string>;
}

/**
 * Decode completed RGBA (f=32) transmissions as text is fed to it, joining `m=1` chunks (also across
 * feeds) and inflating `o=z`. Images keep their latest upload by id; an edit (a=f) overwrites its
 * rectangle in place. A reader of a growing stream pays for the new bytes only.
 */
export function createRgbaDecoder(): RgbaDecoder {
  const uploads = new Map<string, RgbaImage>();
  let pending: { keys: Keys; chunks: string[] } | undefined;
  let touched = new Set<string>();
  const finish = (): void => {
    if (pending === undefined) return;
    const { keys, chunks } = pending;
    const id = keys.i ?? "";
    pending = undefined;
    if (keys.f !== "32") {
      return;
    }
    const raw = Buffer.from(chunks.join(""), "base64");
    const rgba = keys.o === "z" ? inflateSync(raw) : raw;
    if (keys.a !== "f") {
      uploads.set(id, { width: Number(keys.s), height: Number(keys.v), rgba });
      touched.add(id);
      return;
    }
    // An edit overwrites its rectangle of the image's pixels (X=1).
    const image = uploads.get(id);
    if (image === undefined) {
      return;
    }
    const left = Number(keys.x);
    const top = Number(keys.y);
    const width = Number(keys.s);
    const height = Number(keys.v);
    for (let row = 0; row < height; row += 1) {
      rgba.copy(
        image.rgba,
        ((top + row) * image.width + left) * 4,
        row * width * 4,
        (row + 1) * width * 4,
      );
    }
    touched.add(id);
  };
  const feed = (text: string): Set<string> => {
    touched = new Set();
    for (const match of text.matchAll(KITTY_APC_PATTERN)) {
      const keys = parseKeys(match[1] ?? "");
      const payload = match[2] ?? "";
      if (pending !== undefined && continues(pending.keys, keys)) {
        pending.chunks.push(payload);
      } else if (keys.a === "t" || keys.a === "T" || keys.a === "f") {
        pending = { keys, chunks: [payload] };
      } else {
        continue;
      }
      if (keys.m !== "1") {
        finish();
      }
    }
    return touched;
  };
  return { uploads, feed };
}

/** Decode every completed RGBA (f=32) transmission in `bytes`; see {@link createRgbaDecoder}. */
export function decodeRgbaUploads(bytes: Uint8Array | string): Map<string, RgbaImage> {
  const decoder = createRgbaDecoder();
  decoder.feed(typeof bytes === "string" ? bytes : new TextDecoder("latin1").decode(bytes));
  return decoder.uploads;
}

const KITTY_APC_PATTERN = new RegExp(`${ESC}_G([^;${ESC}]*)(?:;([^${ESC}]*))?${ESC}\\\\`, "gu");
