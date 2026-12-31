import { createRef } from "react";
import { describe, expect, it } from "vitest";
import type { DirectHandle } from "../src/react/index.ts";
import { createFixture, defined, h } from "./direct-events-helpers.ts";

const trace = (log: string[], label: string) => (): void => void log.push(label);

function preventTree(log: string[], prevent: boolean) {
  const prevented = (event: { preventDefault(): void }): void => {
    log.push("keydown");
    event.preventDefault();
  };
  return h(
    "view",
    null,
    h("view", {
      id: "b",
      onPress: trace(log, "press"),
      onKeyDown: prevent ? prevented : trace(log, "keydown"),
    }),
  );
}

const list = (order: string[]) =>
  h("view", null, ...order.map((id) => h("view", { key: id, id, onPress: () => undefined })));

const pressTarget = (props: Record<string, unknown>) =>
  h("view", null, h("view", { id: "b", ...props }));

const labelled = (label: string, pointerEvents: string, ids: readonly string[]) =>
  h(
    "view",
    null,
    ...ids.map((id) =>
      h("view", { id, key: id, onPress: () => undefined, "aria-label": label, pointerEvents }),
    ),
  );

describe("direct press", () => {
  it("orders PressStart, PressEnd, Press on a click", async () => {
    const log: string[] = [];
    const fixture = createFixture();
    fixture.render(
      h(
        "view",
        null,
        h("view", {
          id: "b",
          onPressStart: trace(log, "start"),
          onPressEnd: trace(log, "end"),
          onPress: trace(log, "press"),
        }),
      ),
    );
    await fixture.pointer("press", "b");
    expect(log).toEqual(["start"]);
    await fixture.pointer("release", "b");
    expect(log).toEqual(["start", "end", "press"]);
  });

  it("holds the pointer from press to release or cancel", async () => {
    const fixture = createFixture();
    fixture.render(h("view", null, h("view", { id: "b", onPress: () => undefined })));
    expect(fixture.events.pointerHeld()).toBe(false);
    await fixture.pointer("press", "b");
    expect(fixture.events.pointerHeld()).toBe(true);
    await fixture.pointer("release", "b");
    expect(fixture.events.pointerHeld()).toBe(false);
    await fixture.pointer("press", "b");
    await fixture.pointer("cancel", "b");
    expect(fixture.events.pointerHeld()).toBe(false);
  });

  it("never reveals focus a press moved, but still reveals keyboard focus", async () => {
    const fixture = createFixture();
    fixture.render(
      h(
        "view",
        null,
        h("view", { id: "a", onPress: () => undefined }),
        h("view", { id: "b", onPress: () => undefined }),
      ),
    );
    await fixture.pointer("press", "b");
    await fixture.pointer("release", "b");
    expect(fixture.host.snapshot.focusedNodeId).toBe(fixture.node("b"));
    expect(fixture.events.focusStaysPut(fixture.node("b"))).toBe(true);
    await fixture.key("Tab");
    expect(fixture.host.snapshot.focusedNodeId).toBe(fixture.node("b"));
    await fixture.key("Tab");
    expect(fixture.host.snapshot.focusedNodeId).toBe(fixture.node("a"));
    expect(fixture.events.focusStaysPut(fixture.node("a"))).toBe(false);
  });

  it("ends the press without Press when the pointer is released elsewhere", async () => {
    const log: string[] = [];
    const fixture = createFixture();
    fixture.render(
      h(
        "view",
        null,
        h("view", {
          id: "b",
          onPressStart: trace(log, "start"),
          onPressEnd: trace(log, "end"),
          onPress: trace(log, "press"),
        }),
        h("view", { id: "other", onPress: trace(log, "other") }),
      ),
    );
    await fixture.pointer("press", "b");
    await fixture.pointer("release", "other");
    expect(log).toEqual(["start", "end"]);
  });

  it("ends the press without Press when the pointer is cancelled", async () => {
    const log: string[] = [];
    const fixture = createFixture();
    fixture.render(
      h(
        "view",
        null,
        h("view", {
          id: "b",
          onPressStart: trace(log, "start"),
          onPressEnd: trace(log, "end"),
          onPress: trace(log, "press"),
        }),
      ),
    );
    await fixture.pointer("press", "b");
    await fixture.pointer("cancel", "b");
    expect(log).toEqual(["start", "end"]);
  });

  it("fires nothing for a disabled element", async () => {
    const log: string[] = [];
    const fixture = createFixture();
    fixture.render(
      h(
        "view",
        null,
        h("view", {
          id: "b",
          isDisabled: true,
          onPressStart: trace(log, "start"),
          onPressEnd: trace(log, "end"),
          onPress: trace(log, "press"),
          onHoverStart: trace(log, "hover"),
        }),
      ),
    );
    await fixture.pointer("move", "b");
    await fixture.pointer("press", "b");
    await fixture.pointer("release", "b");
    expect(log).toEqual([]);
    expect(fixture.snapshots.at(-1)?.focusOrder).toEqual([]);
    expect(fixture.snapshots.at(-1)?.bindings).toEqual([]);
  });

  it("activates with Enter and Space on the focused element", async () => {
    const log: string[] = [];
    const fixture = createFixture();
    fixture.render(
      h(
        "view",
        null,
        h("view", {
          id: "b",
          onPressStart: trace(log, "start"),
          onPressEnd: trace(log, "end"),
          onPress: trace(log, "press"),
        }),
      ),
    );
    expect(fixture.host.snapshot.focusedNodeId).toBe(fixture.node("b"));
    await fixture.key("Enter");
    await fixture.key("Space");
    expect(log).toEqual(["start", "end", "press", "start", "end", "press"]);
  });
});

