/** @jsxImportSource @synthryn/sytui */
import { createRef, useState, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VirtualFeed, type VirtualFeedHandle } from "../../src/components/virtual-feed/index.ts";
import type * as PublicInstance from "../../src/react/direct/public-instance.ts";
import { render, type RenderResult } from "../../src/testing.ts";

let mounted: RenderResult | null = null;
/** The offsets elements were asked to scroll to, through their public handles. */
const asked = vi.hoisted((): unknown[] => []);

vi.mock("../../src/react/direct/public-instance.ts", async (original) => {
  const real = await original<typeof PublicInstance>();
  const bind: typeof real.bindInstanceFocus = (instance, target) =>
    real.bindInstanceFocus(instance, {
      ...target,
      scrollTo: (to, smooth) => {
        asked.push(to);
        target.scrollTo(to, smooth);
      },
    });
  return { ...real, bindInstanceFocus: bind };
});

/** A message that is measured one row higher at each of `steps` layouts it is told of. */
function Late(props: {
  readonly id: number;
  readonly steps: number;
  readonly measured: (id: number, step: number) => void;
}): ReactElement {
  const { id, steps, measured } = props;
  const [step, setStep] = useState(0);
  const measure = (): void => {
    measured(id, step);
    setStep((at) => Math.min(steps, at + 1));
  };
  return (
    <div onLayoutChange={measure}>
      {Array.from({ length: 1 + (id % 3) + step }, (_, line) => (
        <div key={line}>{`m${id}.${line}`}</div>
      ))}
    </div>
  );
}

const messages = (count: number): number[] => Array.from({ length: count }, (_, id) => id);
const lastLine = (id: number, steps: number): string => `m${id}.${(id % 3) + steps}`;
const STEPS = [1, 2, 5, 20];

async function open(steps: number) {
  /** What the reader does at a layout of a message, by `id:step`. */
  const reader = new Map<string, () => void>();
  const measured = (id: number, step: number): void => {
    const key = `${id}:${step}`;
    const act = reader.get(key);
    reader.delete(key);
    act?.();
  };
  const handle = createRef<VirtualFeedHandle>();
  const element = (count: number): ReactElement => (
    <VirtualFeed
      ref={handle}
      items={messages(count)}
      getKey={(id) => id}
      renderItem={(id) => <Late id={id} steps={steps} measured={measured} />}
      initialPosition="head"
      aria-label="feed"
    />
  );
  const result = await render(element(160), { columns: 20, rows: 10 });
  mounted = result;
  /** Lets every frame the feed asks for happen. */
  const settle = async (): Promise<void> => {
    for (let frame = 0; frame < 60; frame += 1) await result.user.advanceTime(0);
  };
  await settle();
  handle.current?.scrollToIndex(2, "start");
  await settle();
  return {
    result,
    handle,
    reader,
    settle,
    append: (count: number) => result.rerender(element(count)),
  };
}

describe("VirtualFeed with late heights", () => {
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
  });

  it.each(STEPS)("reaches the end after one call, heights in %i steps", async (steps) => {
    const { result, handle, settle } = await open(steps);
    handle.current?.jumpToTail();
    await settle();
    expect(result.frame()).toContain(lastLine(159, steps));
    expect(handle.current?.isAtTail()).toBe(true);
  });

  it.each(STEPS)("reaches the end when asked at every frame, in %i steps", async (steps) => {
    const { result, handle, settle } = await open(steps);
    for (let frame = 0; frame < 30; frame += 1) {
      handle.current?.jumpToTail();
      await result.user.advanceTime(0);
    }
    await settle();
    expect(result.frame()).toContain(lastLine(159, steps));
    expect(handle.current?.isAtTail()).toBe(true);
  });

  it.each(STEPS)("reaches the end of items appended on the way, in %i steps", async (steps) => {
    const { result, handle, settle, append } = await open(steps);
    handle.current?.jumpToTail();
    await append(163);
    await result.user.advanceTime(0);
    await append(166);
    await settle();
    expect(result.frame()).toContain(lastLine(165, steps));
    expect(handle.current?.isAtTail()).toBe(true);
  });

  it.each([
    {
      does: "turns the wheel",
      act: (result: RenderResult) => {
        const shown = result.frame().replace(/^.*?(m\d+\.\d+).*$/su, "$1");
        return result.user.scroll(result.getByText(shown), -20);
      },
    },
    { does: "presses Page Up", act: (result: RenderResult) => result.user.keyboard("{PageUp}") },
  ])("stops the jump where the reader $does during it", async ({ act }) => {
    const { result, handle, reader, settle } = await open(20);
    await result.user.keyboard("{Tab}");
    let acted: Promise<void> | undefined;
    // The newest message is then being measured for the third time.
    reader.set("159:2", () => {
      acted = act(result);
    });
    handle.current?.jumpToTail();
    await settle();
    expect(acted).toBeInstanceOf(Promise);
    await acted;
    await settle();
    expect(result.frame()).not.toContain("m159.");
    expect(handle.current?.isAtTail()).toBe(false);
  });

  it("asks for nothing more once nothing moves", async () => {
    const { handle, settle } = await open(5);
    asked.length = 0;
    handle.current?.jumpToTail();
    await settle();
    const calls = asked.length;
    await settle();
    expect(asked).toHaveLength(calls);
    // One request for the jump and at most one for each time the end was measured further on.
    expect(calls).toBeLessThanOrEqual(1 + 5);
  });
});
