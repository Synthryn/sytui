import { describe, expect, it } from "vitest";
import { decodeRgbaUploads, replayGraphics } from "../src/testing-kitty-model.ts";

const apc = (keys: string, payload: string): string => `\u001b_G${keys};${payload}\u001b\\`;
const base64 = (bytes: readonly number[]): string => Buffer.from(bytes).toString("base64");

describe("chunked frame edits", () => {
  // Kitty repeats a=f on every chunk of an edit, where an upload's later chunks name no action.
  const edit = base64([1, 2, 3, 4, 5, 6, 7, 8]);
  const output =
    apc("a=t,f=32,s=2,v=2,i=7,m=0", base64(Array.from({ length: 16 }, () => 0))) +
    apc("a=f,f=32,s=2,v=1,i=7,x=0,y=1,X=1,r=1,m=1", edit.slice(0, 4)) +
    apc("a=f,i=7,r=1,q=2,m=0", edit.slice(4));

  it("is one terminated transmission", () => {
    expect(replayGraphics(output).violations).toEqual([]);
  });

  it("writes every chunk into the edited rectangle", () => {
    expect([...(decodeRgbaUploads(output).get("7")?.rgba ?? [])]).toEqual([
      0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8,
    ]);
  });
});
