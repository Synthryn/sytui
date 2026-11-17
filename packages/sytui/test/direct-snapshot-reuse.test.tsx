import { Suspense, createElement, use, type ReactElement, type ReactNode } from "react";
import { describe, expect, it } from "vitest";
import type { InputInteractionArtifactSnapshot } from "../src/host/index.ts";
import { buildSnapshot } from "../src/direct-interaction-snapshot.ts";
import { createFixture, defined, h, type DirectFixture } from "./direct-events-helpers.ts";

interface Published {
  /** What the graph built, reusing its previous build. */
  readonly reused: InputInteractionArtifactSnapshot;
  /** The same tree built with nothing to reuse. */
  readonly fresh: InputInteractionArtifactSnapshot;
}

let revision = 0n;

/** Commits `element` and builds its snapshot both ways; `tamper` runs between the commit and the builds. */
function publish(fixture: DirectFixture, element: ReactElement, tamper?: () => void): Published {
  fixture.root.render(element);
  fixture.root.take();
  tamper?.();
  revision += 1n;
  const reused = fixture.graph.snapshot(revision, 1n);
  const { snapshot: fresh } = buildSnapshot(
    {
      top: fixture.graph.roots(),
      mounted: (instance) => fixture.graph.resolve(instance.handle.node) === instance,
      focused: fixture.graph.focusedNode(),
    },
    revision,
    1n,
  );
  return { reused, fresh };
}

function names(snapshot: InputInteractionArtifactSnapshot): string[] {
  return snapshot.accessibility.nodes.map((node) => node.name);
}

const press = (): void => undefined;

function button(label: string, props: Record<string, unknown> = {}): ReactElement {
  return h("view", { key: label, onPress: press, ...props }, h("text", null, label));
}

/** A tree with a subtree no test touches (`Aside`) next to the one under test. */
function page(...children: ReactNode[]): ReactElement {
  return h(
    "view",
    null,
    h("view", { key: "aside", role: "group", "aria-label": "Aside" }, button("Keep")),
    h("view", { key: "main" }, ...children),
  );
}

/** A tree the random sequence edits; it renders as views (overlays when layered) with text leaves. */
interface Spec {
  readonly key: string;
  props: Record<string, unknown>;
  text: string | null;
  children: Spec[];
}

type Random = (below: number) => number;

function createRandom(seed: number): Random {
  let state = seed;
  return (below) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fff_ffff;
    return state % below;
  };
}

function randomProps(random: Random): Record<string, unknown> {
  return {
    ...(random(2) === 0 ? { onPress: press } : {}),
    ...(random(5) === 0 ? { isDisabled: true } : {}),
    ...(random(4) === 0 ? { tabIndex: random(2) - 1 } : {}),
    ...(random(6) === 0 ? { "aria-label": `label ${String(random(4))}` } : {}),
    ...(random(8) === 0 ? { role: "group" } : {}),
    ...(random(9) === 0 ? { "aria-labelledby": `id-${String(random(6))}` } : {}),
    ...(random(5) === 0 ? { id: `id-${String(random(6))}` } : {}),
    ...(random(7) === 0 ? { className: `p-${String(random(3))}` } : {}),
  };
}

let specKeys = 0;

function makeSpec(random: Random, depth: number): Spec {
  specKeys += 1;
  const leaf = depth >= 3 || random(3) === 0;
  return {
    key: `k${String(specKeys)}`,
    props: randomProps(random),
    text: leaf ? `t${String(random(5))}` : null,
    children: leaf ? [] : Array.from({ length: 1 + random(3) }, () => makeSpec(random, depth + 1)),
  };
}

function specElement(spec: Spec): ReactElement {
  return h(
    spec.props.layer === undefined ? "view" : "overlay",
    { key: spec.key, ...spec.props },
    ...(spec.text === null ? spec.children.map(specElement) : [h("text", null, spec.text)]),
  );
}

function specsOf(spec: Spec): Spec[] {
  return [spec, ...spec.children.flatMap(specsOf)];
}

/** One random edit: props, text, mount, unmount, reorder, modal layer, move, or a handler swap. */
function editSpec(tree: Spec, random: Random): void {
  const specs = specsOf(tree);
  const containers = specs.filter((spec) => spec.text === null);
  const target = defined(specs[1 + random(specs.length - 1)] ?? specs[0], "a node");
  const parent = defined(containers[random(containers.length)], "a container");
  const edit = random(8);
  if (edit === 0) target.props = randomProps(random);
  else if (edit === 1 && target.text !== null) target.text = `t${String(random(5))}`;
  else if (edit === 2) {
    parent.children.splice(random(parent.children.length + 1), 0, makeSpec(random, 2));
  } else if (edit === 3 && parent.children.length > 1) {
    parent.children.splice(random(parent.children.length), 1);
  } else if (edit === 4) parent.children.reverse();
  else if (edit === 5 && target.text === null) {
    target.props = target.props.layer === undefined ? { layer: "modal" } : {};
  } else if (edit === 6 && parent !== tree && parent.children.length > 1) {
    // Under another parent React moves nothing: it unmounts and mounts.
    tree.children.push(...parent.children.splice(0, 1));
  } else target.props = { ...target.props, onPress: (): void => undefined };
}

