import { Activity, StrictMode, createElement, useState, type ReactElement } from "react";
import { MAX_DEPTH } from "../../src/react/host-props.ts";
import { describe, expect, it, vi } from "vitest";
import type { DirectInstance, InteractionGraph } from "../../src/react/index.ts";
import { createHarness, decode, MirrorTree, scriptedPolicy } from "./direct-helpers.ts";

const labelled = (label: string): ReactElement => <div>{label}</div>;
const leafSetter: { current: (value: string) => void } = { current: () => undefined };
const subtree = (show: boolean): ReactElement => (
  <div>
    {show ? (
      <div id={9}>
        <span>x</span>
        <span>y</span>
      </div>
    ) : null}
  </div>
);

const activityTree = (mode: "visible" | "hidden"): ReactElement => (
  <div>
    <span key="a">a</span>
    <Activity mode={mode}>
      <span key="b">b</span>
    </Activity>
    <span key="z">z</span>
  </div>
);

function keyed(keys: readonly string[]): ReactElement {
  return (
    <div>
      {keys.map((key) => (
        <span key={key}>{key}</span>
      ))}
    </div>
  );
}

function Leaf(): ReactElement {
  const [value, setValue] = useState("a");
  leafSetter.current = setValue;
  return <span className="same">{value}</span>;
}

function coloredRows(color: string): ReactElement {
  return (
    <div className="p-1">
      <span className={`${color}-1`}>a</span>
      <span className={`${color}-2`}>b</span>
      <span className={`${color}-3`}>c</span>
    </div>
  );
}

