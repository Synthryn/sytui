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
    /** In-place edits of an uploaded image (a=f); their pixel bytes count in \`uploadBytes\`. */
    edits: 0,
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
  let edits = 0;
  const placedImages = new Set();
  const everPlaced = new Map();

  const finishUpload = (command, keys) => {
    const id = keys.i ?? command.imageId;
    const replacing = images.has(id);
    // A capability probe transmits its 1x1 image with a=T; every content upload, including a
    // uniform 1x1 surface that the placement footprint scales (a scrim), transmits with a=t.
    // (The a=q queries never reach the store.) The protocol action decides, not the size.
    const probe = command.action === "T" && keys.s === "1" && keys.v === "1";
    images.set(id, { format: keys.f ?? "32", width: keys.s, height: keys.v, probe });
    frames[command.frame].uploads += 1;
    uploadedTotal += 1;
    if (!probe) {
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

  // a=f replaces a rectangle of an uploaded image's root frame; the image keeps its id and size.
  const finishEdit = (command, keys) => {
    if (!images.has(keys.i ?? command.imageId)) {
      violations.push(`frame ${command.frame}: edit of unknown image ${keys.i}`);
      return;
    }
    edits += 1;
    frames[command.frame].edits += 1;
    frames[command.frame].uploadBytes +=
      Number(keys.s) * Number(keys.v) * (keys.f === "24" ? 3 : 4);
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
    const key = `${id}/${command.placementId ?? "0"}`;
    const spec = {
      offset: command.offset,
      content: !image.probe,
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
        (started.command.action === "f" ? finishEdit : finishUpload)(started.command, started.keys);
      }
      continue;
    }
    if (command.action === "t" || command.action === "T" || command.action === "f") {
      if (command.keys.m === "1") {
        chunking = { command, keys: command.keys };
        continue;
      }
      (command.action === "f" ? finishEdit : finishUpload)(command, command.keys);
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
    /** In-place edits (a=f) of uploaded images. */
    edits,
    leftoverImages: [...images.keys()],
    leftoverPlacements: [...placements.keys()],
    livePlacements: [...placements.values()],
    /** Latest spec of every placement ever made, deleted or not. */
    placementHistory: [...everPlaced.values()],
  };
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

/**
 * Where a terminal draws a placement: its crop of `upload` (`x,y,w,h`) from the cell the cursor
 * was in plus the `X,Y` pixel offsets, scaled to `c` columns by `r` rows when either is given and
 * at the crop's own size otherwise.
 * @param {{ keys: Record<string, string>, col: number, row: number }} command
 * @param {{ width: number, height: number }} upload
 * @param {{ width: number, height: number }} cell
 */
export function shownRect(command, upload, cell) {
  const number = (name, fallback) => Number(command.keys[name] ?? fallback);
  const crop = {
    left: number("x", 0),
    top: number("y", 0),
    width: number("w", upload.width),
    height: number("h", upload.height),
  };
  return {
    crop,
    left: (command.col - 1) * cell.width + number("X", 0),
    top: (command.row - 1) * cell.height + number("Y", 0),
    width: command.keys.c === undefined ? crop.width : number("c", 0) * cell.width,
    height: command.keys.r === undefined ? crop.height : number("r", 0) * cell.height,
  };
}
