import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { mount, unmountAll } from "./components/support.ts";

setFlagsFromString("--expose-gc");
const isCollector = (value: unknown): value is () => void => typeof value === "function";
const collect: unknown = runInNewContext("gc");

const boxes = (step: number): ReactElement =>
  h(
    "view",
    { className: "flex flex-col h-full w-full" },
    Array.from({ length: 50 }, (_, index) =>
      h("text", { key: index, className: step % 2 ? `w-[${10 + index}px]` : "w-[70px]" }, "box"),
    ),
  );

const heapUsed = (): number => {
  expect(collect).toSatisfy(isCollector);
  if (isCollector(collect)) collect();
  return process.memoryUsage().heapUsed;
};

describe("the array patch chain", () => {
  afterEach(unmountAll);

  it("keeps the heap level while 50 boxes move 400 times", async () => {
    const app = await mount(boxes(0));
    const update = async (from: number, to: number): Promise<void> => {
      for (let step = from; step <= to; step += 1) await app.rerender(boxes(step));
    };
    await update(1, 50);
    const early = heapUsed();
    await update(51, 400);
    expect(heapUsed() - early).toBeLessThan(5 * 1024 * 1024);
  });
});
