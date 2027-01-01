import { createElement as h } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProgressBar } from "../../src/components/progress-bar/index.ts";
import { Skeleton } from "../../src/components/skeleton/index.ts";
import { Spinner } from "../../src/components/spinner/index.ts";
import { I18nProvider } from "../../src/components/shared/i18n.ts";
import skeletonDoc from "../../../../showcase/src/docs/skeleton/skeleton.doc.tsx";
import spinnerDoc from "../../../../showcase/src/docs/spinner/spinner.doc.tsx";
import scrollPanelDoc from "../../../../showcase/src/docs/scroll-panel/scroll-panel.doc.tsx";
import { checkDoc } from "./check-doc.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

const STILL = { styleEnvironment: { reducedMotion: true } } as const;

/** Intervals only: the engine's own frames stay on the real clock. */
const fakeIntervals = (): void => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
};

/** Lets the layout report arrive, then runs `ms` of animation and lets it paint. */
async function run(view: Mounted, ms: number): Promise<string> {
  await view.user.type("");
  await vi.advanceTimersByTimeAsync(ms);
  await view.user.type("");
  return view.frame();
}

const restore = async (): Promise<void> => {
  await unmountAll();
  vi.useRealTimers();
};

const spinners = (count: number) =>
  h("div", null, ...Array.from({ length: count }, (_, key) => h(Spinner, { key })));

describe("Spinner", () => {
  afterEach(restore);

  it("shows eight looks, 80 ms each, and stops its timer when it leaves", async () => {
    fakeIntervals();
    const view = await mount(h(Spinner));
    const looks = [await run(view, 0)];
    for (let tick = 0; tick < 8; tick += 1) looks.push(await run(view, 80));
    expect(new Set(looks.slice(0, 8)).size).toBe(8);
    expect(looks[8]).toBe(looks[0]);
    await view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("turns with every other spinner in one frame, whenever each was mounted", async () => {
    fakeIntervals();
    const view = await mount(spinners(1), { painted: true });
    await run(view, 30);
    await view.rerender(spinners(2));
    await run(view, 30);
    await view.rerender(spinners(3));
    await run(view, 100);
    const drawn = view.writes();
    for (let step = 0; step < 8; step += 1) await run(view, 10);
    expect(view.writes()).toBe(drawn + 1);
  });

  it("is still and starts no timer under reduced motion", async () => {
    fakeIntervals();
    const view = await mount(h(Spinner), STILL);
    const first = await run(view, 0);
    expect(await run(view, 400)).toBe(first);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("indeterminate ProgressBar", () => {
  afterEach(restore);

  const bar = h(ProgressBar, { "aria-label": "Wait", isIndeterminate: true, barWidth: 8 });

  it("moves its segment to both ends and back, half a cell at a time", async () => {
    fakeIntervals();
    const view = await mount(bar);
    const looks = [(await run(view, 0)).trimEnd()];
    for (let tick = 0; tick < 18; tick += 1) looks.push((await run(view, 80)).trimEnd());
    // Centred, half a cell on, the far end, then the near end.
    expect([looks[0], looks[1], looks[6], looks[18]]).toEqual([
      "   ██",
      "   ▌█▌",
      "      ██",
      "██",
    ]);
  });

  it("mirrors every frame right to left, so it keeps to whole cells there", async () => {
    fakeIntervals();
    const view = await mount(h(I18nProvider, { locale: "he-IL" }, bar));
    const looks = [await run(view, 0)];
    for (let tick = 0; tick < 6; tick += 1) looks.push(await run(view, 80));
    expect(looks.join("")).not.toMatch(/[▏▎▍▌▋▊▉]/u);
  });

  it("is still and starts no timer under reduced motion", async () => {
    fakeIntervals();
    const view = await mount(bar, STILL);
    const first = await run(view, 0);
    expect(await run(view, 400)).toBe(first);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("starts no timer when the value is known", async () => {
    fakeIntervals();
    const view = await mount(h(ProgressBar, { "aria-label": "P", value: 50 }));
    await run(view, 0);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("Skeleton", () => {
  afterEach(restore);

  it("is hidden from assistive technology and writes nothing under reduced motion", async () => {
    const view = await mount(h(Skeleton, { className: "w-[10ch]" }), { ...STILL, painted: true });
    await view.user.type("");
    const writes = view.writes();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(view.writes()).toBe(writes);
    expect(view.accessibility().nodes.filter((node) => node.role !== "application")).toEqual([]);
  });
});

describe("docs", () => {
  afterEach(restore);

  it.each([
    ["spinner", spinnerDoc],
    ["skeleton", skeletonDoc],
    ["scroll-panel", scrollPanelDoc],
  ])("%s matches its module", async (dir, doc) => {
    const file = new URL(`../../../../showcase/src/docs/${dir}/${dir}.doc.tsx`, import.meta.url)
      .pathname;
    const documented = doc.dataAttributes.map((attribute) => attribute.name);
    expect([...(await checkDoc(doc, file))]).toEqual(documented);
  });
});