describe("direct key events", () => {
  it("runs capture top-down, then target, then bubble bottom-up", async () => {
    const log: string[] = [];
    const fixture = createFixture();
    fixture.render(
      h(
        "view",
        {
          id: "outer",
          onKeyDownCapture: trace(log, "outer-capture"),
          onKeyDown: trace(log, "outer-bubble"),
        },
        h(
          "view",
          {
            id: "inner",
            onKeyDownCapture: trace(log, "inner-capture"),
            onKeyDown: trace(log, "inner-bubble"),
          },
          h("view", {
            id: "leaf",
            onPress: () => undefined,
            onKeyDownCapture: trace(log, "leaf-capture"),
            onKeyDown: trace(log, "leaf-bubble"),
          }),
        ),
      ),
    );
    await fixture.key("x");
    expect(log).toEqual([
      "outer-capture",
      "inner-capture",
      "leaf-capture",
      "leaf-bubble",
      "inner-bubble",
      "outer-bubble",
    ]);
  });

  it("stops propagation and reports currentTarget and target", async () => {
    const seen: string[] = [];
    const fixture = createFixture();
    fixture.render(
      h(
        "view",
        { id: "outer", onKeyDown: () => seen.push("outer") },
        h("view", {
          id: "leaf",
          onPress: () => undefined,
          onKeyDown: (event: {
            target: DirectHandle;
            currentTarget: DirectHandle;
            stopPropagation(): void;
          }) => {
            seen.push(`${event.currentTarget.id}:${event.target.id}`);
            event.stopPropagation();
          },
        }),
      ),
    );
    await fixture.key("x");
    expect(seen).toEqual(["leaf:leaf"]);
  });

  it("does not press when onKeyDown calls preventDefault", async () => {
    const log: string[] = [];
    const fixture = createFixture();
    fixture.render(preventTree(log, true));
    await fixture.key("Enter");
    expect(log).toEqual(["keydown"]);
    fixture.render(preventTree(log, false));
    await fixture.key("Enter");
    expect(log).toEqual(["keydown", "keydown", "press"]);
  });

  it("delivers key releases to onKeyUp", async () => {
    const log: string[] = [];
    const fixture = createFixture();
    fixture.render(
      h(
        "view",
        null,
        h("view", {
          id: "b",
          onPress: () => undefined,
          onKeyUp: (event: { type: string; key: string }) => log.push(`${event.type}:${event.key}`),
          onKeyDown: (event: { type: string; key: string }) =>
            log.push(`${event.type}:${event.key}`),
        }),
      ),
    );
    await fixture.key("x");
    await fixture.key("x", "release");
    expect(log).toEqual(["keydown:x", "keyup:x"]);
  });

  it("runs no handler of a disabled element", async () => {
    const log: string[] = [];
    const fixture = createFixture();
    fixture.render(
      h(
        "view",
        { id: "outer", isDisabled: true, onKeyDown: trace(log, "outer") },
        h("view", { id: "leaf", onPress: () => undefined, onKeyDown: trace(log, "leaf") }),
      ),
    );
    await fixture.key("x");
    expect(log).toEqual(["leaf"]);
  });
});

