import assert from "node:assert/strict";
import { test } from "node:test";
import { summarizeProbeReplies } from "./probe-replies.mjs";

const apc = (control, payload = "") => `\u001b_G${control}${payload ? `;${payload}` : ""}\u001b\\`;

// The static-composition proof as the host sends it: a quiet transmit, then placements
// that expect a reply (the second after the image was freed, so it must fail).
const staticProof =
  apc("a=T,q=1,f=32,t=d,s=1,v=1,i=35,p=1,z=-1", "AAAAAA==") +
  apc("a=p,i=35,p=2,c=1,r=1,C=1,z=1") +
  apc("a=d,q=2,i=35,d=I") +
  apc("a=p,i=35,p=3,c=1,r=1,C=1");

void test("a terminal that answers every proof command leaves nothing silent", () => {
  const transcript =
    apc("i=33,s=1,v=1,a=q,t=d,f=24", "AAAA") +
    apc("i=33", "OK") +
    staticProof +
    apc("i=35,p=2", "OK") +
    apc("i=35,p=3", "ENOENT: image not found");
  const probe = summarizeProbeReplies(Buffer.from(transcript, "latin1"));
  assert.deepEqual(
    probe.queries.map(({ action, image, placement, reply }) => [action, image, placement, reply]),
    [
      ["q", "33", undefined, "OK"],
      ["p", "35", "2", "OK"],
      ["p", "35", "3", "ENOENT: image not found"],
    ],
  );
  assert.deepEqual(probe.unmatchedReplies, []);
  assert.equal(probe.summary, "3/3 Kitty probe commands answered");
});

void test("a terminal that answers the capability query but not the placement proof is reported silent", () => {
  const transcript =
    apc("i=33,s=1,v=1,a=q,t=d,f=24", "AAAA") +
    apc("i=33", "OK") +
    staticProof +
    "\u001b[?65;4;6;18;22c";
  const probe = summarizeProbeReplies(Buffer.from(transcript, "latin1"));
  assert.deepEqual(
    probe.queries.map(({ action, placement, reply }) => [action, placement, reply]),
    [
      ["q", undefined, "OK"],
      ["p", "2", null],
      ["p", "3", null],
    ],
  );
  assert.equal(
    probe.summary,
    "1/3 Kitty probe commands answered; silent: a=p i=35 p=2, a=p i=35 p=3",
  );
});

void test("a reply only answers a command that came before it", () => {
  const transcript = apc("i=7", "OK") + apc("i=7,s=1,v=1,a=q,f=24", "AAAA");
  const probe = summarizeProbeReplies(Buffer.from(transcript, "latin1"));
  assert.equal(probe.queries[0].reply, null);
  assert.deepEqual(probe.unmatchedReplies, ["i=7;OK"]);
});
