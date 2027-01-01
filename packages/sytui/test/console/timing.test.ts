import { describe, expect, it } from "vitest";
import { CONSOLE_LIMITS } from "../../src/console/schema.ts";
import type { TimingSource } from "../../src/console/sources.ts";
import { createTimingSource } from "../../src/console/timing.ts";
import type { FrameObserver } from "../../src/profile/index.ts";
import { framesIn, resizesIn } from "./timed-app.ts";

const timeOf = (record: ReturnType<TimingSource["read"]>[number]): string =>
  record.type === "resize" ? record.heard : record.time;

/** A source told of frames and resizes by hand, one second apart. */
function recorded() {
  let seconds = 0;
  const timing = createTimingSource({ wall: () => new Date((seconds += 1) * 1000) });
  const { observer } = timing.profile(null);
  if (observer === undefined) throw new Error("nothing observes the profiler");
  const publish = (id: number): void =>
    observer.published({
      transaction: String(id),
      trigger: "state",
      startedAt: id,
      target: null,
      publishedAt: id + 2,
      ops: 1,
    });
  const draw = (id: number, columns: number, rows = 10): void =>
    finish(observer, id, columns, rows);
  const finish = (to: FrameObserver, id: number, columns: number, rows: number): void => {
    to.applied(String(id), id + 5);
    timing.committed({
      transaction: String(id),
      sessionGeneration: "1",
      sceneRevision: String(id),
      rootEpoch: "1",
      columns,
      rows,
    });
  };
  return {
    timing,
    publish,
    draw,
    read: (limit = 120) => timing.read({ kind: "frames", limit }),
  };
}

describe("the record of frames and resizes", () => {
  it("keeps the newest of each up to its limit", () => {
    const { timing, publish, draw, read } = recorded();
    for (let id = 1; id <= CONSOLE_LIMITS.frames + 10; id += 1) {
      publish(id);
      draw(id, 80);
    }
    for (let columns = 1; columns <= CONSOLE_LIMITS.resizes + 10; columns += 1) {
      timing.resized(columns, 10);
    }
    const answer = read(1000);
    expect(framesIn(answer)).toHaveLength(CONSOLE_LIMITS.frames);
    expect(framesIn(answer).at(-1)?.frame).toBe(CONSOLE_LIMITS.frames + 10);
    expect(resizesIn(answer)).toHaveLength(CONSOLE_LIMITS.resizes);
    expect(resizesIn(answer).at(-1)?.columns).toBe(CONSOLE_LIMITS.resizes + 10);
  });

  it("says that a size replaced before it was drawn never was, even if it comes back", () => {
    const { timing, publish, draw, read } = recorded();
    timing.resized(80, 10);
    timing.resized(100, 10);
    timing.resized(80, 10);
    publish(1);
    draw(1, 80);
    expect(resizesIn(read()).map((resize) => resize.drawnFrame)).toEqual([null, null, 1]);
  });

  it("counts a frame for the size it was made at, when the next size comes before it is drawn", () => {
    const { timing, publish, draw, read } = recorded();
    timing.resized(80, 10);
    publish(1);
    timing.resized(100, 10);
    draw(1, 80);
    publish(2);
    draw(2, 100);
    expect(resizesIn(read()).map((resize) => resize.drawnFrame)).toEqual([1, 2]);
    expect(framesIn(read()).map((frame) => frame.columns)).toEqual([80, 100]);
  });

  it("answers in order of time: the newest frames, what led to them, then the input", () => {
    const { timing, publish, draw, read } = recorded();
    timing.resized(70, 10);
    publish(1);
    draw(1, 70);
    timing.resized(80, 10);
    publish(2);
    draw(2, 80);
    timing.resized(90, 10);
    const short = read(1);
    expect(short.map((record) => record.type)).toEqual(["resize", "frame", "resize", "input"]);
    expect(short[0]).toMatchObject({ columns: 80, drawnFrame: 2 });
    const times = read().map(timeOf);
    expect(times).toEqual(times.toSorted());
    expect(read(0).map((record) => record.type)).toEqual(["resize", "input"]);
  });

  it("gives a frame that is not drawn yet no end", () => {
    const { publish, draw, read } = recorded();
    publish(1);
    draw(1, 80);
    publish(2);
    expect(framesIn(read())).toMatchObject([
      { jsMs: 2, totalMs: 5, columns: 80 },
      { jsMs: 2, totalMs: null, columns: 80 },
    ]);
  });
});