describe("direct hover and focus", () => {
  it("fires hover start and end as the pointer enters and leaves", async () => {
    const log: string[] = [];
    const fixture = createFixture();
    fixture.render(
      h(
        "view",
        null,
        h("view", {
          id: "a",
          onHoverStart: trace(log, "a+"),
          onHoverEnd: trace(log, "a-"),
        }),
        h("view", { id: "b", onHoverStart: trace(log, "b+"), onHoverEnd: trace(log, "b-") }),
      ),
    );
    await fixture.pointer("move", "a");
    await fixture.pointer("move", "a");
    await fixture.pointer("move", "b");
    await fixture.pointer("move", null);
    expect(log).toEqual(["a+", "a-", "b+", "b-"]);
  });

  it("fires focus and blur when Tab moves focus", async () => {
    const log: string[] = [];
    const fixture = createFixture();
    const watched = (id: string) => ({
      id,
      onPress: () => undefined,
      onFocus: trace(log, `${id}:focus`),
      onBlur: trace(log, `${id}:blur`),
    });
    fixture.render(h("view", null, h("view", watched("a")), h("view", watched("b"))));
    expect(log).toEqual(["a:focus"]);
    await fixture.key("Tab");
    await fixture.key("Tab");
    expect(log).toEqual(["a:focus", "a:blur", "b:focus"]);
  });

  it("fires focus and blur for ref.focus() and ref.blur()", () => {
    const log: string[] = [];
    const fixture = createFixture();
    const ref = createRef<DirectHandle>();
    const watched = (id: string) => ({
      id,
      onPress: () => undefined,
      onFocus: trace(log, `${id}:focus`),
      onBlur: trace(log, `${id}:blur`),
    });
    fixture.render(h("view", null, h("view", watched("a")), h("view", { ...watched("b"), ref })));
    expect(Object.isFrozen(ref.current)).toBe(true);
    expect(ref.current).toMatchObject({ kind: "view", id: "b" });
    log.length = 0;
    ref.current?.focus();
    fixture.events.syncFocus();
    expect(log).toEqual(["a:blur", "b:focus"]);
    ref.current?.blur();
    fixture.events.syncFocus();
    expect(log).toEqual(["a:blur", "b:focus", "b:blur"]);
  });

  it("keeps a focus move made ahead of a commit that still shows the old focus", () => {
    const log: string[] = [];
    const fixture = createFixture();
    const ref = createRef<DirectHandle>();
    const watched = (id: string) => ({
      id,
      onPress: () => undefined,
      onFocus: trace(log, `${id}:focus`),
      onBlur: trace(log, `${id}:blur`),
    });
    fixture.render(h("view", null, h("view", watched("a"))));
    fixture.root.render(
      h("view", null, h("view", watched("a")), h("view", { ...watched("b"), ref })),
    );
    const created = defined(fixture.root.take(), "the commit that creates b").handles;
    // The host refuses the request until a publication lists b: the frame that creates it still shows a.
    ref.current?.focus();
    fixture.events.focusAhead(defined(created.get("b"), "b").node);
    log.length = 0;
    fixture.events.syncFocus();
    expect(log).toEqual([]);
  });
});

