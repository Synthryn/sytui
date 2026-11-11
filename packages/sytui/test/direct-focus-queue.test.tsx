import {
  createElement,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
} from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { DirectHandle } from "../src/react/index.ts";
import { getFocused } from "../src/direct-focus.ts";
import { render, type RenderResult } from "../src/testing.ts";

let mounted: RenderResult | null = null;
const handles: { a: DirectHandle | null } = { a: null };

const stop = (id: string, extra: Record<string, unknown> = {}): ReactElement =>
  createElement(
    "view",
    { key: id, id, focusable: true, ...extra },
    createElement("text", null, id),
  );
const column = (...children: ReactElement[]): ReactElement =>
  createElement("view", { className: "flex-col" }, ...children);

function LayoutFocus(): ReactElement {
  const ref = useRef<DirectHandle | null>(null);
  useLayoutEffect(() => ref.current?.focus(), []);
  return createElement("view", { id: "b", ref, focusable: true }, createElement("text", null, "b"));
}

function EffectFocus(): ReactElement {
  const ref = useRef<DirectHandle | null>(null);
  useEffect(() => ref.current?.focus(), []);
  return createElement("view", { id: "b", ref, focusable: true }, createElement("text", null, "b"));
}

/** Requests focus on mount and unmounts itself in the same commit cycle, before any publication. */
function Gone(): ReactElement | null {
  const ref = useRef<DirectHandle | null>(null);
  const [shown, setShown] = useState(true);
  useLayoutEffect(() => {
    ref.current?.focus();
    setShown(false);
  }, []);
  return shown
    ? createElement(
        "view",
        { id: "gone", ref, focusable: true },
        createElement("text", null, "gone"),
      )
    : null;
}

/** Returns focus to the element focused when it mounted once it unmounts. */
function Scope(): ReactElement {
  useLayoutEffect(() => {
    const previous = handles.a;
    return () => previous?.focus();
  }, []);
  return stop("b");
}

const anchor = createElement(
  "view",
  { id: "a", focusable: true, ref: (next: DirectHandle | null) => (handles.a = next) },
  createElement("text", null, "a"),
);

async function mount(element: ReactElement): Promise<RenderResult> {
  mounted = await render(element, { columns: 30, rows: 10 });
  return mounted;
}

describe("focus requests made before publication", () => {
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
    handles.a = null;
  });

  it("focuses a node from a mount layout effect", async () => {
    await mount(column(stop("a"), createElement(LayoutFocus)));
    expect(getFocused()?.id).toBe("b");
  });

  it("focuses a node from a mount effect", async () => {
    await mount(column(stop("a"), createElement(EffectFocus)));
    expect(getFocused()?.id).toBe("b");
  });

  it("drops a request whose node unmounts before publication", async () => {
    await mount(column(stop("a"), createElement(Gone)));
    expect(getFocused()?.id).toBe("a");
  });

  it("restores focus on unmount to a node that still exists", async () => {
    const result = await mount(column(anchor, createElement(Scope)));
    await result.user.keyboard("{Tab}");
    expect(getFocused()?.id).toBe("b");
    await result.rerender(column(anchor, stop("c")));
    expect(getFocused()?.id).toBe("a");
  });
});

describe("space presses", () => {
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
  });

  it("presses a focused pressable with Enter, a literal space and {Space}", async () => {
    const presses: string[] = [];
    const result = await mount(column(stop("a", { onPress: () => presses.push("press") })));
    await result.user.keyboard("{Enter}");
    await result.user.keyboard(" ");
    await result.user.keyboard("{Space}");
    expect(presses).toEqual(["press", "press", "press"]);
  });
});