describe("direct renderer operation streams", () => {
  it("primes the class strings of one commit (React creates children first) together before the first admit", () => {
    const { policy, primed } = scriptedPolicy();
    const h = createHarness({ classPolicy: policy });
    h.root.render(
      <div className="p-1">
        <span className="font-bold">a</span>
        <span className="font-bold">b</span>
        <span className="p-2">c</span>
      </div>,
    );
    h.take();
    expect(primed).toEqual([["font-bold", "p-2", "p-1"]]);
  });

  it("primes every new class of an update together, and none that is already mounted", () => {
    const { policy, primed } = scriptedPolicy();
    const h = createHarness({ classPolicy: policy });
    h.root.render(coloredRows("red"));
    h.take();
    primed.length = 0;
    h.root.render(coloredRows("blue"));
    h.take();
    expect(primed).toEqual([["blue-1", "blue-2", "blue-3"]]);
  });

  it("mounts a tree parents-first with classes, properties and an explicit id", () => {
    const { policy } = scriptedPolicy();
    const h = createHarness({ classPolicy: policy });
    h.root.render(
      <div className="p-1">
        <span className="font-bold" selectable>
          hello
        </span>
        {createElement("scroll-area", { id: 7, offsetRow: 3 })}
        <input value="" placeholder="name" semantics={{ role: "textbox", name: "Name" }} />
      </div>,
    );
    const commit = h.take();
    expect(h.lines(commit)).toEqual([
      "register p-1,font-bold,inline-block",
      "create-root n1",
      "create-view n2 in n1",
      "attach n2 [1] scope 0",
      'create-text n3 in n2 "hello"',
      "attach n3 [2] scope 0",
      "prop n3 selectable=true",
      "create-view n4 in n2",
      "prop n4 offsetRow=3",
      'create-text n5 in n2 "name"',
      "attach n5 [3] scope 0",
      "prop n5 value=",
      "prop n5 placeholder=name",
      "prop n5 aria-required=false",
      "prop n5 inputFocused=false",
      "prop n5 semanticRole=textbox",
      "prop n5 semanticName=Name",
      "commit 1",
    ]);
    expect(commit?.revision).toBe(1n);
    const scroll = decode(commit)[7];
    expect(scroll?.kind === "create-view" ? scroll.handle : null).toEqual(commit?.handles.get("7"));
    expect(commit?.interaction).toEqual({ mounted: 4, unmounted: 0, moved: 0, updated: 0 });
  });

  it("emits nothing when React commits nothing", () => {
    const h = createHarness();
    h.root.render(<div />);
    expect(h.take()).not.toBeNull();
    h.root.render(<div />);
    expect(h.take()).toBeNull();
  });

  it("turns children-as-text into text nodes: arrays join, raw children of a view are text instances", () => {
    const h = createHarness();
    h.root.render(
      <div>
        <span>
          {"a"}
          {1}
          {false}
        </span>
        raw
      </div>,
    );
    expect(h.lines(h.take())).toEqual([
      "create-root n1",
      "create-view n2 in n1",
      'create-text n3 in n2 "a1"',
      'create-text n4 in n2 "raw"',
      // Only a loose string says so: the engine does not count it as an element sibling.
      "prop n4 looseText=true",
      "commit 1",
    ]);
  });

  it("updates a leaf with exactly one set-text and one commit", () => {
    const h = createHarness();
    h.root.render(
      <div>
        <Leaf />
      </div>,
    );
    h.take();
    h.root.flushSync(() => leafSetter.current("b"));
    const commit = h.take();
    expect(h.lines(commit)).toEqual(['set-text n3 "b"', "commit 2"]);
    // Text-only updates never invalidate interaction artifacts.
    expect(commit?.interaction).toBeNull();
  });

  it("updates a text child of a view with one set-text", () => {
    const h = createHarness();
    h.root.render(labelled("one"));
    h.take();
    h.root.render(labelled("two"));
    expect(h.lines(h.take())).toEqual(['set-text n3 "two"', "commit 2"]);
  });

  it("attaches programs only when the class string changes, detaching with an empty source", () => {
    const { policy, compiled, released, retired } = scriptedPolicy();
    const h = createHarness({ classPolicy: policy });
    const render = (className: string | undefined): void =>
      h.root.render(createElement("view", className === undefined ? {} : { className }));
    render("p-1 bogus");
    expect(h.lines(h.take())).toEqual([
      "register p-1",
      "create-root n1",
      "create-view n2 in n1",
      "attach n2 [1] scope 0",
      "commit 1",
    ]);
    render("p-1 bogus");
    expect(h.take()).toBeNull();
    render("p-2");
    expect(h.lines(h.take())).toEqual(["register p-2", "attach n2 [2] scope 0", "commit 2"]);
    expect(released).toEqual(["p-1 bogus"]);
    retired.push(1);
    render(undefined);
    expect(h.lines(h.take())).toEqual(["attach n2 [] scope 0", "retire 1", "commit 3"]);
    expect(compiled).toEqual(["p-1 bogus", "p-2"]);
  });

  it("attaches no programs without a class policy", () => {
    const h = createHarness();
    h.root.render(<div className="anything goes" />);
    expect(h.lines(h.take())).toEqual(["create-root n1", "create-view n2 in n1", "commit 1"]);
  });

  it("opens a theme scope ahead of the attaches it governs and closes it after the detaches", () => {
    const { policy } = scriptedPolicy();
    const h = createHarness({ classPolicy: policy });
    h.root.setThemeScope(4, 0, { "--brand": "red" });
    h.root.render(<div className="p-1" />);
    expect(h.lines(h.take())).toEqual([
      "register p-1",
      "scope 4 in 0 {--brand=red}",
      "create-root n1",
      "create-view n2 in n1",
      "attach n2 [1] scope 0",
      "commit 1",
    ]);
    h.root.removeThemeScope(4);
    h.root.render(null);
    expect(h.lines(h.take())).toEqual(["remove n2 from n1", "delete n2", "unscope 4", "commit 2"]);
  });

  it("emits and removes scalar properties", () => {
    const h = createHarness();
    h.root.render(createElement("view", { label: "a", count: 2 }));
    h.take();
    h.root.render(createElement("view", { label: "b" }));
    expect(h.lines(h.take())).toEqual(["prop n2 label=b", "unprop n2 count", "commit 2"]);
  });

  it("inserts a new keyed child before its next sibling", () => {
    const h = createHarness();
    h.root.render(keyed(["a", "c"]));
    h.take();
    h.root.render(keyed(["a", "b", "c"]));
    expect(h.lines(h.take())).toEqual([
      'create-text n5 in n2 "b"',
      "insert n5 in n2 before n4",
      "commit 2",
    ]);
  });

  it("moves keyed children without recreating them", () => {
    const h = createHarness();
    h.root.render(keyed(["a", "b", "c"]));
    const mirror = new MirrorTree();
    mirror.apply(decode(h.take()));
    h.root.render(keyed(["c", "a", "b"]));
    const commit = h.take();
    const operations = decode(commit);
    expect(operations.some((op) => op.kind === "create-text" || op.kind === "delete")).toBe(false);
    expect(commit?.interaction).toEqual({ mounted: 0, unmounted: 0, moved: 2, updated: 0 });
    mirror.apply(operations);
    expect(mirror.dump()).toBe('root[view[text("c"),text("a"),text("b")]]');
  });

  it("deletes removed keys and creates replaced keys in one commit", () => {
    const h = createHarness();
    h.root.render(keyed(["a", "b", "c"]));
    const mirror = new MirrorTree();
    mirror.apply(decode(h.take()));
    h.root.render(keyed(["d", "b", "e"]));
    const commit = h.take();
    expect(h.lines(commit)).toEqual([
      "remove n3 from n2",
      "delete n3",
      "remove n5 from n2",
      "delete n5",
      'create-text n6 in n2 "d"',
      "insert n6 in n2 before n4",
      'create-text n7 in n2 "e"',
      "commit 2",
    ]);
    expect(commit?.interaction).toEqual({ mounted: 2, unmounted: 2, moved: 0, updated: 0 });
    mirror.apply(decode(commit));
    expect(mirror.dump()).toBe('root[view[text("d"),text("b"),text("e")]]');
  });

  it("deletes a subtree with one remove and one delete and forgets its ids", () => {
    const h = createHarness();
    h.root.render(subtree(true));
    expect(h.take()?.handles.has("9")).toBe(true);
    h.root.render(subtree(false));
    const commit = h.take();
    expect(h.lines(commit)).toEqual(["remove n3 from n2", "delete n3", "commit 2"]);
    expect(commit?.handles.has("9")).toBe(false);
  });

  it("re-keys the id map when the id prop changes", () => {
    const h = createHarness();
    h.root.render(<div id="a" />);
    h.take();
    h.root.render(<div id="b" />);
    const commit = h.take();
    expect([...(commit?.handles.keys() ?? [])]).toEqual(["b"]);
    expect(commit?.interaction).toEqual({ mounted: 0, unmounted: 0, moved: 0, updated: 1 });
  });

  it("counts prop changes beyond className and children as interaction updates", () => {
    const calls: string[] = [];
    const graph: InteractionGraph = {
      mount: (instance: DirectInstance) => calls.push(`mount ${instance.type}`),
      update: (instance: DirectInstance) => calls.push(`update ${instance.type}`),
      unmount: (instance: DirectInstance) => calls.push(`unmount ${instance.type}`),
      snapshot: () => undefined,
    };
    const h = createHarness({ interactionGraph: graph });
    const render = (label: string, className: string): void =>
      h.root.render(
        <div label={label} className={className}>
          <span>x</span>
        </div>,
      );
    render("a", "c1");
    h.take();
    expect(calls).toEqual(["mount view", "mount text"]);
    render("a", "c2");
    h.take();
    expect(calls).toHaveLength(2);
    render("b", "c2");
    expect(h.take()?.interaction?.updated).toBe(1);
    expect(calls.at(-1)).toBe("update view");
    h.root.render(null);
    h.take();
    expect(calls.slice(-2)).toEqual(["unmount text", "unmount view"]);
  });

  it("counts a handler appearing or going away as an interaction update, but not one replacing another", () => {
    const updates: string[] = [];
    const graph: InteractionGraph = {
      mount: () => undefined,
      update: (instance: DirectInstance) => updates.push(instance.type),
      unmount: () => undefined,
      snapshot: () => undefined,
    };
    const h = createHarness({ interactionGraph: graph });
    const render = (props: { onPress?: () => void }): void =>
      h.root.render(createElement("view", props));
    render({ onPress: () => undefined });
    h.take();
    // A fresh closure of the same handler: nothing to send, and no interaction change to publish.
    render({ onPress: () => undefined });
    expect(h.take()).toBeNull();
    expect(updates).toEqual([]);
    render({});
    expect(h.take()?.interaction?.updated).toBe(1);
    render({ onPress: () => undefined });
    expect(h.take()?.interaction?.updated).toBe(1);
    expect(updates).toEqual(["view", "view"]);
  });

  it("rejects portal and catalogue host elements with a clear error", () => {
    for (const type of ["portal", "sytui-catalogue", "sytui-catalogue-slot"]) {
      const h = createHarness();
      h.root.render(createElement("view", null, createElement(type)));
      h.take();
      expect(String(h.errors[0])).toContain(`unsupported React host element ${type}`);
      expect(String(h.errors[0])).toContain("write HTML tags such as <div>");
    }
  });

  it("hides and restores Activity content in place without recreating it", () => {
    const h = createHarness();
    const mirror = new MirrorTree();
    h.root.render(activityTree("visible"));
    mirror.apply(decode(h.take()));
    expect(mirror.dump()).toBe('root[view[text("a"),text("b"),text("z")]]');
    h.root.render(activityTree("hidden"));
    const hidden = h.take();
    expect(h.lines(hidden)).toEqual(["remove n4 from n2", "commit 2"]);
    mirror.apply(decode(hidden));
    expect(mirror.dump()).toBe('root[view[text("a"),text("z")]]');
    h.root.render(activityTree("visible"));
    const shown = h.take();
    expect(h.lines(shown)).toEqual(["insert n4 in n2 before n5", "commit 3"]);
    mirror.apply(decode(shown));
    expect(mirror.dump()).toBe('root[view[text("a"),text("b"),text("z")]]');
    expect(h.errors).toEqual([]);
  });

  it("does not warn about inline styles", () => {
    const warn = vi.spyOn(process, "emitWarning").mockImplementation(() => undefined);
    const h = createHarness({ classPolicy: scriptedPolicy().policy });
    const render = (): void =>
      h.root.render(
        <div>
          <div style={{ width: 3 }} />
          <div style={{ width: 4 }} />
        </div>,
      );
    render();
    const ops = h.lines(h.take());
    // The two styles, and the block display of the element around them.
    expect(ops.filter((line) => line.startsWith("attach "))).toHaveLength(3);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("direct renderer limits and errors", () => {
  it("rejects elements inside text, depth beyond the limit and too many properties", () => {
    const h = createHarness();
    h.root.render(createElement("text", null, createElement("text", null, "nested"), "x"));
    h.take();
    expect(String(h.errors[0])).toContain(
      "<text> holds text only and cannot contain <text>. Put them side by side in a <p> or <div>.",
    );

    const deep = createHarness();
    let tree: ReactElement = <span>leaf</span>;
    for (let level = 0; level <= MAX_DEPTH; level += 1) tree = <div>{tree}</div>;
    deep.root.render(tree);
    deep.take();
    expect(String(deep.errors[0])).toContain("depth");

    const wide = createHarness();
    const props: Record<string, number> = {};
    for (let index = 0; index < 300; index += 1) props[`p${String(index)}`] = index;
    wide.root.render(<div {...props} />);
    wide.take();
    expect(String(wide.errors[0])).toContain("property count");
  });

  it("rejects a non-integer numeric property", () => {
    const h = createHarness();
    h.root.render(createElement("view", { ratio: 0.5 }));
    h.take();
    expect(String(h.errors[0])).toContain("safe integer");
  });

  it("survives StrictMode double rendering with one create per node", () => {
    const h = createHarness();
    h.root.render(
      <StrictMode>
        <div>
          <span>a</span>
        </div>
      </StrictMode>,
    );
    expect(h.lines(h.take())).toEqual([
      "create-root n1",
      "create-view n2 in n1",
      'create-text n3 in n2 "a"',
      "commit 1",
    ]);
  });

  it("notifies subscribers when React commits changes, and not after unsubscribe", () => {
    const h = createHarness();
    const listener = vi.fn<() => void>();
    const off = h.root.subscribe(listener);
    h.root.render(<div />);
    expect(listener).toHaveBeenCalledTimes(1);
    off();
    h.root.render(<div label="x" />);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("disposes with a delete-root commit after pending operations", () => {
    const h = createHarness();
    h.root.render(<div />);
    const commit = h.root.dispose();
    expect(h.lines(commit)).toEqual([
      "create-root n1",
      "create-view n2 in n1",
      "delete n1",
      "commit 1",
    ]);
    expect(h.take()).toBeNull();
  });
});
