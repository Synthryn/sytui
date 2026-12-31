import { createElement as h, useState, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import {
  FocusScope,
  useFocusManager,
  useFocusable,
  useHover,
  useKeyboard,
  usePress,
  type FocusManager,
  type KeyboardEvent,
  type PressEvent,
} from "../../src/components/shared/index.ts";
import { getFocused } from "../../src/direct-focus.ts";
import { mount, unmountAll } from "./support.ts";

function RapidPress({ onPress }: { onPress: () => void }): ReactElement {
  const { pressProps, isPressed } = usePress({ onPress });
  return h("view", { focusable: true, ...pressProps }, h("text", null, isPressed ? "down" : "up"));
}

function Removable({
  log,
  onRemove,
}: {
  log: string[];
  onRemove: (remove: () => void) => void;
}): ReactElement {
  const [shown, setShown] = useState(true);
  onRemove(() => setShown(false));
  return h(
    "view",
    { className: "flex-col" },
    shown ? h(Pressable, { id: "a", log }) : null,
    h("text", null, "tail"),
  );
}

function Disclosure(): ReactElement {
  const [open, setOpen] = useState(false);
  return h(
    "view",
    { className: "flex-col" },
    h("view", { id: "opener", onPress: () => setOpen(true) }, h("text", null, "open")),
    open
      ? h(
          FocusScope,
          { restoreFocus: true, autoFocus: true },
          h("view", { id: "closer", onPress: () => setOpen(false) }, h("text", null, "close")),
        )
      : null,
  );
}

function Hoverable({
  log,
  isDisabled = false,
}: {
  log: string[];
  isDisabled?: boolean;
}): ReactElement {
  const { hoverProps, isHovered } = useHover({
    isDisabled,
    onHoverStart: () => log.push("start"),
    onHoverEnd: () => log.push("end"),
    onHoverChange: (hovering) => log.push(`change:${String(hovering)}`),
  });
  return h(
    "view",
    { className: "flex-col" },
    h("view", { ...hoverProps }, h("text", null, isHovered ? "hot" : "cold")),
    h("text", null, "elsewhere"),
  );
}
function Focusable({
  id,
  log,
  ...rest
}: {
  id: string;
  log?: string[];
  isDisabled?: boolean;
  autoFocus?: boolean;
  excludeFromTabOrder?: boolean;
}): ReactElement {
  const { focusableProps, ref, isFocused, isFocusVisible } = useFocusable({
    ...rest,
    onFocus: () => log?.push(`${id}:focus`),
    onBlur: () => log?.push(`${id}:blur`),
    onFocusChange: (focused) => log?.push(`${id}:change:${String(focused)}`),
  });
  const state = `${id}-${isFocused ? "focused" : "idle"}${isFocusVisible ? "-visible" : ""}`;
  return h("view", { id, ref, ...focusableProps, onPress: undefined }, h("text", null, state));
}
function Keys({
  log,
  continues = false,
  prevent = false,
}: {
  log: string[];
  continues?: boolean;
  prevent?: boolean;
}): ReactElement {
  const outer = useKeyboard({
    onKeyDown: (event: KeyboardEvent) => log.push(`outer:${event.key}`),
  });
  const inner = useKeyboard({
    onKeyDown: (event: KeyboardEvent) => {
      log.push(`inner:${event.key}:${event.modifiers.join("+")}`);
      if (continues) event.continuePropagation();
      if (prevent) event.preventDefault();
    },
  });
  const { pressProps } = usePress({ onPress: () => log.push("press") });
  return h(
    "view",
    { ...outer.keyboardProps },
    h(
      "view",
      { focusable: true, ...pressProps, ...inner.keyboardProps },
      h("text", null, "target"),
    ),
  );
}
/** A focusable element with one key handler inside an element with another. */
function HandlerPair({
  inner,
  outer,
}: {
  inner: (event: KeyboardEvent) => void;
  outer: (event: KeyboardEvent) => void;
}): ReactElement {
  const around = useKeyboard({
    onKeyDown: (event) => {
      outer(event);
    },
  });
  const within = useKeyboard({ onKeyDown: inner });
  return h(
    "view",
    { ...around.keyboardProps },
    h("view", { focusable: true, ...within.keyboardProps }, h("text", null, "target")),
  );
}
function Manager({ onManager }: { onManager: (manager: FocusManager) => void }): ReactElement {
  onManager(useFocusManager());
  return h("text", null, "manager");
}

const stop = (id: string): ReactElement =>
  h("view", { key: id, id, focusable: true }, h("text", null, id));

interface PressableProps {
  id: string;
  log: string[];
  isDisabled?: boolean;
}

/** A pressable that shows its pressed state as text, so a held press is observable. */
function Pressable({ id, log, isDisabled = false }: PressableProps): ReactElement {
  const { pressProps, isPressed } = usePress({
    isDisabled,
    onPress: (event: PressEvent) => log.push(`${id}:press:${event.pointerType}`),
    onPressStart: () => log.push(`${id}:start`),
    onPressEnd: () => log.push(`${id}:end`),
    onPressChange: (pressed) => log.push(`${id}:change:${String(pressed)}`),
  });
  const { focusableProps } = useFocusable({ isDisabled });
  return h(
    "view",
    { id, ...focusableProps, ...pressProps },
    h("text", null, `${id}-${isPressed ? "down" : "up"}`),
  );
}

function Disableable({
  log,
  onDisable,
}: {
  log: string[];
  onDisable: (disable: () => void) => void;
}): ReactElement {
  const [isDisabled, setDisabled] = useState(false);
  onDisable(() => setDisabled(true));
  return h(Pressable, { id: "a", log, isDisabled });
}

describe("usePress", () => {
  afterEach(unmountAll);

  it("reports a mouse press from button down to release and presses once", async () => {
    const log: string[] = [];
    const { user, getByText } = await mount(
      h("view", { className: "flex-col" }, h(Pressable, { id: "a", log })),
    );
    const target = getByText("a-up");
    await user.pointer({ target, action: "down" });
    getByText("a-down");
    await user.pointer({ target, action: "up" });
    getByText("a-up");
    expect(log).toEqual(["a:start", "a:change:true", "a:end", "a:change:false", "a:press:mouse"]);
  });

  it("ends the press without onPress when released away from the element", async () => {
    const log: string[] = [];
    const { user, getByText } = await mount(
      h(
        "view",
        { className: "flex-col" },
        h(Pressable, { id: "a", log }),
        h(Pressable, { id: "b", log }),
      ),
    );
    await user.pointer({ target: getByText("a-up"), action: "down" });
    await user.pointer({ target: getByText("b-up"), action: "up" });
    expect(log).toContain("a:end");
    expect(log.some((entry) => entry.includes(":press:"))).toBe(false);
    getByText("a-up");
  });

  it("presses with Enter as a keyboard press with no pressed render", async () => {
    const log: string[] = [];
    const { user } = await mount(h(Pressable, { id: "a", log }));
    await user.keyboard("{Enter}{Enter}");
    expect(log.filter((entry) => entry.includes(":press:"))).toEqual([
      "a:press:keyboard",
      "a:press:keyboard",
    ]);
    expect(log.filter((entry) => entry.startsWith("a:change"))).toEqual([
      "a:change:true",
      "a:change:false",
      "a:change:true",
      "a:change:false",
    ]);
  });

  it("is not pressable or tabbable while disabled", async () => {
    const log: string[] = [];
    const { user, getByText } = await mount(h(Pressable, { id: "a", log, isDisabled: true }));
    await user.press(getByText("a-up"));
    await user.keyboard("{Tab}{Enter}");
    expect(log).toEqual([]);
    expect(getFocused()).toBeNull();
  });

  it("survives 200 rapid keyboard presses and ends unpressed", async () => {
    let presses = 0;
    const { user, getByText } = await mount(h(RapidPress, { onPress: () => (presses += 1) }));
    for (let count = 0; count < 200; count += 1) await user.keyboard("{Enter}");
    expect(presses).toBe(200);
    getByText("up");
  });

  it("clears pressed state when the element unmounts mid-press", async () => {
    const log: string[] = [];
    const removers: (() => void)[] = [];
    const { user, getByText, queryByText } = await mount(
      h(Removable, { log, onRemove: (remove) => removers.push(remove) }),
    );
    await user.pointer({ target: getByText("a-up"), action: "down" });
    getByText("a-down");
    removers.at(-1)?.();
    await user.pointer({ column: 70, row: 20, action: "up" });
    expect(queryByText("a-down")).toBeNull();
    expect(queryByText("a-up")).toBeNull();
    getByText("tail");
  });

  it("ends a mouse press when the element is disabled mid-press, with no onPress on release", async () => {
    const log: string[] = [];
    const disablers: (() => void)[] = [];
    const { user, getByText, queryByText } = await mount(
      h(Disableable, { log, onDisable: (disable) => disablers.push(disable) }),
    );
    const target = getByText("a-up");
    await user.pointer({ target, action: "down" });
    getByText("a-down");
    disablers.at(-1)?.();
    await user.advanceTime(0);
    expect(queryByText("a-down")).toBeNull();
    expect(log).toEqual(["a:start", "a:change:true", "a:end", "a:change:false"]);
    await user.pointer({ target: getByText("a-up"), action: "up" });
    expect(log).toEqual(["a:start", "a:change:true", "a:end", "a:change:false"]);
  });

  it("does not keyboard-press once disabled", async () => {
    const log: string[] = [];
    const disablers: (() => void)[] = [];
    const { user } = await mount(
      h(Disableable, { log, onDisable: (disable) => disablers.push(disable) }),
    );
    await user.keyboard("{Tab}{Space}");
    expect(log).toEqual([
      "a:start",
      "a:change:true",
      "a:end",
      "a:change:false",
      "a:press:keyboard",
    ]);
    log.length = 0;
    disablers.at(-1)?.();
    await user.advanceTime(0);
    await user.keyboard("{Space}{Enter}");
    expect(log).toEqual([]);
  });

  it("ends the press without pressing when the element unmounts mid-press", async () => {
    const log: string[] = [];
    const removers: (() => void)[] = [];
    const { user, getByText } = await mount(
      h(Removable, { log, onRemove: (remove) => removers.push(remove) }),
    );
    await user.pointer({ target: getByText("a-up"), action: "down" });
    removers.at(-1)?.();
    await user.advanceTime(0);
    await user.pointer({ column: 70, row: 20, action: "up" });
    expect(log).toEqual(["a:start", "a:change:true", "a:end", "a:change:false"]);
  });
});

describe("useHover", () => {
  afterEach(unmountAll);

  it("tracks the pointer entering and leaving", async () => {
    const log: string[] = [];
    const { user, getByText } = await mount(h(Hoverable, { log }));
    await user.hover(getByText("cold"));
    getByText("hot");
    await user.hover(getByText("elsewhere"));
    getByText("cold");
    expect(log).toEqual(["start", "change:true", "end", "change:false"]);
  });

  it("reports nothing while disabled", async () => {
    const log: string[] = [];
    const { user, getByText } = await mount(h(Hoverable, { log, isDisabled: true }));
    await user.hover(getByText("cold"));
    getByText("cold");
    expect(log).toEqual([]);
  });
});

describe("useFocusable", () => {
  afterEach(unmountAll);

  it("takes focus from Tab with a visible ring and reports the change", async () => {
    const log: string[] = [];
    const { user, getByText } = await mount(
      h(
        "view",
        { className: "flex-col" },
        h(Focusable, { id: "lead" }),
        h(Focusable, { id: "a", log }),
      ),
    );
    await user.keyboard("{Tab}{Tab}");
    getByText("a-focused-visible");
    expect(log).toEqual(["a:focus", "a:change:true"]);
    await user.keyboard("{Tab}");
    expect(log.slice(2)).toEqual(["a:blur", "a:change:false"]);
    getByText("a-idle");
  });

  it("is focused without a visible ring after a pointer press", async () => {
    const { user, getByText, queryByText } = await mount(
      h("view", { className: "flex-col" }, h(Focusable, { id: "lead" }), h(Focusable, { id: "a" })),
    );
    await user.press(getByText("a-idle"));
    getByText("a-focused");
    expect(queryByText("a-focused-visible")).toBeNull();
  });

  it("leaves focus in place after a pointer press on a pointerFocus={false} element", async () => {
    const log: string[] = [];
    const { user, getByText } = await mount(
      h(
        "view",
        { className: "flex-col" },
        stop("lead"),
        h(
          "view",
          { id: "tool", focusable: true, pointerFocus: false, onPress: () => log.push("tool") },
          h("text", null, "tool"),
        ),
        stop("other"),
      ),
    );
    expect(getFocused()?.id).toBe("lead");
    await user.press(getByText("tool"));
    expect(log).toEqual(["tool"]);
    expect(getFocused()?.id).toBe("lead");
    await user.keyboard("{Tab}{Tab}");
    expect(getFocused()?.id).toBe("tool");
    await user.press(getByText("other"));
    expect(getFocused()?.id).toBe("other");
  });

  it("focuses on mount with autoFocus", async () => {
    const { getByText } = await mount(
      h(
        "view",
        { className: "flex-col" },
        h(Focusable, { id: "a" }),
        h(Focusable, { id: "b", autoFocus: true }),
      ),
    );
    getByText("b-focused");
    getByText("a-idle");
    expect(getFocused()?.id).toBe("b");
  });

  it("keeps an excluded element off the Tab walk", async () => {
    const { user, getByText } = await mount(
      h(
        "view",
        { className: "flex-col" },
        h(Focusable, { id: "a" }),
        h(Focusable, { id: "b", excludeFromTabOrder: true }),
        h(Focusable, { id: "c" }),
      ),
    );
    await user.keyboard("{Tab}{Tab}");
    expect(getByText("c-focused-visible")).toMatchObject({ text: "c-focused-visible" });
    expect(getByText("b-idle")).toMatchObject({ text: "b-idle" });
  });

  it("skips a disabled element in the Tab walk", async () => {
    const { user, getByText } = await mount(
      h(
        "view",
        { className: "flex-col" },
        h(Focusable, { id: "lead" }),
        h(Focusable, { id: "a", isDisabled: true }),
        h(Focusable, { id: "b" }),
      ),
    );
    await user.keyboard("{Tab}{Tab}");
    expect(getByText("b-focused-visible")).toMatchObject({ text: "b-focused-visible" });
  });
});

describe("useKeyboard", () => {
  afterEach(unmountAll);

  it("owns the key it handles: ancestors do not see it", async () => {
    const log: string[] = [];
    const { user } = await mount(h(Keys, { log }));
    await user.keyboard("{ArrowDown}");
    expect(log).toEqual(["inner:ArrowDown:"]);
  });

  it("lets ancestors see the key after continuePropagation, in inner-to-outer order", async () => {
    const log: string[] = [];
    const { user } = await mount(h(Keys, { log, continues: true }));
    await user.keyboard("{ArrowDown}");
    expect(log).toEqual(["inner:ArrowDown:", "outer:ArrowDown"]);
  });

  it("reports modifiers", async () => {
    const log: string[] = [];
    const { user } = await mount(h(Keys, { log }));
    await user.keyboard("{Ctrl+k}");
    expect(log).toHaveLength(1);
    expect(log[0]).toMatch(/^inner:.*:.*ctrl/u);
  });

  it("preventDefault stops the host press of Enter", async () => {
    const log: string[] = [];
    const { user } = await mount(h(Keys, { log, prevent: true }));
    await user.keyboard("{Enter}");
    expect(log).not.toContain("press");
    const plain: string[] = [];
    const second = await mount(h(Keys, { log: plain, continues: true }));
    await second.user.keyboard("{Enter}");
    expect(plain).toContain("press");
  });

  it("sends each character of a text to every handler in order, and stops at the one that owns it", async () => {
    const log: string[] = [];
    const { user } = await mount(h(Keys, { log, continues: true }));
    await user.keyboard("ab");
    expect(log).toEqual(["inner:a:", "outer:a", "inner:b:", "outer:b"]);
    const owned: string[] = [];
    const second = await mount(h(Keys, { log: owned }));
    await second.user.keyboard("ab");
    expect(owned).toEqual(["inner:a:", "inner:b:"]);
  });

  it("gives functions that work when taken out of the event, and says at once that it was prevented", async () => {
    const seen: string[] = [];
    const { user } = await mount(
      h(HandlerPair, {
        inner: (event) => {
          const { continuePropagation, preventDefault } = event;
          continuePropagation();
          seen.push(`before:${String(event.defaultPrevented)}`);
          preventDefault();
          seen.push(`after:${String(event.defaultPrevented)}`);
        },
        outer: (event) => seen.push(`outer:${String(event.defaultPrevented)}`),
      }),
    );
    await user.keyboard("{ArrowDown}");
    expect(seen).toEqual(["before:false", "after:true", "outer:true"]);
  });

  it("stops at a stopPropagation taken out of the event, whatever else the handler asked for", async () => {
    const outer: string[] = [];
    const { user } = await mount(
      h(HandlerPair, {
        inner: (event) => {
          const { continuePropagation, stopPropagation } = event;
          continuePropagation();
          stopPropagation();
        },
        outer: (event) => outer.push(event.key),
      }),
    );
    await user.keyboard("{ArrowDown}");
    expect(outer).toEqual([]);
  });

  it("copies whole with a spread", async () => {
    const copies: KeyboardEvent[] = [];
    const { user } = await mount(
      h(HandlerPair, {
        inner: (event) => {
          event.preventDefault();
          const copy = { ...event };
          copy.continuePropagation();
          copies.push(copy);
        },
        outer: (event) => copies.push({ ...event }),
      }),
    );
    await user.keyboard("{Ctrl+k}");
    const copied: Record<string, unknown> = {
      type: "keydown",
      key: "k",
      modifiers: ["ctrl"],
      ctrlKey: true,
      defaultPrevented: true,
      preventDefault: expect.any(Function),
      stopPropagation: expect.any(Function),
      stopImmediatePropagation: expect.any(Function),
      continuePropagation: expect.any(Function),
    };
    expect(copies).toEqual([expect.objectContaining(copied), expect.objectContaining(copied)]);
  });

  it("leaves an event a handler kept as it was when later keys and handlers come", async () => {
    const kept: KeyboardEvent[] = [];
    const { user } = await mount(
      h(HandlerPair, {
        inner: (event) => {
          kept.push(event);
          event.continuePropagation();
        },
        outer: (event) => kept.push(event),
      }),
    );
    await user.keyboard("abc");
    expect(new Set(kept).size).toBe(6);
    // The handlers of one key share what was prevented, and no other key's do.
    kept[2]?.preventDefault();
    expect(kept.map((event) => `${event.key}:${String(event.defaultPrevented)}`)).toEqual([
      "a:false",
      "a:false",
      "b:true",
      "b:true",
      "c:false",
      "c:false",
    ]);
    const [inner, outer] = kept;
    expect(inner?.currentTarget).not.toBe(outer?.currentTarget);
    expect(inner?.target).toBe(outer?.target);
  });
});

describe("FocusScope", () => {
  afterEach(unmountAll);

  it("contains Tab and Shift+Tab inside the scope and wraps", async () => {
    const { user } = await mount(
      h(
        "view",
        { className: "flex-col" },
        stop("before"),
        h(FocusScope, { contain: true, className: "flex-col" }, stop("one"), stop("two")),
        stop("after"),
      ),
    );
    await user.keyboard("{Tab}{Tab}");
    expect(getFocused()?.id).toBe("one");
    await user.keyboard("{Tab}");
    expect(getFocused()?.id).toBe("two");
    await user.keyboard("{Tab}");
    expect(getFocused()?.id).toBe("one");
    await user.type("\u001b[Z");
    expect(getFocused()?.id).toBe("two");
  });

  it("autoFocus focuses the first focusable of the scope", async () => {
    await mount(
      h(
        "view",
        { className: "flex-col" },
        stop("outside"),
        h(FocusScope, { autoFocus: true }, stop("in1"), stop("in2")),
      ),
    );
    expect(getFocused()?.id).toBe("in1");
  });

  it("restores the previous focus when the scope unmounts", async () => {
    const { user } = await mount(h(Disclosure));
    await user.keyboard("{Enter}");
    expect(getFocused()?.id).toBe("closer");
    await user.keyboard("{Enter}");
    expect(getFocused()?.id).toBe("opener");
  });

  it("useFocusManager moves within the scope with wrap and accept", async () => {
    const managers: FocusManager[] = [];
    await mount(
      h(
        "view",
        { className: "flex-col" },
        stop("outside"),
        h(
          FocusScope,
          null,
          h(Manager, { onManager: (value) => managers.push(value) }),
          stop("a"),
          stop("b"),
          stop("c"),
        ),
      ),
    );
    const manager = managers.at(0);
    expect(manager?.focusFirst()?.id).toBe("a");
    expect(manager?.focusNext()?.id).toBe("b");
    expect(manager?.focusLast()?.id).toBe("c");
    expect(manager?.focusNext()).toBeNull();
    expect(manager?.focusNext({ wrap: true })?.id).toBe("a");
    expect(manager?.focusPrevious({ wrap: true })?.id).toBe("c");
    expect(manager?.focusFirst({ accept: (handle) => handle.id === "b" })?.id).toBe("b");
  });

  it("useFocusManager reads the focused element and puts focus back on it", async () => {
    const managers: FocusManager[] = [];
    await mount(
      h(
        "view",
        { className: "flex-col" },
        h(Manager, { onManager: (value) => managers.push(value) }),
        stop("a"),
        stop("b"),
      ),
    );
    const manager = managers.at(0);
    manager?.focusFirst();
    const opener = manager?.getFocused();
    expect(opener?.id).toBe("a");
    manager?.focusNext();
    expect(manager?.getFocused()?.id).toBe("b");
    opener?.focus();
    expect(manager?.getFocused()?.id).toBe("a");
  });

  it("nested scopes contain independently", async () => {
    const { user } = await mount(
      h(
        FocusScope,
        { contain: true },
        stop("outer1"),
        h(FocusScope, { contain: true }, stop("inner1"), stop("inner2")),
        stop("outer2"),
      ),
    );
    await user.keyboard("{Tab}{Tab}");
    expect(getFocused()?.id).toBe("inner1");
    await user.keyboard("{Tab}{Tab}");
    expect(getFocused()?.id).toBe("inner1");
  });
});