describe("direct interaction snapshot", () => {
  it("validates in the host and carries focus order, bindings and accessibility", () => {
    const fixture = createFixture();
    fixture.render(
      h(
        "view",
        null,
        h("view", { id: "b", onPress: () => undefined, "aria-label": "Save" }),
        h("view", { id: "c", role: "checkbox", "aria-checked": true, "aria-label": "Agree" }),
        h("text", { id: "t" }, "hello"),
        h("input", { id: "i", value: "x", placeholder: "Name" }),
      ),
    );
    const snapshot = defined(fixture.snapshots.at(-1), "snapshot");
    const b = fixture.node("b");
    const i = fixture.node("i");
    expect(snapshot.focusOrder).toEqual([b, i]);
    expect(snapshot.focusScopes).toEqual([{ id: "root", nodeIds: [b, i] }]);
    expect(snapshot.bindings.map((binding) => binding.id)).toEqual([
      `sytui/${b.toString(10)}/press`,
    ]);
    expect(snapshot.accessibility.revision).toBe(snapshot.sceneRevision);
    expect(snapshot.accessibility.nodes.map((node) => [node.id, node.role, node.name])).toEqual([
      [b.toString(10), "button", "Save"],
      [fixture.node("c").toString(10), "checkbox", "Agree"],
      [i.toString(10), "textbox", "Name"],
    ]);
    expect(snapshot.parents).toHaveLength(snapshot.targets.length);
  });

  it("cuts a press label the host would refuse, so a long item name cannot crash the tree", () => {
    const fixture = createFixture();
    const label = `${"é".repeat(254)}😀 ask first.`;
    expect(() =>
      fixture.render(
        h("view", null, h("view", { id: "b", onPress: () => undefined, "aria-label": label })),
      ),
    ).not.toThrow();
    const title = defined(fixture.snapshots.at(-1)?.bindings[0]?.title, "title");
    expect(title.length).toBeLessThanOrEqual(256);
    expect(title.endsWith("…")).toBe(true);
    expect(title.slice(0, -1)).toBe("é".repeat(254));
  });

  it("follows mount, move and unmount incrementally", () => {
    const fixture = createFixture();
    fixture.render(list(["a", "b"]));
    const [a, b] = [fixture.node("a"), fixture.node("b")];
    expect(fixture.snapshots.at(-1)?.focusOrder).toEqual([a, b]);
    fixture.render(list(["b", "a"]));
    expect(fixture.snapshots.at(-1)?.focusOrder).toEqual([b, a]);
    fixture.render(list(["b"]));
    expect(fixture.snapshots.at(-1)?.focusOrder).toEqual([b]);
    expect(fixture.graph.resolve(a)).toBeUndefined();
  });

  it("runs the handlers of the latest render without publishing again for their new identities", async () => {
    const log: string[] = [];
    const fixture = createFixture();
    const handlers = (label: string) => ({
      onPress: trace(log, `${label}:press`),
      onKeyDown: trace(log, `${label}:key`),
    });
    fixture.render(pressTarget(handlers("first")));
    const published = fixture.snapshots.length;
    fixture.render(pressTarget(handlers("second")));
    expect(fixture.snapshots).toHaveLength(published);
    await fixture.key("x");
    await fixture.pointer("press", "b");
    await fixture.pointer("release", "b");
    expect(log).toEqual(["second:key", "second:press"]);
  });

  it("publishes again when a handler appears or goes away", () => {
    const fixture = createFixture();
    fixture.render(pressTarget({}));
    expect(fixture.snapshots.at(-1)?.bindings).toEqual([]);
    fixture.render(pressTarget({ onPress: () => undefined }));
    expect(fixture.snapshots.at(-1)?.bindings).toHaveLength(1);
    expect(fixture.snapshots.at(-1)?.focusOrder).toEqual([fixture.node("b")]);
    fixture.render(pressTarget({}));
    expect(fixture.snapshots.at(-1)?.bindings).toEqual([]);
  });

  it("keeps no handler of an unmounted element", async () => {
    const log: string[] = [];
    const fixture = createFixture();
    fixture.render(
      h(
        "view",
        null,
        h("view", {
          id: "b",
          onPress: trace(log, "press"),
          onKeyDown: trace(log, "key"),
          onLayoutChange: trace(log, "layout"),
        }),
      ),
    );
    const b = fixture.node("b");
    expect(fixture.graph.layoutWatchers().has(b)).toBe(true);
    fixture.render(h("view", null));
    expect(fixture.graph.resolve(b)).toBeUndefined();
    expect(fixture.graph.layoutWatchers().has(b)).toBe(false);
    await fixture.key("Enter");
    fixture.events.acceptCommit(null);
    expect(log).toEqual([]);
  });

  it("holds layout handlers of a frame reported before its publication until that is in", () => {
    const log: string[] = [];
    const fixture = createFixture();
    fixture.render(h("view", null, h("view", { id: "b", onExitSettled: trace(log, "settled") })));
    const applied = {
      transaction: "1",
      sessionGeneration: "1",
      sceneRevision: "1",
      rootEpoch: "1",
      columns: 80,
      rows: 24,
      settledExits: [String(fixture.node("b"))],
    };
    fixture.events.acceptCommit(applied, false);
    expect(log).toEqual([]);
    fixture.events.announceLayouts();
    fixture.events.announceLayouts();
    expect(log).toEqual(["settled"]);
  });

  it("hands over the records of unchanged elements again and the host publishes those", () => {
    const fixture = createFixture();
    fixture.render(labelled("Open", "auto", ["a", "b"]));
    const first = defined(fixture.snapshots.at(-1), "first snapshot");
    const published = fixture.host.artifacts;
    fixture.render(labelled("Open", "auto", ["a", "b", "c"]));
    const second = defined(fixture.snapshots.at(-1), "second snapshot");

    expect(second.targets).toHaveLength(4);
    expect(
      second.targets.slice(0, 3).map((target, index) => target === first.targets[index]),
    ).toEqual([true, true, true]);
    expect(second.parents[1]).toBe(first.parents[1]);
    expect(second.bindings[1]).toBe(first.bindings[1]);
    expect(second.commandTargets?.[1]).toBe(first.commandTargets?.[1]);
    expect(published?.bindings[1]).toBe(first.bindings[1]);
    expect(fixture.host.artifacts?.bindings[1]).toBe(first.bindings[1]);
    expect(fixture.host.artifacts?.parents[1]).toBe(first.parents[1]);
  });

  it("rebuilds the record of an element that changed and leaves the earlier snapshot alone", () => {
    const fixture = createFixture();
    fixture.render(labelled("Open", "auto", ["a", "b"]));
    const first = defined(fixture.snapshots.at(-1), "first snapshot");
    const [a, b] = [fixture.node("a"), fixture.node("b")];
    fixture.render(labelled("Close", "none", ["a"]));
    const second = defined(fixture.snapshots.at(-1), "second snapshot");

    expect(second.bindings.map((binding) => binding.title)).toEqual(["Close"]);
    expect(second.targets.map((target) => target.pointerEvents)).toEqual(["auto", "none"]);
    expect(second.focusScopes).toEqual([{ id: "root", nodeIds: [a] }]);
    expect(fixture.host.artifacts?.bindings.map((binding) => binding.title)).toEqual(["Close"]);
    expect(first.bindings.map((binding) => binding.title)).toEqual(["Open", "Open"]);
    expect(first.targets.map((target) => target.pointerEvents)).toEqual(["auto", "auto", "auto"]);
    expect(first.focusScopes).toEqual([{ id: "root", nodeIds: [a, b] }]);
  });
});
