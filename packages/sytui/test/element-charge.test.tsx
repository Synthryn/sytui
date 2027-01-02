import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Markdown } from "../src/components/markdown/index.ts";
import type { Load, Measure } from "../src/react/direct/load.ts";
import { mount, unmountAll } from "./components/support.ts";

const MIB = 1024 * 1024;

/** The largest load that the sink asked about, and the largest commit that left. */
const seen = vi.hoisted(() => ({ padded: false, charged: 0, sent: 0, waiting: 0, encoded: 0 }));
/** More than the native ceiling: every commit that carries it is refused, and the refusal names the sum. */
const PAD = vi.hoisted(() => "x".repeat(97 * 1024 * 1024));

vi.mock(import("../src/react/direct/load.ts"), async (load) => {
  const real = await load();
  return {
    ...real,
    excess: (mounted: Load, built: Load, shares: number): Measure | null => {
      seen.waiting = Math.max(seen.waiting, real.waitingBytes(mounted, built));
      seen.sent = Math.max(seen.sent, real.frameBytes(mounted, built));
      return real.excess(mounted, built, shares);
    },
  };
});
vi.mock(import("../src/host/native-recovery-snapshot.ts"), async (load) => {
  const real = await load();
  return {
    ...real,
    cloneNativeCommitContext: (context: unknown) => {
      const copy = real.cloneNativeCommitContext(context);
      return seen.padded ? { ...copy, frame: PAD } : copy;
    },
  };
});
vi.mock(import("../src/host/native-commit-dispatch.ts"), async (load) => {
  const real = await load();
  const commit: typeof real.commitNativeSubmission = (session, submission) => {
    seen.padded = true;
    try {
      real.commitNativeSubmission(session, submission);
    } catch (error) {
      const total = Number(/shared resident limit \((\d+) > /u.exec(String(error))?.[1]);
      seen.charged = Math.max(seen.charged, total - PAD.length);
    } finally {
      seen.padded = false;
    }
    const bytes = submission instanceof Uint8Array ? submission : submission.bytes;
    seen.encoded = Math.max(seen.encoded, bytes.byteLength);
    return real.commitNativeSubmission(session, submission);
  };
  return { ...real, commitNativeSubmission: commit };
});

/** One long document in place of many. */
const markdown = (key: number, source: string): ReactElement =>
  h(
    "div",
    { key },
    key === 0 ? h(Markdown, { source: source.repeat(400), copyable: false }) : null,
  );

const SHAPES: readonly (readonly [string, (index: number) => ReactElement])[] = [
  ["short texts", (key) => h("span", { key }, "x")],
  ["boxes", (key) => h("div", { key })],
  ["classes", (key) => h("span", { key, className: "px-1 font-bold text-red-500" }, "x")],
  ["a class of its own", (key) => h("div", { key, className: `group w-[${key}px]` })],
  ["many classes", (key) => h("div", { key, className: "flex grow shrink p-1 m-1 w-4 h-1 z-1" })],
  ["data attributes", (key) => h("span", { key, "data-mark": "on", "data-other": "off" }, "x")],
  ["names and states", (key) => h("div", { key, "aria-label": "a name", "aria-selected": true })],
  ["inline styles", (key) => h("div", { key, style: { width: key, paddingLeft: key % 7 } })],
  ["mixed text", (key) => h("div", { key }, "a ", h("b", null, "b"), " c")],
  ["long texts", (key) => h("span", { key }, "x".repeat(900))],
  ["wide characters", (key) => h("span", { key }, "\u4e16".repeat(300))],
  ["buttons", (key) => h("button", { key, onClick: () => undefined }, "x")],
  ["Markdown", (key) => markdown(key, "A **b** and `c`.\n\n> q [l](https://x.y)\n\n## h\n\n")],
  ["a Markdown list", (key) => markdown(key, "- item\n- item\n- item\n")],
  ["fields", (key) => h("input", { key, defaultValue: "value", placeholder: "text" })],
];

describe("what the sink counts for new elements", () => {
  afterEach(unmountAll);

  it.each(SHAPES)(
    "is at least what the engine charges, and not far from it: %s",
    async (_name, make) => {
      Object.assign(seen, { charged: 0, sent: 0, waiting: 0, encoded: 0 });
      await mount(
        h(
          "div",
          null,
          Array.from({ length: 1_500 }, (_, index) => make(index)),
        ),
      );
      expect(seen.charged).toBeGreaterThan(MIB / 4);
      expect(seen.waiting).toBeGreaterThanOrEqual(seen.charged);
      expect(seen.waiting).toBeLessThan(seen.charged * 2);
      expect(seen.sent).toBeGreaterThanOrEqual(seen.encoded);
      expect(seen.sent).toBeLessThan(seen.encoded * 2.5);
    },
  );

  const TEXTS: readonly (readonly [string, (index: number, text: string) => ReactElement])[] = [
    ["texts", (key, text) => h("span", { key }, text)],
    ["texts with a role", (key, text) => h("span", { key, role: "status" }, text)],
    ["texts with classes", (key, text) => h("span", { key, className: "font-bold italic" }, text)],
    ["labels", (key, text) => h("div", { key, role: "img", "aria-label": text })],
    ["fields", (key, text) => h("input", { key, defaultValue: text })],
  ];

  it.each(TEXTS)("refuses %s before the engine does", async (_name, make) => {
    // A little more at a time, so that the first refusal is the one that decides.
    const grow = async (): Promise<void> => {
      for (let bytes = 1_200; bytes < 5_200; bytes += 600) {
        const list = Array.from({ length: 1_000 }, (_, index) => make(index, "x".repeat(bytes)));
        await mount(h("div", null, list));
        await unmountAll();
      }
    };
    await expect(grow()).rejects.toThrow("bytes of text; mount less at once");
  });
});
