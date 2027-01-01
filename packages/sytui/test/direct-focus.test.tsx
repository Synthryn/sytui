import { createElement, useContext, useState, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { latestFocusHost, type DirectFocusHost, type DirectHandle } from "../src/react/index.ts";
import {
  DirectFocusContext,
  type DirectFocusApi,
  focusFirst,
  focusLast,
  focusNext,
  focusPrevious,
  getFocused,
  tabStep,
} from "../src/direct-focus.ts";
import { render, type RenderResult } from "../src/testing.ts";
import { eventually } from "./support/eventually.ts";

let mounted: RenderResult | null = null;
const handles = new Map<string, DirectHandle>();
const log: string[] = [];

const ref = (id: string) => (next: DirectHandle | null) => {
  if (next === null) handles.delete(id);
  else handles.set(id, next);
};
const stop = (id: string, extra: Record<string, unknown> = {}): ReactElement =>
  createElement(
    "view",
    { key: id, id, ref: ref(id), focusable: true, ...extra },
    createElement("text", null, id),
  );
const handle = (id: string): DirectHandle => {
  const found = handles.get(id);
  if (found === undefined) throw new Error(`no handle ${id}`);
  return found;
};
const focusedId = (): string | null => getFocused()?.id ?? null;

/**
 * Lets the host deliver the focus callbacks a `ref.focus()` queued: any routed input does. A key
 * needs it too: one that arrives before the new focus is drawn is refused, not sent to it.
 */
async function flush(): Promise<void> {
  await mounted?.user.pointer({ column: 29, row: 9, action: "move" });
}

async function mount(element: ReactElement): Promise<RenderResult> {
  mounted = await render(element, { columns: 30, rows: 10 });
  return mounted;
}

const tabbable = (target: DirectHandle): boolean => target.id !== "g2";

const move = async (id: string): Promise<string[]> => {
  log.length = 0;
  handle(id).focus();
  await flush();
  return [...log];
};

const watch = (name: string): Record<string, unknown> => ({
  onFocusWithin: (event: { target: DirectHandle }) => log.push(`${name}:in:${event.target.id}`),
  onBlurWithin: (event: { target: DirectHandle }) => log.push(`${name}:out:${event.target.id}`),
});

const tree = (): ReactElement =>
  createElement(
    "view",
    { className: "flex-col" },
    stop("a"),
    stop("off", { disabled: undefined, isDisabled: true }),
    createElement(
      "view",
      { key: "group", id: "group", ref: ref("group"), className: "flex-col" },
      stop("g1"),
      stop("g2", { excludeFromTabOrder: true }),
      stop("g3"),
    ),
    stop("z"),
  );

const labelledTree = (label: string): ReactElement =>
  createElement(
    "view",
    { className: "flex-col" },
    stop("a"),
    stop("x", { excludeFromTabOrder: true }),
    stop("c"),
    createElement("text", { key: "label" }, label),
  );

const Shell = (): ReactElement => {
  const [within, setWithin] = useState(false);
  return createElement(
    "view",
    {
      className: "flex-col",
      onFocusWithin: () => setWithin(true),
      onBlurWithin: () => setWithin(false),
    },
    createElement("text", { key: "state" }, within ? "within" : "outside"),
    stop("in"),
  );
};

const shell = (name: string): ReactElement =>
  createElement(
    "div",
    {
      key: name,
      onFocus: () => log.push(`${name}:focus`),
      onFocusWithin: (event: { target: DirectHandle }) => log.push(`${name}:in:${event.target.id}`),
      onBlurWithin: (event: { target: DirectHandle }) => log.push(`${name}:out:${event.target.id}`),
    },
    stop(`${name}-child`),
  );

/** The mounted application, and how often its tree was walked from the top since this call. */
function countedTree(): { host: DirectFocusHost; walks: () => number } {
  const host = latestFocusHost();
  const root = host?.roots()[0];
  if (host === undefined || root === undefined) throw new Error("nothing is mounted");
  const { children } = root;
  let walks = 0;
  Object.defineProperty(root, "children", {
    get: () => {
      walks += 1;
      return children;
    },
  });
  return { host, walks: () => walks };
}

describe("focus model", () => {
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
    handles.clear();
    log.length = 0;
  });

  it("keeps excludeFromTabOrder elements focusable by ref.focus() but out of Tab order", async () => {
    const result = await mount(
      createElement(
        "view",
        { className: "flex-col" },
        stop("a"),
        stop("x", { excludeFromTabOrder: true }),
        stop("y", { tabIndex: -1 }),
        stop("c"),
      ),
    );
    handle("a").focus();
    await flush();
    expect(focusedId()).toBe("a");
    await result.user.keyboard("{Tab}{Tab}");
    expect(focusedId()).toBe("c");
    await result.user.keyboard("{Tab}");
    expect(focusedId()).toBe("a");
    await result.user.keyboard("\u001b[Z");
    expect(focusedId()).toBe("c");
    await result.user.keyboard("\u001b[Z");
    expect(focusedId()).toBe("a");
  });

  it("holds focus on an excluded element across commits and leaves it with Tab from there", async () => {
    const result = await mount(labelledTree("one"));
    handle("x").focus();
    expect(focusedId()).toBe("x");
    await result.rerender(labelledTree("two"));
    expect(focusedId()).toBe("x");
    await result.user.keyboard("{Tab}{Tab}");
    expect(focusedId()).toBe("c");
    handle("x").focus();
    await flush();
    await result.user.keyboard("\u001b[Z");
    expect(focusedId()).toBe("a");
  });

  it("walks the tree once for the open dialog and once for the tab order on a Tab", async () => {
    await mount(labelledTree("one"));
    handle("a").focus();
    const { host, walks } = countedTree();
    expect(tabStep(host, true)).toBe(true);
    expect(focusedId()).toBe("c");
    expect(walks()).toBe(2);
  });

  it("leaves Tab to native routing when every focusable element is a tab stop", async () => {
    const result = await mount(
      createElement("view", { className: "flex-col" }, stop("a"), stop("b")),
    );
    handle("a").focus();
    await flush();
    await result.user.keyboard("{Tab}{Tab}");
    expect(focusedId()).toBe("b");
    await result.user.keyboard("{Tab}");
    expect(focusedId()).toBe("a");
  });

  describe("walkers", () => {
    it("moves through focusable elements in tree order, skipping disabled ones", async () => {
      await mount(tree());
      expect(focusFirst()?.id).toBe("a");
      expect(focusNext()?.id).toBe("g1");
      expect(focusNext()?.id).toBe("g2");
      expect(focusNext()?.id).toBe("g3");
      expect(focusNext()?.id).toBe("z");
      expect(focusPrevious()?.id).toBe("g3");
      expect(focusLast()?.id).toBe("z");
    });

    it("stops at the ends unless it wraps", async () => {
      await mount(tree());
      focusLast();
      expect(focusNext()).toBeNull();
      expect(focusedId()).toBe("z");
      expect(focusNext(undefined, { wrap: true })?.id).toBe("a");
      expect(focusPrevious()).toBeNull();
      expect(focusedId()).toBe("a");
      expect(focusPrevious(undefined, { wrap: true })?.id).toBe("z");
    });

    it("only lands on elements `accept` takes, measured from the current position", async () => {
      await mount(tree());
      focusFirst();
      expect(focusNext(undefined, { accept: tabbable })?.id).toBe("g1");
      handle("g2").focus();
      expect(focusNext(undefined, { accept: tabbable })?.id).toBe("g3");
      handle("g2").focus();
      expect(focusPrevious(undefined, { accept: tabbable })?.id).toBe("g1");
      expect(focusFirst(undefined, { accept: (target) => target.id === "g3" })?.id).toBe("g3");
    });

    it("walks only the subtree of a root and enters it from outside", async () => {
      await mount(tree());
      const group = handle("group");
      handle("a").focus();
      expect(focusNext(group)?.id).toBe("g1");
      expect(focusFirst(group)?.id).toBe("g1");
      expect(focusLast(group)?.id).toBe("g3");
      expect(focusNext(group)).toBeNull();
      expect(focusNext(group, { wrap: true })?.id).toBe("g1");
      handle("z").focus();
      expect(focusPrevious(group)?.id).toBe("g3");
    });

    it("returns null and keeps focus when nothing accepts", async () => {
      await mount(tree());
      handle("a").focus();
      expect(focusNext(undefined, { accept: () => false, wrap: true })).toBeNull();
      expect(focusedId()).toBe("a");
    });

    it("reaches the same functions through DirectFocusContext", async () => {
      let api: DirectFocusApi | null = null;
      const Probe = (): ReactElement => {
        api = useContext(DirectFocusContext);
        return createElement("text", null, "probe");
      };
      await mount(createElement("view", null, stop("a"), createElement(Probe)));
      const bound = api as DirectFocusApi | null;
      expect(bound?.focusFirst()?.id).toBe("a");
      expect(bound?.getFocused()?.id).toBe("a");
    });
  });

  it("fires onFocusWithin and onBlurWithin on every ancestor the focus entered or left", async () => {
    await mount(
      createElement(
        "view",
        { className: "flex-col" },
        createElement(
          "view",
          { key: "root", className: "flex-col", ...watch("root") },
          createElement(
            "view",
            { key: "p", className: "flex-col", ...watch("p") },
            stop("a", { onFocus: () => log.push("a:focus"), onBlur: () => log.push("a:blur") }),
            stop("b"),
          ),
        ),
        stop("c"),
      ),
    );
    await move("c"); // the host focused the first element when it mounted
    expect(await move("a")).toEqual(["a:focus", "p:in:a", "root:in:a"]);
    expect(await move("b")).toEqual(["a:blur"]); // focus stayed inside p and root
    expect(await move("c")).toEqual(["p:out:b", "root:out:b"]);
    expect(await move("a")).toEqual(["a:focus", "p:in:a", "root:in:a"]);
    expect(await move("c")).toEqual(["a:blur", "p:out:a", "root:out:a"]);
  });

  it("reaches an HTML div shell through onFocusWithin when a descendant takes focus (onFocus does not bubble)", async () => {
    await mount(createElement("div", { className: "flex-col" }, shell("s1"), shell("s2")));
    await move("s2-child");
    expect(await move("s1-child")).toEqual(["s2:out:s2-child", "s1:in:s1-child"]);
    expect(await move("s2-child")).toEqual(["s1:out:s1-child", "s2:in:s2-child"]);
  });

  it("tells onFocus whether the keyboard moved focus", async () => {
    const seen: (boolean | undefined)[] = [];
    const result = await mount(
      createElement(
        "view",
        { className: "flex-col" },
        stop("a"),
        stop("b", {
          onFocus: (event: { focusVisible?: boolean }) => seen.push(event.focusVisible),
        }),
      ),
    );
    handle("a").focus();
    await flush();
    await result.user.keyboard("{Tab}{Tab}");
    expect(seen).toEqual([true]);
  });

  it("paints a programmatic focus move that changes only onFocusWithin state, without further input", async () => {
    const result = await mount(
      createElement("view", { className: "flex-col" }, stop("out"), createElement(Shell)),
    );
    await move("out");
    expect(result.frame()).toContain("outside");
    // A timer, not an input event, drives the move (F6 region cycling).
    setTimeout(() => handle("in").focus(), 0);
    await eventually(() => expect(result.frame()).toContain("within"));
    handle("out").focus();
    await eventually(() => expect(result.frame()).toContain("outside"));
  });
});