/** Suspends while `pending`, which hides the mounted siblings inside its boundary. */
function Gate(props: { readonly pending: boolean }): null {
  if (props.pending) use(NEVER);
  return null;
}

const NEVER = new Promise<never>(() => undefined);

const treeRenamesAnElementLabelled = (label: string): ReactElement =>
  page(
    h("view", { key: "label" }, h("text", { id: "label" }, label)),
    h("view", { key: "field" }, h("input", { "aria-labelledby": "label" })),
  );

const treeRebuildsAnUntouchedSubtree = (props: Record<string, unknown>): ReactElement =>
  page(h("overlay", { key: "layer", ...props }, h("view", null, button("Inner"))));

const treeRenamesTheAncestorsNamed = (label: string): ReactElement =>
  page(h("view", { key: "x", onPress: press }, h("view", null, h("text", null, label))));

describe("interaction snapshot reuse between builds", () => {
  it("copies a subtree nothing stamped without reading it again", () => {
    const fixture = createFixture();
    const first = publish(fixture, page(button("One")));
    const keep = defined(
      first.reused.accessibility.nodes.find((node) => node.name === "Keep"),
      "the Keep button",
    );
    const instance = defined(fixture.graph.resolve(BigInt(keep.id)), "the Keep instance");
    const second = publish(fixture, page(button("One"), button("Two")), () => {
      // Behind the sink's back: no stamp, so the build must not look at the instance.
      instance.props = { ...instance.props, isDisabled: true };
    });
    expect(names(second.reused)).toEqual(["Aside", "Keep", "One", "Two"]);
    expect(second.reused.targets.find((target) => target.nodeId === BigInt(keep.id))).toBe(
      first.reused.targets.find((target) => target.nodeId === BigInt(keep.id)),
    );
    expect(names(second.fresh)).toEqual(["Aside", "One", "Two"]);
  });

  it("rebuilds an element whose state prop changed", () => {
    const fixture = createFixture();
    publish(fixture, page(button("One"), button("Two")));
    const { reused, fresh } = publish(
      fixture,
      page(button("One", { isDisabled: true }), button("Two")),
    );
    expect(reused).toEqual(fresh);
    expect(reused.targets.filter((target) => target.disabled)).toHaveLength(1);
    expect(reused.bindings).toHaveLength(2);
  });

  it("keeps every list when only a class string changed", () => {
    const fixture = createFixture();
    const first = publish(fixture, page(button("One", { className: "p-1" })));
    const { reused, fresh } = publish(fixture, page(button("One", { className: "p-2" })));
    expect(reused).toEqual(fresh);
    expect(reused.targets).toBe(first.reused.targets);
    expect(reused.bindings).toBe(first.reused.bindings);
    expect(reused.focusOrder).toBe(first.reused.focusOrder);
    expect(reused.accessibility.nodes).toBe(first.reused.accessibility.nodes);
  });

  it("rebuilds an element that gains or loses its press handler, and not one whose handler was swapped", () => {
    const fixture = createFixture();
    const first = publish(fixture, page(h("view", { key: "x" }, h("text", null, "Plain"))));
    expect(first.reused.bindings).toHaveLength(1);
    const gained = publish(
      fixture,
      page(h("view", { key: "x", onPress: press }, h("text", null, "Plain"))),
    );
    expect(gained.reused).toEqual(gained.fresh);
    expect(names(gained.reused)).toEqual(["Aside", "Keep", "Plain"]);
    const swapped = publish(
      fixture,
      page(h("view", { key: "x", onPress: (): void => undefined }, h("text", null, "Plain"))),
    );
    expect(swapped.reused).toEqual(swapped.fresh);
    expect(swapped.reused.bindings).toBe(gained.reused.bindings);
    const lost = publish(fixture, page(h("view", { key: "x" }, h("text", null, "Plain"))));
    expect(lost.reused).toEqual(lost.fresh);
    expect(lost.reused.bindings).toHaveLength(1);
  });

  it("renames the ancestors named from a text that changed", () => {
    const fixture = createFixture();
    publish(fixture, treeRenamesTheAncestorsNamed("Save"));
    const { reused, fresh } = publish(fixture, treeRenamesTheAncestorsNamed("Send"));
    expect(reused).toEqual(fresh);
    expect(names(reused)).toEqual(["Aside", "Keep", "Send"]);
  });

  it("follows a mount and an unmount inside a parent whose props did not change", () => {
    const fixture = createFixture();
    publish(fixture, page(button("One"), button("Two")));
    const mounted = publish(fixture, page(button("One"), button("Mid"), button("Two")));
    expect(mounted.reused).toEqual(mounted.fresh);
    expect(names(mounted.reused)).toEqual(["Aside", "Keep", "One", "Mid", "Two"]);
    const unmounted = publish(fixture, page(button("Mid"), button("Two")));
    expect(unmounted.reused).toEqual(unmounted.fresh);
    expect(names(unmounted.reused)).toEqual(["Aside", "Keep", "Mid", "Two"]);
    expect(unmounted.reused.focusOrder).toHaveLength(3);
  });

  it("follows a reorder and a move to another parent", () => {
    const fixture = createFixture();
    publish(fixture, page(button("One"), button("Two"), button("Three")));
    const reordered = publish(fixture, page(button("Three"), button("One"), button("Two")));
    expect(reordered.reused).toEqual(reordered.fresh);
    expect(names(reordered.reused)).toEqual(["Aside", "Keep", "Three", "One", "Two"]);
    const nested = publish(
      fixture,
      page(button("Three"), h("view", { key: "box" }, button("Four")), button("Two")),
    );
    expect(nested.reused).toEqual(nested.fresh);
  });

  it("rebuilds an untouched subtree when the ancestry it was built under changed", () => {
    const fixture = createFixture();
    publish(fixture, treeRebuildsAnUntouchedSubtree({ layer: "popover" }));
    const relayered = publish(fixture, treeRebuildsAnUntouchedSubtree({ layer: "chrome" }));
    expect(relayered.reused).toEqual(relayered.fresh);
    const named = publish(
      fixture,
      treeRebuildsAnUntouchedSubtree({ layer: "chrome", role: "group", "aria-label": "Box" }),
    );
    expect(named.reused).toEqual(named.fresh);
    const box = defined(
      named.reused.accessibility.nodes.find((node) => node.name === "Box"),
      "the Box group",
    );
    expect(named.reused.accessibility.nodes.find((node) => node.name === "Inner")?.parentId).toBe(
      box.id,
    );
  });

  it("builds a subtree again when it is shown after a build that left it out", () => {
    const fixture = createFixture();
    const treeBuildsASubtreeAgain = (pending: boolean, ...lead: ReactNode[]): ReactElement =>
      page(
        ...lead,
        createElement(
          Suspense,
          { key: "boundary", fallback: h("text", null, "wait") },
          h("view", { key: "content" }, h("view", null, button("One")), button("Two")),
          createElement(Gate, { pending }),
        ),
      );
    publish(fixture, treeBuildsASubtreeAgain(false));
    const hidden = publish(fixture, treeBuildsASubtreeAgain(true, button("Lead")));
    expect(hidden.reused).toEqual(hidden.fresh);
    expect(names(hidden.reused)).toEqual(["Aside", "Keep", "Lead"]);
    const shown = publish(fixture, treeBuildsASubtreeAgain(false, button("Lead")));
    expect(shown.reused).toEqual(shown.fresh);
    expect(names(shown.reused)).toEqual(["Aside", "Keep", "Lead", "One", "Two"]);
  });

  it("renames an element labelled by an element elsewhere whose text changed", () => {
    const fixture = createFixture();
    publish(fixture, treeRenamesAnElementLabelled("Email"));
    // The label names nothing by itself, so only the reference makes this change visible.
    const { reused, fresh } = publish(fixture, treeRenamesAnElementLabelled("Address"));
    expect(reused).toEqual(fresh);
    expect(names(reused)).toEqual(["Aside", "Keep", "Address"]);
  });

  it("keeps a modal's focus scope in step with its members", () => {
    const fixture = createFixture();
    const treeKeepsAModalS = (...members: ReactNode[]): ReactElement =>
      page(button("Under"), h("overlay", { key: "modal", layer: "modal" }, ...members));
    publish(fixture, treeKeepsAModalS(button("Yes")));
    const { reused, fresh } = publish(fixture, treeKeepsAModalS(button("Yes"), button("No")));
    expect(reused).toEqual(fresh);
    expect(reused.focusScopes.find((scope) => scope.modal === true)?.nodeIds).toHaveLength(2);
    const closed = publish(fixture, page(button("Under")));
    expect(closed.reused).toEqual(closed.fresh);
    expect(closed.reused.focusScopes).toHaveLength(1);
  });

  it("matches a build from nothing after every step of a random edit sequence", () => {
    const random = createRandom(0x5eed);
    const treeMatchesABuildFrom: Spec = {
      key: "root",
      props: {},
      text: null,
      children: [makeSpec(random, 1), makeSpec(random, 1)],
    };
    const fixture = createFixture();
    publish(fixture, specElement(treeMatchesABuildFrom));
    for (let step = 0; step < 300; step += 1) {
      editSpec(treeMatchesABuildFrom, random);
      const { reused, fresh } = publish(fixture, specElement(treeMatchesABuildFrom));
      expect(reused, `step ${String(step)}`).toEqual(fresh);
    }
  });
});
