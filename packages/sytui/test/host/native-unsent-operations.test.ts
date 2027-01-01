import { describe, expect, it } from "vitest";
import { createNativeSession } from "../../src/host/native-loader.ts";
import { NATIVE_WIRE_PROTOCOL_REVISION as REVISION } from "../../src/spec/generated/native-wire.ts";

const u16 = (value: number): number[] => [value & 255, value >>> 8];
const u32 = (value: number): number[] => [...u16(value & 65_535), ...u16(value >>> 16)];
const u64 = (value: number): number[] => [...u32(value), ...u32(0)];
const handle = (node: number): number[] => [...u64(1), ...u64(node), ...u64(1)];
const text = (value: string): number[] => [
  ...u32(value.length),
  ...new TextEncoder().encode(value),
];

/** A root with one text, then `operations`, in one transaction. */
function batch(...operations: readonly (readonly number[])[]): Uint8Array {
  const all = [
    [1, ...handle(1)],
    [3, ...handle(2), ...handle(1), ...text("words")],
    ...operations,
    [7, ...u64(1)],
  ];
  return Uint8Array.from([
    ...new TextEncoder().encode("SYTM"),
    ...u16(REVISION.major),
    ...u16(REVISION.minor),
    ...u16(all.length),
    ...all.flat(),
  ]);
}

function commit(bytes: Uint8Array): unknown {
  const session = createNativeSession({ headless: true });
  try {
    return session.commit(bytes);
  } finally {
    session.dispose();
  }
}

describe("the shipped native module", () => {
  it("takes a batch of the operations the renderer sends", () => {
    const acknowledgement = commit(batch([4, ...handle(2), ...text("other")]));
    expect(acknowledgement).toMatchObject({ accepted: true, transaction: "1" });
  });

  // Well-formed operations of the protocol that nothing in the package sends: the module leaves
  // out their code, so it must not know them.
  it.each([
    ["removing a style", 14, [...handle(2), ...text("color")]],
    ["inserting text", 15, [...handle(2), ...u32(0), ...text("more ")]],
    ["deleting text", 16, [...handle(2), ...u32(0), ...u32(1)]],
  ])("refuses %s", (_name, tag, body) => {
    expect(() => commit(batch([tag, ...body]))).toThrow(
      `mutation operation tag ${String(tag)} is unknown`,
    );
  });
});
