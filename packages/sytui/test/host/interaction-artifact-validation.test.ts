import { CommandRegistry } from "../../src/core/interaction-commands.ts";
import { EventDispatcher } from "../../src/core/interaction-events.ts";
import { FocusManager } from "../../src/core/interaction-focus.ts";
import { HitTester, type HitRegion } from "../../src/core/interaction-pointer.ts";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ArtifactValidationMemo,
  validateArtifactSnapshot,
  type InputInteractionArtifactLimits,
  type InputInteractionArtifactPreparation,
  type InputInteractionArtifactSnapshot,
} from "../../src/host/interaction-artifacts.ts";
import { spyOnRegistryReplacements } from "../support/spies.ts";
import { freezeArtifactSnapshot } from "../../src/host/interaction-artifact-sharing.ts";
import { InputInteractionHost } from "../../src/host/interaction-host.ts";
import {
  applyArtifactRegistries,
  type InputInteractionRegistries,
} from "../../src/host/interaction-publication.ts";
import { replacementValidations } from "../../src/core/interaction-prepared-private.ts";
import { artifacts, target } from "./native-interaction-fixtures.ts";

const limits: InputInteractionArtifactLimits = {
  maxBindings: 16,
  maxCommands: 16,
  maxRegions: 8,
  maxScopes: 4,
  maxTargets: 16,
  rootScopeId: "root",
};

const region = (id: bigint, owner = id, paintOrder = Number(id)): HitRegion => ({
  targetId: id,
  ownerId: owner,
  rect: { column: Number(id) * 4, row: 0, width: 4, height: 2 },
  layer: "content",
  paintOrder,
  visible: true,
  pointerEvents: "auto",
});

type Mutation = (source: InputInteractionArtifactSnapshot) => InputInteractionArtifactSnapshot;

const mutations: Readonly<Record<string, Mutation>> = {
  "adds a valid target": (source) => ({
    ...source,
    parents: [...source.parents, { childId: 3n, parentId: null }],
    targets: [...source.targets, target(3n)],
  }),
  "adds a valid hit region": (source) => ({
    ...source,
    hitRegions: [...source.hitRegions, region(3n)],
    parents: [...source.parents, { childId: 3n, parentId: null }],
    targets: [...source.targets, target(3n)],
  }),
  "moves a hit region": (source) => ({
    ...source,
    hitRegions: [{ ...region(1n), rect: { column: 20, row: 3, width: 4, height: 2 } }],
  }),
  "hit region for an unknown target": (source) => ({
    ...source,
    hitRegions: [...source.hitRegions, region(9n)],
  }),
  "hit region whose owner is not an ancestor": (source) => ({
    ...source,
    hitRegions: [region(1n, 2n)],
  }),
  "hit region with a negative paint order": (source) => ({
    ...source,
    hitRegions: [...source.hitRegions, region(1n, 1n, -1)],
  }),
  "too many hit regions": (source) => ({
    ...source,
    hitRegions: Array.from({ length: 9 }, (_, index) => region(1n, 1n, index)),
  }),
  "focus order with an unknown target": (source) => ({ ...source, focusOrder: [1n, 7n] }),
  "focus order with a duplicate": (source) => ({ ...source, focusOrder: [1n, 1n] }),
  "focus scope on a disabled target": (source) => ({
    ...source,
    targets: [{ ...target(1n), disabled: true }, target(2n)],
  }),
  "binding for an unknown target": (source) => ({
    ...source,
    bindings: source.bindings.map((binding) => ({ ...binding, targetId: 42n })),
  }),
  "duplicate target": (source) => ({
    ...source,
    targets: [...source.targets, target(2n)],
  }),
  "parent record that disagrees with its target": (source) => ({
    ...source,
    parents: [
      { childId: 1n, parentId: 2n },
      { childId: 2n, parentId: null },
    ],
  }),
  "unknown scene revision": (source) => ({ ...source, sceneRevision: "01" }),
};

function mutation(name: string): Mutation {
  const found = mutations[name];
  if (found === undefined) throw new Error(`unknown mutation ${name}`);
  return found;
}

function warmedMemo(): { memo: ArtifactValidationMemo; first: InputInteractionArtifactSnapshot } {
  const memo = new ArtifactValidationMemo();
  const first = freezeArtifactSnapshot(artifacts());
  expect(validateArtifactSnapshot(first, limits, memo).ok).toBe(true);
  return { memo, first };
}

