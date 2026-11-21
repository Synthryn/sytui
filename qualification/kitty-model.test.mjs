import assert from "node:assert/strict";
import { test } from "node:test";
import { deflateSync } from "node:zlib";
import { decodeRgbaUploads, replayGraphics, shownRect } from "./kitty-model.mjs";

const apc = (control, payload = "") => `\u001b_G${control}${payload ? `;${payload}` : ""}\u001b\\`;
const frameEnd = "\u001b[?2026l";
const cup = (row, col) => `\u001b[${row};${col}H`;

void test("chunked upload counts once and placement resolves against it", () => {
  const stream =
    apc("a=t,f=32,s=1,v=1,i=7,m=1", "AAAA") +
    apc("m=1", "AAAA") +
    apc("m=0", "AA") +
    cup(3, 4) +
    apc("a=p,i=7,p=1,c=5,r=2,z=-1") +
    frameEnd;
  const replay = replayGraphics(stream, { columns: 80, rows: 24 });
  assert.equal(replay.uploads, 1);
  assert.deepEqual(replay.violations, []);
  assert.deepEqual(replay.leftoverPlacements, ["7/1"]);
  assert.deepEqual(replay.frames[0].placements, 1);
});

void test("placing an image that was deleted earlier is a violation in its frame", () => {
  const stream =
    apc("a=t,i=1,s=1,v=1", "AAAA") +
    apc("a=d,d=I,i=1") +
    apc("a=t,i=2,s=1,v=1", "AAAA") +
    frameEnd +
    apc("a=p,i=1,p=1") +
    frameEnd;
  const replay = replayGraphics(stream);
  assert.equal(replay.violations.length, 1);
  assert.match(replay.violations[0], /frame 1: placement of unknown image 1/u);
});

void test("ED 2 and ED 3 free uploaded images like real Kitty", () => {
  for (const erase of ["\u001b[2J", "\u001b[3J"]) {
    const stream = apc("a=t,i=1,s=2,v=2", "AAAA") + erase + apc("a=p,i=1,p=1") + frameEnd;
    const replay = replayGraphics(stream);
    assert.equal(replay.violations.length, 1);
    assert.match(replay.violations[0], /placement of unknown image 1/u);
  }
  const ordered = "\u001b[2J" + apc("a=t,i=1,s=2,v=2", "AAAA") + apc("a=p,i=1,p=1") + frameEnd;
  assert.deepEqual(replayGraphics(ordered).violations, []);
});

void test("the placement-after-delete capability probe is recognised, not flagged", () => {
  const replay = replayGraphics(
    apc("a=T,i=9,p=1,s=1,v=1,c=1,r=1", "AAAA") + apc("a=d,d=I,i=9") + apc("a=p,i=9,p=2") + frameEnd,
  );
  assert.deepEqual(replay.violations, []);
  assert.deepEqual(replay.negativeProbes, ["9"]);
});

void test("delete semantics: d=i keeps the image, d=I frees it, d=A frees everything", () => {
  const upload = (id) => apc(`a=T,i=${id},p=1,s=1,v=1,c=1,r=1`, "AAAA");
  const afterSoft = replayGraphics(upload(1) + upload(2) + apc("a=d,d=i,i=1") + frameEnd);
  assert.deepEqual(afterSoft.leftoverPlacements, ["2/1"]);
  assert.deepEqual(afterSoft.leftoverImages, ["1", "2"]);
  const afterHard = replayGraphics(upload(1) + upload(2) + apc("a=d,d=I,i=1") + frameEnd);
  assert.deepEqual(afterHard.leftoverImages, ["2"]);
  const afterAll = replayGraphics(upload(1) + upload(2) + apc("a=d,d=A") + frameEnd);
  assert.deepEqual([afterAll.leftoverImages, afterAll.leftoverPlacements], [[], []]);
});

void test("re-uploading an id is a replacement, and stale placements stay until deleted", () => {
  const stream =
    apc("a=T,i=3,p=1,s=1,v=1,c=1,r=1", "AAAA") +
    frameEnd +
    apc("a=t,i=3,s=1,v=1", "BBBB") +
    frameEnd;
  const replay = replayGraphics(stream);
  assert.equal(replay.frames[1].replacements, 1);
  assert.deepEqual(replay.leftoverPlacements, ["3/1"]);
});

void test("a placement beyond the viewport after a resize is reported with its frame", () => {
  const stream = cup(20, 1) + apc("a=T,i=4,p=1,s=1,v=1,c=10,r=6", "AAAA") + frameEnd;
  const replay = replayGraphics(stream, { columns: 80, rows: 24 });
  assert.equal(replay.violations.length, 1);
  assert.match(replay.violations[0], /frame 0: placement 4\/1 exceeds 80x24/u);
});

void test("unterminated APC and unknown delete forms are not silently accepted", () => {
  assert.throws(() => replayGraphics("\u001b_Ga=t,i=1"), /unterminated APC/u);
  assert.equal(replayGraphics(apc("a=d,d=x,x=1")).unmodelled.length, 1);
});

