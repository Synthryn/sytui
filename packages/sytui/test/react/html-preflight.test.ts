import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { hostElementOf } from "../../src/react/direct/html.ts";
import { createHarness, decode } from "./direct-helpers.ts";

function classes(type: string, className: string, preflight: boolean): string {
  const lowered = hostElementOf(type, { className }, preflight).props.className;
  return typeof lowered === "string" ? lowered : "";
}

/** The classes before the author's, and the author's. */
const lists = (className: string): string[] => className.split(" | ");

/** How often a new root asks for the page colours. */
function rootPrograms(preflight: boolean): number {
  const admitted: string[] = [];
  const harness = createHarness({
    preflight,
    classPolicy: {
      dirty: false,
      knows: () => true,
      prime: () => {},
      admit: (source) => {
        admitted.push(source);
        return [];
      },
      admitInline: () => [],
      report: () => {},
      release: () => {},
      releaseInline: () => {},
      flush: () => ({ register: [], retire: [], changed: new Set() }),
    },
  });
  harness.root.render(createElement("view", null));
  harness.root.flush();
  decode(harness.take());
  return admitted.filter((source) => source === "bg-background text-foreground").length;
}

describe("preflight", () => {
  it.each(["a", "kbd", "li", "tr", "th", "code", "mark"])(
    "leaves <%s> without a default look",
    (type) => {
      const plain = lists(classes(type, "mine", false));
      const reset = lists(classes(type, "mine", true));
      const looks = /(^| )(underline|pl-2|gap-1|font-bold|bg-\S+|text-accent\S*|border|px-1)( |$)/u;
      expect(plain.at(0)).toMatch(looks);
      expect(reset.join(" ")).not.toMatch(looks);
      expect(reset.at(-1)).toBe("mine");
    },
  );

  it("puts the border colour before every class that could replace it", () => {
    expect(lists(classes("div", "border border-destructive", true)).at(0)).toBe("border-border");
    expect(lists(classes("hr", "", true)).at(0)).toBe("border-border");
    expect(classes("div", "border", false)).toBe("border");
  });

  it("gives the screen the theme's page colours, on a preflight root only", () => {
    expect(rootPrograms(true)).toBe(1);
    expect(rootPrograms(false)).toBe(0);
  });

  it("attaches the page colours when the compiler learns them after the first commit", () => {
    let programs: readonly number[] = [];
    let learned = new Set<string>();
    const harness = createHarness({
      preflight: true,
      classPolicy: {
        get dirty() {
          return learned.size > 0;
        },
        knows: () => true,
        prime: () => {},
        admit: () => programs,
        admitInline: () => [],
        report: () => {},
        release: () => {},
        releaseInline: () => {},
        flush: () => {
          const changed = learned;
          learned = new Set();
          return { register: [], retire: [], changed };
        },
      },
    });
    harness.root.render(createElement("view", null));
    harness.root.flush();
    decode(harness.take());
    programs = [7];
    learned = new Set(["bg-background text-foreground"]);
    const attached = decode(harness.take()).filter((op) => op.kind === "attach-programs");
    expect(attached.map((op) => op.programIds)).toEqual([[7]]);
  });
});
