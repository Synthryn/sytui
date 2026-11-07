// Kitty graphics protocol model: parses APC `_G` commands out of a raw terminal
// byte stream and replays them against a store of images and placements, frame
// by frame, so qualification scenarios can assert upload/placement/delete
// behavior without a real terminal.
//
// A frame ends at each synchronized-output end marker (CSI ? 2026 l); bytes after
// the last marker form a trailing frame. Cursor tracking is limited to absolute
// CUP (CSI r;c H), which is how placements are positioned.

import { inflateSync } from "node:zlib";

const ESC = "\u001b";
const FRAME_END = `${ESC}[?2026l`;
const APC_START = `${ESC}_G`;
const ST = `${ESC}\\`;
const CUP = new RegExp(`${ESC}\\[(\\d*)(?:;(\\d*))?H`, "gu");
const ALT_SCREEN_EXIT = `${ESC}[?1049l`;

/** @typedef {{ action: string, imageId: string | undefined, placementId: string | undefined, keys: Record<string, string>, payloadLength: number, frame: number, offset: number, row: number | undefined, col: number | undefined }} KittyCommand */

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

/** Byte offsets just after every synchronized-output end marker. */
function syncBoundaries(text) {
  const found = [];
  for (let at = text.indexOf(FRAME_END); at >= 0; at = text.indexOf(FRAME_END, at + 1)) {
    found.push(at + FRAME_END.length);
  }
  return found;
}

/**
 * Split a byte stream into graphics commands and frames. A frame boundary is
 * a synchronized-output end marker or any caller-supplied byte offset (the PTY
 * runner supplies idle-gap offsets for hosts that do not use mode 2026).
 * @param {Uint8Array | string} bytes
 * @param {number[]} [extraBoundaries]
 * @returns {{ commands: KittyCommand[], clears: number[], frameCount: number, altScreenExits: number, boundaries: number[] }}
 */
export function parseGraphicsStream(bytes, extraBoundaries = []) {
  const text = typeof bytes === "string" ? bytes : new TextDecoder("latin1").decode(bytes);
  const boundaries = [...new Set([...syncBoundaries(text), ...extraBoundaries])].toSorted(
    (a, b) => a - b,
  );
  const commands = [];
  let responses = 0;
  let frame = 0;
  let cursor;
  let position = 0;
  for (let apc = text.indexOf(APC_START); apc >= 0; apc = text.indexOf(APC_START, position)) {
    const end = text.indexOf(ST, apc);
    if (end < 0) {
      throw new Error(`unterminated APC graphics command at byte ${apc}`);
    }
    cursor = trackCursor(text.slice(position, apc), cursor);
    while (frame < boundaries.length && boundaries[frame] <= apc) {
      frame += 1;
    }
    const body = text.slice(apc + APC_START.length, end);
    const controlKeys = parseKeys(body.split(";", 1)[0]);
    if (controlKeys.a === undefined && controlKeys.m === undefined) {
      responses += 1; // terminal reply (OK / ENOENT), present in transcripts that record input
      position = end + ST.length;
      continue;
    }
    const semi = body.indexOf(";");
    const keys = parseKeys(semi < 0 ? body : body.slice(0, semi));
    commands.push({
      action: keys.a ?? "",
      imageId: keys.i,
      placementId: keys.p,
      keys,
      payloadLength: semi < 0 ? 0 : body.length - semi - 1,
      frame,
      offset: apc,
      row: cursor?.row,
      col: cursor?.col,
    });
    position = end + ST.length;
  }
  const clears = [];
  for (const match of text.matchAll(new RegExp(`${ESC}\\[[23]J`, "gu"))) {
    clears.push(match.index);
  }
  return {
    commands,
    clears,
    frameCount: boundaries.length + 1,
    responses,
    altScreenExits: text.split(ALT_SCREEN_EXIT).length - 1,
    boundaries,
  };
}

/**
 * Replay commands. `viewport` ({columns, rows}) enables bounds checks.
 * @param {Uint8Array | string} bytes
 * @param {{ columns: number, rows: number }} [viewport]
 * @param {number[]} extraBoundaries
 */