void test("terminal replies in an input-recording transcript are not mistaken for commands", () => {
  const replay = replayGraphics(
    apc("a=q,i=33,s=1,v=1,f=24", "AAAA") +
      apc("i=33", "OK") +
      apc("i=35,p=3", "ENOENT: image not found") +
      frameEnd,
  );
  assert.equal(replay.responses, 2);
  assert.deepEqual(replay.unmodelled, []);
  assert.equal(replay.commands.length, 1);
});

void test("decodeRgbaUploads joins chunks and inflates o=z uploads", () => {
  const rgba = Buffer.from([255, 0, 0, 255, 0, 0, 255, 255]);
  const packed = deflateSync(rgba).toString("base64");
  const half = Math.floor(packed.length / 2);
  const stream =
    apc("a=t,f=32,o=z,s=2,v=1,i=9,m=1", packed.slice(0, half)) +
    apc("m=0", packed.slice(half)) +
    apc("a=t,f=32,s=1,v=1,i=1", "AAAAAA==");
  const uploads = decodeRgbaUploads(stream);
  assert.deepEqual(uploads.get("9"), { width: 2, height: 1, rgba });
  assert.equal(uploads.get("1").rgba.length, 4);
});

void test("a 1x1 a=t upload is content whatever its footprint; only a=T 1x1 is a probe", () => {
  const upload = (footprint) =>
    replayGraphics(
      apc("a=t,f=32,s=1,v=1,i=3", "AAAA") + apc(`a=p,i=3,p=1,${footprint},z=-1`) + frameEnd,
    );
  for (const footprint of ["c=80,r=24", "c=1,r=1"]) {
    const scrim = upload(footprint);
    assert.equal(scrim.contentUploads, 1, footprint);
    assert.deepEqual(scrim.frames[0].uploadSizes, ["1x1"]);
    assert.equal(scrim.frames[0].uploadBytes, 4);
    assert.equal(scrim.livePlacements[0].content, true);
  }
  // Placed over several cells, an a=T 1x1 is still a probe: the action says so, not the footprint.
  const probe = replayGraphics(apc("a=T,i=9,p=1,s=1,v=1,c=3,r=2", "AAAA") + frameEnd);
  assert.equal(probe.contentUploads, 0);
  assert.equal(probe.livePlacements[0].content, false);
  // An a=q query stores nothing, so it is neither an upload nor content.
  const query = replayGraphics(apc("a=q,i=31,s=1,v=1,t=d,f=24", "AAAA") + frameEnd);
  assert.equal(query.uploads, 0);
  assert.equal(query.contentUploads, 0);
  assert.deepEqual(query.unmodelled, []);
});

const at = (keys) => ({ keys, col: 3, row: 2 });

void test("a placement given columns and rows is drawn scaled to that cell box", () => {
  const cell = { width: 10, height: 22 };
  const upload = { width: 90, height: 44 };
  // A 22 px crop over two rows is 44 px tall, from the cell origin plus the offset.
  assert.deepEqual(
    shownRect(at({ y: "6", w: "90", h: "22", c: "9", r: "2", Y: "6" }), upload, cell),
    {
      crop: { left: 0, top: 6, width: 90, height: 22 },
      left: 20,
      top: 28,
      width: 90,
      height: 44,
    },
  );
  // Without a cell box the crop keeps its own size.
  const own = shownRect(at({ y: "6", w: "90", h: "22", Y: "6" }), upload, cell);
  assert.deepEqual([own.width, own.height], [90, 22]);
});

void test("an a=f edit is counted apart from uploads and needs a resident image", () => {
  const pixels = Buffer.alloc(4 * 4 * 4).toString("base64");
  const patch = Buffer.alloc(2 * 1 * 4, 255).toString("base64");
  const edit = (id) => apc(`a=f,q=2,f=32,t=d,s=2,v=1,i=${id},x=1,y=2,r=1,X=1`, patch);
  const stream =
    apc("a=t,f=32,s=4,v=4,i=7", pixels) + edit(7) + edit(8) + apc("a=p,i=7,p=1,c=1,r=1") + frameEnd;
  const replay = replayGraphics(stream, { columns: 80, rows: 24 });
  assert.equal(replay.contentUploads, 1);
  assert.equal(replay.edits, 1);
  assert.equal(replay.frames[0].edits, 1);
  assert.equal(replay.frames[0].uploadBytes, 4 * 4 * 4 + 2 * 1 * 4);
  assert.deepEqual(replay.violations, ["frame 0: edit of unknown image 8"]);
  assert.deepEqual(replay.unmodelled, []);
});

void test("decoded uploads carry the edits that followed them", () => {
  const patch = Buffer.alloc(2 * 1 * 4, 255);
  const stream =
    apc("a=t,f=32,s=4,v=4,i=7", Buffer.alloc(4 * 4 * 4).toString("base64")) +
    apc("a=f,q=2,f=32,t=d,s=2,v=1,i=7,x=1,y=2,r=1,X=1,o=z", deflateSync(patch).toString("base64"));
  const { rgba } = decodeRgbaUploads(stream).get("7");
  const lit = [];
  for (let offset = 0; offset < rgba.length; offset += 4) {
    if (rgba[offset] === 255) {
      lit.push([(offset / 4) % 4, Math.floor(offset / 16)]);
    }
  }
  assert.deepEqual(lit, [
    [1, 2],
    [2, 2],
  ]);
});