describe("incremental artifact validation", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each(Object.entries(mutations))(
    "reaches the full path's verdict when it %s",
    (_name, mutate) => {
      const { memo, first } = warmedMemo();
      const next = freezeArtifactSnapshot(mutate(artifacts()), first);

      const incremental = validateArtifactSnapshot(next, limits, memo);
      const full = validateArtifactSnapshot(next, limits);

      expect(incremental).toEqual(full);
      // The memo may never turn a rejected snapshot into an accepted one afterwards.
      expect(validateArtifactSnapshot(next, limits, memo)).toEqual(full);
    },
  );

  it("accepts and rejects at least one of the mutations, so the comparison is not vacuous", () => {
    const { first } = warmedMemo();
    const verdicts = Object.values(mutations).map(
      (mutate) =>
        validateArtifactSnapshot(freezeArtifactSnapshot(mutate(artifacts()), first), limits).ok,
    );
    expect(verdicts).toContain(true);
    expect(verdicts).toContain(false);
  });

  it("hands the hit tester only the regions it has not validated before", () => {
    const { memo, first } = warmedMemo();
    const { regions: replace } = spyOnRegistryReplacements();
    const next = freezeArtifactSnapshot(mutation("adds a valid hit region")(artifacts()), first);

    expect(validateArtifactSnapshot(next, limits, memo).ok).toBe(true);

    expect(replace).toHaveBeenCalledTimes(1);
    expect(replace.mock.calls[0]?.[0]).toHaveLength(1);
    expect(next.hitRegions[0]).toBe(first.hitRegions[0]);
  });

  it("validates an unchanged publication without touching any registry", () => {
    const { memo, first } = warmedMemo();
    const { regions: replace } = spyOnRegistryReplacements();
    const again = freezeArtifactSnapshot(artifacts(), first);

    expect(again.hitRegions).toBe(first.hitRegions);
    expect(validateArtifactSnapshot(again, limits, memo).ok).toBe(true);
    expect(replace).toHaveBeenCalledWith([]);
  });

  it("never trusts a mutable array just because it was validated once", () => {
    const memo = new ArtifactValidationMemo();
    const hitRegions: HitRegion[] = [...artifacts().hitRegions];
    const mutable = { ...artifacts(), hitRegions };
    expect(validateArtifactSnapshot(mutable, limits, memo).ok).toBe(true);
    hitRegions.push(region(9n));

    expect(validateArtifactSnapshot(mutable, limits, memo)).toEqual(
      validateArtifactSnapshot(mutable, limits),
    );
    expect(validateArtifactSnapshot(mutable, limits, memo).ok).toBe(false);
  });
});

/** What native projection hands back: the producer's arrays with clipped hit geometry. */
function projected(
  producer: InputInteractionArtifactSnapshot,
  changes: Partial<InputInteractionArtifactSnapshot> = {},
): InputInteractionArtifactSnapshot {
  return {
    ...producer,
    hitRegions: producer.hitRegions.map((entry) => ({ ...entry, clipRect: entry.rect })),
    ...changes,
  };
}

function preparation(
  host: InputInteractionHost,
  snapshot: InputInteractionArtifactSnapshot,
): InputInteractionArtifactPreparation {
  const result = host.prepareArtifacts(snapshot);
  if (!result.ok) throw new Error(result.error.operation);
  return result.value;
}

const prepared = (
  host: InputInteractionHost,
  snapshot: InputInteractionArtifactSnapshot,
): InputInteractionArtifactSnapshot => preparation(host, snapshot).artifacts;

function pageSwitch(): {
  host: InputInteractionHost;
  producer: InputInteractionArtifactSnapshot;
} {
  const host = new InputInteractionHost({
    commands: new CommandRegistry(),
    dispatcher: new EventDispatcher(),
    focus: new FocusManager(),
    hitTester: new HitTester(),
  });
  expect(host.replaceArtifacts(artifacts())).toEqual({ ok: true, value: true });
  const producer = freezeArtifactSnapshot({
    ...artifacts(),
    bindings: artifacts().bindings.map((binding) => ({ ...binding, id: "open" })),
    focusOrder: [3n, 4n],
    focusScopes: [{ id: "root", nodeIds: [3n, 4n] }],
    hitRegions: [region(3n), region(4n)],
    parents: [
      { childId: 3n, parentId: null },
      { childId: 4n, parentId: null },
    ],
    targets: [target(3n), target(4n)],
  });
  return { host, producer };
}

