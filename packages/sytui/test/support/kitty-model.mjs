// Kitty graphics protocol model: replays the APC `_G` commands of a raw terminal byte stream
// against a store of images and placements. Cursor tracking is limited to absolute CUP
// (CSI r;c H), which is how placements are positioned.

import { inflateSync } from "node:zlib";

const ESC = "\u001b";
const APC_START = `${ESC}_G`;
const ST = `${ESC}\\`;
const CUP = new RegExp(`${ESC}\\[(\\d*)(?:;(\\d*))?H`, "gu");
const SCREEN_CLEAR = new RegExp(`${ESC}\\[[23]J`, "gu");

/** @typedef {{ action: string, imageId: string | undefined, placementId: string | undefined, keys: Record<string, string>, offset: number, row: number | undefined, col: number | undefined }} KittyCommand */

function parseKeys(control) {
  const keys = {};
  for (const pair of control.split(",")) {
    const eq = pair.indexOf("=");
    if (eq > 0) {
      keys[pair.slice(0, eq)] = pair.slice(eq + 1);
    }
  }
  return keys;
}

/** Last absolute cursor position (1-based) in text, or the previous one. */
function trackCursor(text, previous) {
  let cursor = previous;
  for (const match of text.matchAll(CUP)) {
    cursor = { row: Number(match[1] || 1), col: Number(match[2] || 1) };
  }
  return cursor;
}

/** @returns {KittyCommand[]} */
function parseGraphicsCommands(text) {
  const commands = [];
  let cursor;
  let position = 0;
  for (let apc = text.indexOf(APC_START); apc >= 0; apc = text.indexOf(APC_START, position)) {
    const end = text.indexOf(ST, apc);
    if (end < 0) {
      throw new Error(`unterminated APC graphics command at byte ${apc}`);
    }
    cursor = trackCursor(text.slice(position, apc), cursor);
    position = end + ST.length;
    const keys = parseKeys(text.slice(apc + APC_START.length, end).split(";", 1)[0]);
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

/** @param {Uint8Array | string} bytes */
export function replayGraphics(bytes) {
  const text = typeof bytes === "string" ? bytes : new TextDecoder("latin1").decode(bytes);
  const images = new Map();
  const placements = new Map();
  const violations = [];
  const unmodelled = [];
  let chunking;
  let lastDeleted;

  const placeCommand = (command) => {
    const id = command.imageId;
    const image = images.get(id);
    if (image === undefined) {
      // Capability probe: placing the image just deleted must fail (ENOENT).
      if (lastDeleted?.id === id && lastDeleted.index + 1 === command.index) return;
      violations.push(`byte ${command.offset}: placement of unknown image ${id}`);
      return;
    }
    // A virtual placement keeps the image alive and shows nothing without placeholder cells.
    if (command.keys.U === "1") return;
    placements.set(`${id}/${command.placementId ?? "0"}`, {
      content: !image.probe,
      id,
      row: command.row,
      col: command.col,
      c: Number(command.keys.c ?? 0),
      r: Number(command.keys.r ?? 0),
      z: Number(command.keys.z ?? 0),
    });
  };

  const finishUpload = (command) => {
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
  const finishEdit = (command) => {
    if (!images.has(command.imageId)) {
      violations.push(`byte ${command.offset}: edit of unknown image ${command.imageId}`);
    }
  };

  const finishTransmission = (command) =>
    (command.action === "f" ? finishEdit : finishUpload)(command);

  const deleteCommand = (command) => {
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
  const applyClears = (before) => {
    while (clearIndex < clears.length && clears[clearIndex] < before) {
      images.clear();
      placements.clear();
      clearIndex += 1;
    }
  };

  for (const [index, parsed] of parseGraphicsCommands(text).entries()) {
    const command = { ...parsed, index };
    applyClears(command.offset);
    if (chunking !== undefined && command.action === "" && command.keys.m !== undefined) {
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

/**
 * Decode completed RGBA (f=32) transmissions as text is fed to it, joining `m=1` chunks (also across
 * feeds) and inflating `o=z`. Images keep their latest upload by id; an edit (a=f) overwrites its
 * rectangle in place. `feed` returns the ids that text uploaded or edited, so a reader of a growing
 * stream pays for the new bytes only.
 * @returns {{ uploads: Map<string, { width: number, height: number, rgba: Buffer }>, feed: (text: string) => Set<string> }}
 */
export function createRgbaDecoder() {
  const uploads = new Map();
  let pending;
  let touched = new Set();
  const finish = () => {
    const { keys, chunks } = pending;
    pending = undefined;
    if (keys.f !== "32") {
      return;
    }
    const raw = Buffer.from(chunks.join(""), "base64");
    const rgba = keys.o === "z" ? inflateSync(raw) : raw;
    if (keys.a !== "f") {
      uploads.set(keys.i, { width: Number(keys.s), height: Number(keys.v), rgba });
      touched.add(keys.i);
      return;
    }
    // An edit overwrites its rectangle of the image's pixels (X=1).
    const image = uploads.get(keys.i);
    if (image === undefined) {
      return;
    }
    const [left, top, width, height] = [keys.x, keys.y, keys.s, keys.v].map(Number);
    for (let row = 0; row < height; row += 1) {
      rgba.copy(
        image.rgba,
        ((top + row) * image.width + left) * 4,
        row * width * 4,
        (row + 1) * width * 4,
      );
    }
    touched.add(keys.i);
  };
  const feed = (text) => {
    touched = new Set();
    for (const match of text.matchAll(KITTY_APC_PATTERN)) {
      const keys = parseKeys(match[1]);
      const payload = match[2] ?? "";
      if (keys.a === "t" || keys.a === "T" || keys.a === "f") {
        pending = { keys, chunks: [payload] };
      } else if (pending && keys.a === undefined && keys.m !== undefined) {
        pending.chunks.push(payload);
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

/**
 * Decode every completed RGBA (f=32) transmission in `bytes`; see {@link createRgbaDecoder}.
 * @param {Uint8Array | string} bytes
 * @returns {Map<string, { width: number, height: number, rgba: Buffer }>}
 */
export function decodeRgbaUploads(bytes) {
  const decoder = createRgbaDecoder();
  decoder.feed(typeof bytes === "string" ? bytes : new TextDecoder("latin1").decode(bytes));
  return decoder.uploads;
}

const KITTY_APC_PATTERN = new RegExp(`${ESC}_G([^;${ESC}]*)(?:;([^${ESC}]*))?${ESC}\\\\`, "gu");