export function replayGraphics(bytes, viewport, extraBoundaries = []) {
  const parsed = parseGraphicsStream(bytes, extraBoundaries);
  const images = new Map();
  const placements = new Map();
  const violations = [];
  const unmodelled = [];
  const frames = Array.from({ length: parsed.frameCount }, (_, index) => ({
    index,
    uploads: 0,
    /** Decoded pixel bytes of the uploads other than the 1x1 capability probes. */
    uploadBytes: 0,
    /** Pixel size of each of those uploads, as `WxH`. */
    uploadSizes: [],
    replacements: 0,
    placements: 0,
    deletes: 0,
    imagesResident: 0,
    placementsVisible: 0,
  }));
  let chunking;
  let lastDeleted;
  const negativeProbes = [];
  let uploadedTotal = 0;
  let contentUploads = 0;
  const placedImages = new Set();
  const everPlaced = new Map();

  const finishUpload = (command, keys) => {
    const id = keys.i ?? command.imageId;
    const replacing = images.has(id);
    images.set(id, { format: keys.f ?? "32", width: keys.s, height: keys.v });
    frames[command.frame].uploads += 1;
    uploadedTotal += 1;
    if (keys.s !== "1" || keys.v !== "1") {
      contentUploads += 1;
      frames[command.frame].uploadSizes.push(`${keys.s}x${keys.v}`);
      frames[command.frame].uploadBytes +=
        Number(keys.s) * Number(keys.v) * (keys.f === "24" ? 3 : 4);
    }
    if (replacing) {
      frames[command.frame].replacements += 1;
    }
    if (command.action === "T") {
      placeCommand(command, true);
    }
  };

  const placeCommand = (command, inline = false) => {
    const id = command.imageId;
    if (!images.has(id)) {
      if (lastDeleted?.id === id && lastDeleted.index + 1 === command.index) {
        // Capability probe: placing the image just deleted must fail (ENOENT).
        negativeProbes.push(id);
        return;
      }
      violations.push(`frame ${command.frame}: placement of unknown image ${id}`);
      return;
    }
    placedImages.add(id);
    frames[command.frame].placements += 1;
    const image = images.get(id);
    // A uniform surface (a scrim) uploads as 1x1 and is scaled by the placement
    // footprint, so a 1x1 image placed over more than one cell is content.
    const scaled =
      image.width === "1" &&
      image.height === "1" &&
      Number(command.keys.c ?? 0) * Number(command.keys.r ?? 0) > 1;
    if (scaled && !image.countedAsContent) {
      image.countedAsContent = true;
      contentUploads += 1;
      frames[command.frame].uploadSizes.push("1x1");
      frames[command.frame].uploadBytes += image.format === "24" ? 3 : 4;
    }
    const key = `${id}/${command.placementId ?? "0"}`;
    const spec = {
      offset: command.offset,
      content: image.width !== "1" || scaled,
      id,
      row: command.row,
      col: command.col,
      c: Number(command.keys.c ?? 0),
      r: Number(command.keys.r ?? 0),
      z: Number(command.keys.z ?? 0),
    };
    placements.set(key, spec);
    everPlaced.set(key, spec);
    if (viewport && spec.row !== undefined && spec.col !== undefined && spec.c > 0 && spec.r > 0) {
      const inside =
        spec.row + spec.r - 1 <= viewport.rows && spec.col + spec.c - 1 <= viewport.columns;
      if (!inside) {
        violations.push(
          `frame ${command.frame}: placement ${key} exceeds ${viewport.columns}x${viewport.rows} (row ${spec.row}, col ${spec.col}, ${spec.c}x${spec.r})${inline ? " [inline]" : ""}`,
        );
      }
    }
  };

  const deleteCommand = (command) => {
    frames[command.frame].deletes += 1;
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
      unmodelled.push(`frame ${command.frame}: unmodelled delete d=${what}`);
    }
  };

  let lastFrame = 0;
  const snapshot = (upTo) => {
    for (let index = lastFrame; index < upTo; index += 1) {
      frames[index].imagesResident = images.size;
      frames[index].placementsVisible = placements.size;
    }
    lastFrame = upTo;
  };

  // Kitty frees every image and placement on ED 2 / ED 3 (CSI 2 J, CSI 3 J).
  let clearIndex = 0;
  const applyClears = (before) => {
    while (clearIndex < parsed.clears.length && parsed.clears[clearIndex] < before) {
      images.clear();
      placements.clear();
      clearIndex += 1;
    }
  };
  for (const [index, parsedCommand] of parsed.commands.entries()) {
    const command = { ...parsedCommand, index };
    applyClears(command.offset);
    snapshot(command.frame);
    const continuation =
      chunking !== undefined && command.action === "" && command.keys.m !== undefined;
    if (continuation) {
      if (command.keys.m !== "1") {
        const started = chunking;
        chunking = undefined;
        finishUpload(started.command, started.keys);
      }
      continue;
    }
    if (command.action === "t" || command.action === "T") {
      if (command.keys.m === "1") {
        chunking = { command, keys: command.keys };
        continue;
      }
      finishUpload(command, command.keys);
    } else if (command.action === "p") {
      placeCommand(command);
    } else if (command.action === "d") {
      deleteCommand(command);
      lastDeleted = { id: command.imageId, index };
    } else if (command.action !== "q") {
      unmodelled.push(`frame ${command.frame}: unmodelled action a=${command.action}`);
    }
  }
  if (chunking) {
    violations.push("upload left unterminated (m=1 without final chunk)");
  }
  applyClears(Number.POSITIVE_INFINITY);
  snapshot(parsed.frameCount);
  const orphans = [...images.keys()].filter((id) => !placedImages.has(id));
  return {
    ...parsed,
    frames,
    violations,
    unmodelled,
    negativeProbes,
    orphans,
    uploads: uploadedTotal,
    /** Uploads other than the 1x1 capability probes. */
    contentUploads,
    leftoverImages: [...images.keys()],
    leftoverPlacements: [...placements.keys()],
    livePlacements: [...placements.values()],
    /** Latest spec of every placement ever made, deleted or not. */
    placementHistory: [...everPlaced.values()],
  };
}

/**
 * Decode every completed RGBA (f=32) transmission, joining `m=1` chunks and
 * inflating `o=z`. Images keep their latest upload by id.
 * @param {Uint8Array | string} bytes
 * @returns {Map<string, { width: number, height: number, rgba: Buffer }>}
 */
export function decodeRgbaUploads(bytes) {
  const text = typeof bytes === "string" ? bytes : new TextDecoder("latin1").decode(bytes);
  const uploads = new Map();
  let pending;
  const finish = () => {
    const { keys, chunks } = pending;
    pending = undefined;
    if (keys.f !== "32") {
      return;
    }
    const raw = Buffer.from(chunks.join(""), "base64");
    uploads.set(keys.i, {
      width: Number(keys.s),
      height: Number(keys.v),
      rgba: keys.o === "z" ? inflateSync(raw) : raw,
    });
  };
  for (const match of text.matchAll(KITTY_APC_PATTERN)) {
    const keys = parseKeys(match[1]);
    const payload = match[2] ?? "";
    if (keys.a === "t" || keys.a === "T") {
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
  return uploads;
}

const KITTY_APC_PATTERN = new RegExp(`${ESC}_G([^;${ESC}]*)(?:;([^${ESC}]*))?${ESC}\\\\`, "gu");
