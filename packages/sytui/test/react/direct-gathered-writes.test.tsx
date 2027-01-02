import { createElement as h, type ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { createDirectInteractionGraph } from "../../src/direct-interaction-graph.ts";
import { DirectFramePublisher } from "../../src/direct-frame-publisher.ts";
import { NativeMutationTransactionAllocator } from "../../src/host/index.ts";
import { decodeSliceMutationCommit } from "../../src/jsx/index.ts";
import { renderContext as context } from "../native-facade-fixtures.ts";
import { createHarness, decode, MirrorTree } from "./direct-helpers.ts";

/** A page of `seed`: rows that come, go, move and change, and a field with an optional placeholder. */
function page(random: () => number): ReactElement {
  const pick = (count: number): number => Math.floor(random() * count);
  const rows = Array.from({ length: 6 }, (_, id) => id)
    .filter(() => random() < 0.7)
    .toSorted(() => random() - 0.5);
  return h(
    "view",
    random() < 0.5 ? { id: `page-${pick(3)}` } : {},
    rows.map((id) =>
      id % 3 === 0
        ? h("input", {
            key: id,
            value: `value ${pick(4)}`,
            ...(random() < 0.5 ? { placeholder: `hint ${pick(3)}` } : {}),
          })
        : h(
            "view",
            { key: id, ...(random() < 0.5 ? { title: `t${pick(3)}` } : {}) },
            `text ${pick(4)}`,
          ),
    ),
  );
}

function seeded(seed: number): () => number {
  let state = seed;
  return () => (state = (state * 48_271) % 2_147_483_647) / 2_147_483_647;
}

function publisherOf(): DirectFramePublisher {
  return new DirectFramePublisher({
    graph: createDirectInteractionGraph({}),
    sessionGeneration: 1n,
    transactionAllocator: new NativeMutationTransactionAllocator(),
    onCommitted: undefined,
    overlays: () => ({ roots: [], handles: new Map(), formerIds: new Set() }),
    requestFrame: vi.fn<() => void>(),
  });
}

describe("changes gathered before a frame goes out", () => {
  it("give the same tree however many changes one frame carries, and when frames are given up", () => {
    for (let seed = 1; seed <= 40; seed += 1) {
      const pages = seeded(seed);
      const elements = Array.from({ length: 30 }, () => page(pages));

      const each = createHarness();
      const sent = new MirrorTree();
      for (const element of elements) {
        each.root.render(element);
        each.root.flush();
        const commit = each.take();
        if (commit !== null) sent.apply(decode(commit));
      }

      const gathered = createHarness();
      const late = new MirrorTree();
      const chance = seeded(seed + 1_000);
      const publisher = publisherOf();
      for (const [index, element] of elements.entries()) {
        gathered.root.render(element);
        gathered.root.flush();
        const last = index === elements.length - 1;
        if (!last && chance() < 0.5) continue;
        publisher.stage(gathered.root.take());
        const output = publisher.publish(context);
        if (!last && chance() < 0.5) output.onAbort?.();
        else {
          if (output.direct === undefined) throw new Error("direct payload missing");
          late.apply(decodeSliceMutationCommit(output.direct.encoded).operations);
          output.direct.submitted = true;
        }
      }
      expect(late.dump(), `seed ${seed}`).toBe(sent.dump());
      expect(late.properties(), `seed ${seed}`).toEqual(sent.properties());
    }
  });

  it("send a text once that was typed letter by letter between two frames", () => {
    const harness = createHarness();
    for (let length = 7_000; length < 10_000; length += 1) {
      harness.root.render(h("input", { value: "x".repeat(length) }));
      harness.root.flush();
    }
    expect(harness.take()?.encoded.byteLength).toBeLessThan(40_000);
  });

  it("send a text once whose frames were all given up", () => {
    const { root } = createHarness();
    const publisher = publisherOf();
    let encoded = 0;
    for (let length = 7_000; length < 7_600; length += 1) {
      root.render(h("input", { value: "x".repeat(length) }));
      root.flush();
      publisher.stage(root.take());
      const output = publisher.publish(context);
      encoded = output.direct?.encoded.byteLength ?? 0;
      output.onAbort?.();
    }
    expect(encoded).toBeGreaterThan(7_000);
    expect(encoded).toBeLessThan(40_000);
  });
});

const rowsOf = (round: number): ReactElement =>
  h(
    "view",
    null,
    h("view", { key: "first" }, "first"),
    Array.from({ length: 30 }, (_, row) =>
      h("view", { key: `${round}-${row}`, title: `row ${row}` }, h("view", null, `in ${round}`)),
    ),
    h("view", { key: "last" }, "last"),
  );

describe("changes a terminal does not take", () => {
  it("take no more room than the page they end in", () => {
    const waiting = createHarness();
    const late = new MirrorTree();
    waiting.root.render(rowsOf(0));
    late.apply(decode(waiting.take()));
    for (let round = 1; round <= 2_500; round += 1) {
      waiting.root.render(rowsOf(round));
      waiting.root.flush();
    }
    expect(waiting.errors).toEqual([]);
    const commit = waiting.take();
    late.apply(decode(commit));

    const fresh = createHarness();
    const now = new MirrorTree();
    fresh.root.render(rowsOf(2_500));
    const first = fresh.take();
    now.apply(decode(first));
    expect(late.dump()).toBe(now.dump());
    expect(commit?.encoded.length).toBeLessThan((first?.encoded.length ?? 0) * 2);
  });
});
