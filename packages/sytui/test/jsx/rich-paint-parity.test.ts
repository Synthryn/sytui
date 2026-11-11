import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { createElement } from "../../src/jsx/elements.ts";
import type { SlicePropertyValue } from "../../src/jsx/mutation-slice.ts";
import type { SlicePaintColor } from "../../src/jsx/paint-value-slice.ts";
import { StyleRetention } from "../../src/jsx/style-retention.ts";

// Shared with the Rust style_authoring rich_parity test: the same class lists
// must retain the same canonical rich values on both sides.
const rows = readFileSync(
  new URL("../../../../spec/sytui/rich-paint-parity.tsv", import.meta.url),
  "utf8",
)
  .split("\n")
  .filter((line) => line !== "");

function header(prefix: string): readonly string[] {
  const line = rows.find((row) => row.startsWith(prefix));
  if (line === undefined) throw new Error(`missing ${prefix} header`);
  return line.split("\t").slice(1);
}

const KEYS = header("#keys");
const DEFAULTS = new Set(header("#defaults"));
const VECTORS = rows
  .filter((row) => !row.startsWith("#"))
  .map((row): readonly [string, readonly string[]] => {
    const [classes = "", ...pairs] = row.split("\t");
    return [classes, pairs.toSorted()];
  });

function hex(color: SlicePaintColor): string {
  if (color.kind === "default") return "default";
  if (color.kind !== "rgba") return `${color.kind}:${color.index}`;
  return `#${[color.red, color.green, color.blue, color.alpha]
    .map((channel) => channel.toString(16).padStart(2, "0"))
    .join("")}`;
}

function canonical(value: SlicePropertyValue): string {
  switch (value.kind) {
    case "gradient":
      return (value.value?.stops ?? [])
        .map((stop) => `${stop.position}:${hex(stop.color)}`)
        .join(",");
    case "shadow": {
      if (value.value === null) return "";
      const { offset, blurRadius, spread, color } = value.value;
      return `${offset.x},${offset.y},${blurRadius},${spread},${hex(color)}`;
    }
    case "bool":
    case "integer":
    case "text":
      return String(value.value);
    case "bytes":
      throw new Error("rich paint never retains bytes");
  }
}

function retainedRich(classes: string): readonly string[] {
  const retained = new StyleRetention().resolveForHost(
    createElement("view", { className: classes }),
  );
  return KEYS.flatMap((key) => {
    const value = retained.get(key);
    const text = value === undefined ? undefined : `${key}=${canonical(value)}`;
    return text === undefined || DEFAULTS.has(text) ? [] : [text];
  }).toSorted();
}

describe("rich paint parity with the Rust style authority", () => {
  it("ships the shared vectors", () => {
    expect(VECTORS.length).toBeGreaterThanOrEqual(4);
  });

  it.each(VECTORS)("retains %s", (classes, pairs) => {
    expect(retainedRich(classes)).toEqual(pairs);
  });
});
