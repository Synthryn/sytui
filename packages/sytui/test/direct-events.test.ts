import { createRef } from "react";
import { describe, expect, it } from "vitest";
import { createAccessibilitySnapshot, type InteractionTarget } from "@sytui/core";
import type { DirectHandle, DirectInstance } from "@sytui/react";
import { createFixture, defined, h, unwrap } from "./direct-events-helpers.ts";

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

const bridgeTarget = (nodeId: bigint, parentId: bigint | null): InteractionTarget => ({
  nodeId,
  parentId,
  layer: "content",
  visible: true,
  pointerEvents: "auto",
  focusable: nodeId === 901n,
  disabled: false,
});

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

  it("drops the event from legacy routing on preventDefault", async () => {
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
      `@sytui/react/${b.toString(10)}/press`,
    ]);
    expect(snapshot.accessibility.revision).toBe(snapshot.sceneRevision);
    expect(snapshot.accessibility.nodes.map((node) => [node.id, node.role, node.name])).toEqual([
      [b.toString(10), "button", "Save"],
      [fixture.node("c").toString(10), "checkbox", "Agree"],
      [i.toString(10), "textbox", "Name"],
    ]);
    expect(snapshot.parents).toHaveLength(snapshot.targets.length);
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
});

describe("direct bridge artifacts", () => {
  it("merges a wrapper's artifacts at its tree position and resolves its nodes to the wrapper", () => {
    const fixture = createFixture();
    fixture.render(
      h(
        "view",
        { id: "host" },
        h("view", { id: "before", onPress: () => undefined }),
        h("view", { id: "after", onPress: () => undefined }),
      ),
    );
    const host = defined(fixture.graph.resolve(fixture.node("host")), "host");
    const wrapper: DirectInstance = {
      handle: { session: 1n, node: 900n, generation: 1n },
      native: null,
      kind: "bridge",
      owner: "",
      type: "catalogue",
      parent: host,
      children: [],
      props: {},
      text: null,
      classes: "",
      inline: "",
      programs: [],
      scopeId: 0,
      emitted: false,
      hidden: false,
    };
    host.children.splice(1, 0, wrapper);
    const accessibility = createAccessibilitySnapshot({
      focusedNodeId: null,
      fullResync: true,
      nodes: [
        {
          id: 901n,
          parentId: null,
          role: "button",
          name: "Legacy",
          state: { checked: null, disabled: false, expanded: null, selected: false },
        },
      ],
      revision: 1n,
      sessionGeneration: 1n,
    });
    fixture.graph.setBridgeArtifacts(wrapper, {
      accessibility: unwrap(accessibility),
      interaction: {
        bindings: [],
        commandTargets: [],
        focusOrder: [901n],
        focusScopes: [{ id: "root", nodeIds: [901n] }],
        hitRegions: [],
        parents: [
          { childId: 901n, parentId: null },
          { childId: 902n, parentId: 901n },
        ],
        targets: [bridgeTarget(901n, null), bridgeTarget(902n, 901n)],
      },
    });
    const snapshot = fixture.graph.snapshot(5n, 1n);
    const [before, after] = [fixture.node("before"), fixture.node("after")];
    expect(snapshot.focusOrder).toEqual([before, 901n, after]);
    expect(snapshot.focusScopes).toEqual([{ id: "root", nodeIds: [before, 901n, after] }]);
    // The wrapper has no native node: its subtree roots hang from the wrapper's parent.
    expect(snapshot.parents).toContainEqual({ childId: 901n, parentId: fixture.node("host") });
    expect(snapshot.parents.some((parent) => parent.childId === 900n)).toBe(false);
    expect(snapshot.accessibility.nodes.map((node) => node.name)).toContain("Legacy");
    expect(fixture.graph.resolve(902n)).toBe(wrapper);
    expect(fixture.host.replaceArtifacts(snapshot)).toMatchObject({ ok: true });
    fixture.graph.removeBridge(wrapper);
    expect(fixture.graph.resolve(902n)).toBeUndefined();
    expect(fixture.graph.snapshot(6n, 1n).focusOrder).toEqual([before, after]);
  });
});
