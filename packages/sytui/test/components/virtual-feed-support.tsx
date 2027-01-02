/** @jsxImportSource @synthryn/sytui */
import { createRef, useState, type ReactElement, type ReactNode } from "react";
import { vi } from "vitest";
import { VirtualFeed, type VirtualFeedHandle } from "../../src/components/virtual-feed/index.ts";
import { publicInstanceOf, type DirectHandle } from "../../src/react/index.ts";
import { instanceOfHandle } from "../../src/react/direct/public-instance.ts";
import { render, type RenderResult } from "../../src/testing.ts";

/** What the feed shows now: its messages, and the lines some of them have got since. */
export interface Content {
  readonly ids: readonly number[];
  readonly grown?: ReadonlyMap<number, number>;
}

export interface Setup {
  /** The messages, oldest first, as `m0` to `m<length - 1>`; default 160. */
  readonly length?: number;
  readonly rows?: number;
  readonly followTail?: boolean;
  /** Where the feed opens; default at the oldest message. */
  readonly opens?: "head" | "tail";
  /** The message the reader starts on, or null for the very top. */
  readonly from?: number | null;
  /** The layouts after which message `id` is one line higher again; default none. */
  readonly steps?: (id: number) => number;
  /** The message that starts with a line that takes the focus; default 138. */
  readonly control?: number;
  /** What message `id` has above its lines; default nothing. */
  readonly inside?: (id: number) => ReactNode;
  readonly initialItems?: number;
  /** What stands around the feed. */
  readonly around?: (feed: ReactElement) => ReactNode;
}

export const upTo = (length: number): number[] => Array.from({ length }, (_, id) => id);

/** A message of two lines, and of one more at each of `steps` layouts it is told of. */
function Late(props: {
  readonly id: number;
  readonly steps: number;
  readonly grown: number;
  /** Takes the element that takes the focus, for the message that has one. */
  readonly control: ((element: DirectHandle | null) => void) | undefined;
  readonly measured: (step: number) => void;
  readonly mounted: (handle: DirectHandle) => void;
  readonly children: ReactNode;
}): ReactElement {
  const [step, setStep] = useState(0);
  return (
    <div
      ref={(handle) => {
        if (handle !== null) props.mounted(handle);
      }}
      onLayoutChange={() => {
        props.measured(step);
        setStep((at) => Math.min(props.steps, at + 1));
      }}
    >
      {props.children}
      <div
        {...(props.control === undefined ? {} : { tabIndex: 0, ref: props.control })}
      >{`m${props.id}.0`}</div>
      {upTo(1 + step + props.grown).map((line) => (
        <div key={line}>{`m${props.id}.${line + 1}`}</div>
      ))}
    </div>
  );
}

/** Mounts a feed of messages that get their heights late and puts the reader on one of them. */
export async function openFeed(setup: Setup = {}) {
  const { length = 160, rows = 30, followTail = true, from = 20, control = 138 } = setup;
  const { opens = "head" } = setup;
  const { steps = () => 0, around = (feed) => feed, inside = () => null, initialItems } = setup;
  const handle = createRef<VirtualFeedHandle>();
  const messages = new Map<number, DirectHandle>();
  /** What takes the focus in the message that has it. */
  let focusable: DirectHandle | null = null;
  const at = new Map<string, () => void>();
  const app: { show?: (content: Content) => void } = {};
  const measured = (id: number, step: number): void => {
    const key = `${id}:${step}`;
    const act = at.get(key);
    at.delete(key);
    act?.();
  };
  const App = (): ReactNode => {
    const [{ ids, grown }, show] = useState<Content>({ ids: upTo(length) });
    app.show = show;
    return around(
      <VirtualFeed
        ref={handle}
        items={ids}
        getKey={(id) => id}
        renderItem={(id) => (
          <Late
            id={id}
            steps={steps(id)}
            grown={grown?.get(id) ?? 0}
            control={id === control ? (element) => void (focusable = element) : undefined}
            measured={(step) => measured(id, step)}
            mounted={(element) => messages.set(id, element)}
          >
            {inside(id)}
          </Late>
        )}
        followTail={followTail}
        initialPosition={opens}
        {...(initialItems === undefined ? {} : { initialItems })}
        aria-label="feed"
      />,
    );
  };
  const result = await render(<App />, { columns: 20, rows });
  const settle = (): Promise<void> => settleFeed(result);
  const message = (id: number): DirectHandle => {
    const found = messages.get(id);
    if (found === undefined) throw new Error(`m${id} was never mounted`);
    return found;
  };
  await settle();
  if (from !== null) {
    handle.current?.scrollToIndex(from, "start");
    await settle();
  }
  const feed = (): VirtualFeedHandle => {
    if (handle.current === null) throw new Error("the feed is gone");
    return handle.current;
  };
  return {
    result,
    feed,
    message,
    focusControl: (): void => focusable?.focus(),
    settle,
    /** The scroll container the messages are in. */
    box: (): DirectHandle => {
      let element = instanceOfHandle(message(Math.max(...messages.keys()))) ?? null;
      while (element !== null && element.props["aria-label"] !== "feed") element = element.parent;
      if (element === null) throw new Error("the feed has no scroll container");
      return publicInstanceOf(element);
    },
    show: (content: Content): void => app.show?.(content),
    /** Runs `act` inside the layout that tells message `id` of its height for the `step`th time. */
    atLayout: (id: number, step: number, act: () => void): void =>
      void at.set(`${id}:${step}`, act),
  };
}

export type OpenFeed = Awaited<ReturnType<typeof openFeed>>;

/** Lets every frame the feed asks for happen. */
export async function settleFeed(result: RenderResult, frames = 50): Promise<void> {
  for (let frame = 0; frame < frames; frame += 1) await result.user.advanceTime(0);
}

/** The line at the top of the screen. */
export const topLine = (result: RenderResult): string =>
  result.frame().replace(/^.*?(m-?\d+\.\d+).*$/su, "$1");

/** The last line of message `id` once it has grown `steps` times. */
export const lastLine = (id: number, steps = 0): string => `m${id}.${1 + steps}`;

export interface StoppedClock {
  readonly pass: (millis: number) => void;
}

/** Stops the clock the feed reads; only `pass` moves it. A slow machine then ends no jump early. */
export function stopClock(): StoppedClock {
  const real = performance.now.bind(performance);
  let now = real();
  vi.spyOn(performance, "now").mockImplementation(() => now);
  return {
    pass: (millis) => {
      now += millis;
    },
  };
}

/** Whether `line` is on screen, and the feed says it stands at its end. */
export const endOf = ({ result, feed }: OpenFeed, line: string) => ({
  shown: result.frame().includes(line),
  atTail: feed().isAtTail(),
});
export const AT_END = { shown: true, atTail: true };
