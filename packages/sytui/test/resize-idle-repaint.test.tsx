import { createElement, useEffect, useState, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { render, type RenderResult } from "../src/testing.ts";
import { eventually } from "./support/eventually.ts";

let mounted: RenderResult | null = null;

/** An app that keeps rendering on its own (a clock, a spinner) while no input arrives. */
function Ticking(): ReactElement {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((value) => value + 1), 5);
    return () => clearInterval(timer);
  }, []);
  return createElement("div", { className: "flex-col" }, `aaaa bbbb cccc dddd eeee ${tick % 1}`);
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("an idle screen after a terminal resize", () => {
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
  });

  it("is repainted at the new size without any further input, even when the app renders by itself", async () => {
    mounted = await render(createElement(Ticking), { columns: 30, rows: 6 });
    await sleep(100);
    expect(mounted.frame().split("\n")).toHaveLength(1);
    await mounted.user.resize(10, 6);
    await eventually(() => expect(mounted?.frame().split("\n").length).toBeGreaterThan(1));
  });
});
