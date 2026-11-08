import { memo, useState, type ReactElement } from "react";
import { expect, it, vi } from "vitest";
import type { ClassPolicy } from "@sytui/react";
import { createHarness, decode } from "./direct-helpers.ts";

const ROWS = 1_000;
const setters = new Map<number, (value: string) => void>();

const Row = memo(function Row({ index }: { readonly index: number }): ReactElement {
  const [label, setLabel] = useState(`row ${String(index)}`);
  setters.set(index, setLabel);
  return (
    <view className="flex">
      <text className="font-bold">{label}</text>
    </view>
  );
});

it("updates one leaf of a 2,000-node tree with one set-text and one commit", () => {
  const admit = vi.fn<(source: string) => string>((source) => source);
  const classPolicy: ClassPolicy = { admit };
  const h = createHarness({ classPolicy });
  h.root.render(
    <view>
      {Array.from({ length: ROWS }, (_, index) => (
        <Row key={index} index={index} />
      ))}
    </view>,
  );
  const mount = h.take();
  // 1 root + 1 container + ROWS rows (view + text) = 2,002 native nodes.
  expect(decode(mount).filter((op) => op.kind.startsWith("create-"))).toHaveLength(2 + 2 * ROWS);
  const admitted = admit.mock.calls.length;

  const set = setters.get(731);
  if (set === undefined) throw new Error("row 731 did not mount");
  h.root.flushSync(() => set("row 731 changed"));
  const update = h.take();
  const operations = decode(update);
  expect(h.lines(update)).toEqual([
    `set-text n${String(1 + 1 + 731 * 2 + 2)} "row 731 changed"`,
    "commit 2",
  ]);
  expect(operations).toHaveLength(2);
  // Wire size: batch header 10 + set-text (tag 1 + handle 24 + length 4 + text) + commit 9.
  expect(update?.encoded.byteLength).toBe(10 + (1 + 24 + 4 + "row 731 changed".length) + 9);
  expect(update?.interaction).toBeNull();
  // The update walked no classes: policy untouched, nothing else re-sent.
  expect(admit.mock.calls.length).toBe(admitted);
});
