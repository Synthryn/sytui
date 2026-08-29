import { describe, expect, it } from "vitest";
import { Text, View, type UIElement } from "@sytui/jsx";

import { allocateNativeLinkIds } from "../src/component-renderer-native-frame.ts";
import { testRender } from "../src/component-renderer.ts";

describe("native component frame links", () => {
  it("uses stable decimal uint64 identities for links", () => {
    const first = testRender(linkPanel(["first", "second"]), {
      viewport: { columns: 24, rows: 2 },
    });
    const reversed = testRender(linkPanel(["second", "first"]), {
      viewport: { columns: 24, rows: 2 },
    });
    try {
      const firstIds = linkIdsByUri(first);
      const reversedIds = linkIdsByUri(reversed);
      expect(firstIds).toEqual(reversedIds);
      expect(first.frame.links).toHaveLength(2);
      for (const link of first.frame.links) {
        expect(link.id).toMatch(/^(0|[1-9][0-9]{0,19})$/u);
        expect(BigInt(link.id)).toBeLessThanOrEqual((1n << 64n) - 1n);
      }
    } finally {
      expect(first.dispose().ok).toBe(true);
      expect(reversed.dispose().ok).toBe(true);
    }
  });

  it("resolves colliding identities independent of URI order", () => {
    const uris = ["https://example.test/a", "https://example.test/b"];
    const forward = allocateNativeLinkIds(uris, collidingHash);
    const reverse = allocateNativeLinkIds(uris.toReversed(), collidingHash);

    expect(sortedEntries(forward)).toEqual(sortedEntries(reverse));
    expect(new Set(forward.values()).size).toBe(uris.length);
    expect(forward.get(uris[0])).toBe("42");
    expect(forward.get(uris[1])).toBe("43");
  });
});

function collidingHash(): bigint {
  return 42n;
}

function sortedEntries(map: ReadonlyMap<string, string>): readonly (readonly [string, string])[] {
  return [...map.entries()].toSorted((left, right) => {
    if (left[0] < right[0]) return -1;
    if (left[0] > right[0]) return 1;
    return 0;
  });
}

function linkPanel(order: readonly ("first" | "second")[]): UIElement {
  const links = {
    first: { label: "first", uri: "https://example.test/first", id: 901n },
    second: { label: "second", uri: "https://example.test/second", id: 902n },
  } as const;
  return View({
    children: order.map((key) => {
      const link = links[key];
      return View({
        children: Text({ text: link.label }),
        id: link.id,
        semantics: { name: link.label, role: "link", value: link.uri },
        style: {
          interaction: { focusable: true },
          layout: {
            height: { kind: "cells", value: 1 },
            width: { kind: "cells", value: 10 },
          },
        },
      });
    }),
    id: 900n,
  });
}

function linkIdsByUri(renderer: ReturnType<typeof testRender>): ReadonlyMap<string, string> {
  return new Map(renderer.frame.links.map((link) => [link.uri, link.id] as const));
}