describe("the producer and projected publications of one frame", () => {
  afterEach(() => vi.restoreAllMocks());

  /** A host showing the fixture page, and the producer snapshot of a page with all new nodes. */

  it("validates the projected snapshot only where it differs from the producer's", () => {
    const { host, producer } = pageSwitch();
    const first = prepared(host, producer);
    const { targets, commands, scopes, regions } = spyOnRegistryReplacements();

    const second = prepared(host, projected(producer));

    expect(second.targets).toBe(first.targets);
    expect(second.parents).toBe(first.parents);
    expect(second.bindings).toBe(first.bindings);
    expect(second.focusScopes).toBe(first.focusScopes);
    expect(second.focusOrder).toBe(first.focusOrder);
    expect(targets).not.toHaveBeenCalled();
    expect(commands).not.toHaveBeenCalled();
    expect(scopes).not.toHaveBeenCalled();
    expect(regions).toHaveBeenCalledTimes(1);
    expect(regions.mock.calls[0]?.[0]).toEqual(second.hitRegions);
    expect(second.hitRegions[0]?.clipRect).toEqual(region(3n).rect);
  });

  it("publishes the projected snapshot, not the producer's, when it commits", () => {
    const { host, producer } = pageSwitch();
    prepared(host, producer);

    expect(host.commitArtifacts(preparation(host, projected(producer)))).toEqual({
      ok: true,
      value: true,
    });

    expect(host.artifacts).toEqual(freezeArtifactSnapshot(projected(producer)));
    expect(Object.isFrozen(host.artifacts?.targets)).toBe(true);
  });

  it("validates a target the projection changed", () => {
    const { host, producer } = pageSwitch();
    const first = prepared(host, producer);
    const { targets } = spyOnRegistryReplacements();
    const hidden = { ...target(4n), focusable: false, visible: false };

    const second = prepared(
      host,
      projected(producer, {
        focusOrder: [3n],
        focusScopes: [{ id: "root", nodeIds: [3n] }],
        targets: [...first.targets.slice(0, 1), hidden],
      }),
    );

    expect(second.targets).not.toBe(first.targets);
    expect(second.targets[0]).toBe(first.targets[0]);
    expect(second.targets[1]).toEqual(hidden);
    expect(targets).toHaveBeenCalledTimes(1);
  });

  it("rejects a projected snapshot that is invalid where it differs", () => {
    const { host, producer } = pageSwitch();
    prepared(host, producer);

    expect(
      host.prepareArtifacts(projected(producer, { hitRegions: [region(3n, 4n)] })),
    ).toMatchObject({ ok: false, error: { code: "interaction-hit-test-invalid" } });
    expect(
      host.prepareArtifacts(
        projected(producer, { targets: [target(3n), { ...target(4n), focusable: false }] }),
      ),
    ).toMatchObject({ ok: false, error: { code: "interaction-focus-invalid" } });
  });
});

function registries(): InputInteractionRegistries {
  return {
    commands: new CommandRegistry(),
    dispatcher: new EventDispatcher(),
    focus: new FocusManager(),
    hitTester: new HitTester(),
  };
}

describe("the registries of a host that prepared a publication", () => {
  it("adopt what the preparation validated instead of validating it again", () => {
    const owned = registries();
    const host = new InputInteractionHost(owned);
    const before = { ...replacementValidations };
    const staged = preparation(host, artifacts());
    const validated = { ...replacementValidations };
    expect(validated).toEqual({
      commands: before.commands + 1,
      hitRegions: before.hitRegions + 2,
      targets: before.targets + 1,
    });

    expect(host.commitArtifacts(staged)).toEqual({ ok: true, value: true });

    expect(replacementValidations).toEqual(validated);
    expect(owned.dispatcher.getTarget(2n)).toEqual(target(2n));
    expect(owned.commands.get("activate")).toMatchObject({ title: "Activate" });
    expect(owned.hitTester.hitTest(9, 1)).toMatchObject({ ok: true, value: { targetId: 2n } });
  });

  it("validate a snapshot no preparation vouched for, and refuse it when it is malformed", () => {
    const owned = registries();
    const before = { ...replacementValidations };

    expect(applyArtifactRegistries(owned, artifacts())).toEqual({ ok: true, value: true });
    expect(replacementValidations).toEqual({
      commands: before.commands + 1,
      hitRegions: before.hitRegions + 2,
      targets: before.targets + 1,
    });

    expect(
      applyArtifactRegistries(owned, {
        ...artifacts(),
        hitRegions: [{ ...region(1n), paintOrder: -1 }],
      }),
    ).toMatchObject({ ok: false, error: { code: "interaction-hit-test-invalid" } });
    expect(
      applyArtifactRegistries(owned, { ...artifacts(), targets: [target(1n), target(1n)] }),
    ).toMatchObject({ ok: false, error: { code: "interaction-target-invalid" } });
  });

  it("validate again what was prepared for registries with other limits", () => {
    const host = new InputInteractionHost(registries());
    const staged = preparation(host, artifacts());
    const before = { ...replacementValidations };
    const smaller: InputInteractionRegistries = {
      ...registries(),
      commands: new CommandRegistry({ maxCommands: 8 }),
      dispatcher: new EventDispatcher({ maxTargets: 1 }),
    };

    expect(applyArtifactRegistries(smaller, staged.artifacts)).toMatchObject({
      ok: false,
      error: { code: "interaction-limit-exceeded" },
    });
    expect(replacementValidations).toEqual({
      ...before,
      commands: before.commands + 1,
      targets: before.targets + 1,
    });
  });
});
