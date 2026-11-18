import { describe, expect, it } from "vitest";

import { CommandRegistry } from "../../src/core/interaction-commands.ts";
import { EventDispatcher, type InteractionTarget } from "../../src/core/interaction-events.ts";
import { HitTester, type HitRegion } from "../../src/core/interaction-pointer.ts";
import { type CommandDefinition } from "../../src/core/interaction-shared.ts";
import {
  DEEP_FROZEN,
  replacementValidations,
} from "../../src/core/interaction-prepared-private.ts";

/** Freeze `value` all the way down and vouch for it, as the host does for a publication. */
function deepFrozen<Value>(value: Value): Value {
  if (typeof value !== "object" || value === null) return value;
  for (const child of Object.values(value)) deepFrozen(child);
  DEEP_FROZEN.add(value);
  return Object.freeze(value);
}

const target = (nodeId: bigint, parentId: bigint | null = null): InteractionTarget => ({
  nodeId,
  parentId,
  layer: "content",
  visible: true,
  pointerEvents: "auto",
  focusable: true,
  disabled: false,
});

const region = (targetId: bigint, column = Number(targetId) * 4): HitRegion => ({
  targetId,
  ownerId: targetId,
  rect: { column, row: 0, width: 4, height: 2 },
  layer: "content",
  paintOrder: Number(targetId),
  visible: true,
  pointerEvents: "auto",
});

const command = (id: string, key: string): CommandDefinition => ({
  id,
  title: id,
  source: "focused-component",
  keyboardRoutes: [{ keys: [{ key }] }],
});

describe("a replacement prepared from deeply frozen data", () => {
  it("is adopted by a dispatcher with the same limit without a second validation", () => {
    const targets = deepFrozen([target(1n), target(2n, 1n)]);
    const before = replacementValidations.targets;
    expect(new EventDispatcher().replaceTargets(targets).ok).toBe(true);
    expect(replacementValidations.targets).toBe(before + 1);

    const dispatcher = new EventDispatcher();
    expect(dispatcher.replaceTargets(targets)).toEqual({ ok: true, value: true });
    expect(dispatcher.replaceTargets(targets)).toEqual({ ok: true, value: true });

    expect(replacementValidations.targets).toBe(before + 1);
    expect(dispatcher.getTarget(2n)).toEqual(target(2n, 1n));
  });

  it("is validated again by a dispatcher whose limit differs, which refuses what exceeds it", () => {
    const targets = deepFrozen([target(1n), target(2n)]);
    expect(new EventDispatcher().replaceTargets(targets).ok).toBe(true);
    const before = replacementValidations.targets;

    expect(new EventDispatcher({ maxTargets: 1 }).replaceTargets(targets)).toMatchObject({
      ok: false,
      error: { code: "interaction-limit-exceeded" },
    });
    expect(replacementValidations.targets).toBe(before + 1);
  });

  it("keeps listeners and re-reads nothing when a dispatcher is handed the array it holds", () => {
    const targets = deepFrozen([target(1n)]);
    const dispatcher = new EventDispatcher();
    expect(dispatcher.replaceTargets(targets).ok).toBe(true);
    const heard: string[] = [];
    expect(dispatcher.addListener(1n, "target", (event) => void heard.push(event.kind)).ok).toBe(
      true,
    );

    expect(dispatcher.replaceTargets(targets)).toEqual({ ok: true, value: true });
    expect(dispatcher.dispatch(1n, { kind: "programmatic", commandId: "ping" }).ok).toBe(true);
    expect(heard).toEqual(["programmatic"]);

    // Anything else that changes the targets ends the shortcut.
    expect(dispatcher.unregisterTarget(1n).ok).toBe(true);
    expect(dispatcher.replaceTargets(targets).ok).toBe(true);
    expect(dispatcher.getTarget(1n)).toEqual(target(1n));
  });

  it("validates each hit region once across testers and re-validates none it has seen", () => {
    const kept = deepFrozen(region(1n));
    const first = deepFrozen([kept, region(2n)]);
    const before = replacementValidations.hitRegions;
    expect(new HitTester().replace(first).ok).toBe(true);
    expect(replacementValidations.hitRegions).toBe(before + 2);

    const tester = new HitTester({ maxRegions: 8 });
    expect(tester.replace(first)).toEqual({ ok: true, value: true });
    expect(replacementValidations.hitRegions).toBe(before + 2);
    expect(tester.hitTest(9, 1)).toMatchObject({ ok: true, value: { targetId: 2n } });

    // A new array sharing one frozen region validates only the region that is new.
    const second = deepFrozen([kept, region(3n)]);
    expect(tester.replace(second).ok).toBe(true);
    expect(replacementValidations.hitRegions).toBe(before + 3);
    expect(tester.hitTest(9, 1)).toEqual({ ok: true, value: null });
    expect(tester.hitTest(13, 1)).toMatchObject({ ok: true, value: { targetId: 3n } });
  });

  it("still applies each tester's own region limit to prepared regions", () => {
    const regions = deepFrozen([region(1n), region(2n)]);
    expect(new HitTester().replace(regions).ok).toBe(true);

    expect(new HitTester({ maxRegions: 1 }).replace(regions)).toMatchObject({
      ok: false,
      error: { code: "interaction-limit-exceeded" },
    });
  });

  it("is adopted by a command registry with the same limits, each with its own routes", () => {
    const definitions = deepFrozen([command("open", "o"), command("close", "c")]);
    const before = replacementValidations.commands;
    expect(new CommandRegistry().replace(definitions).ok).toBe(true);
    expect(replacementValidations.commands).toBe(before + 1);

    const adopted = new CommandRegistry();
    const other = new CommandRegistry();
    expect(adopted.replace(definitions)).toEqual({ ok: true, value: true });
    expect(other.replace(definitions)).toEqual({ ok: true, value: true });
    expect(replacementValidations.commands).toBe(before + 1);

    const validated = new CommandRegistry();
    expect(validated.replace([command("open", "o"), command("close", "c")]).ok).toBe(true);
    expect(adopted.list()).toEqual(validated.list());
    expect(adopted.legend()).toEqual(validated.legend());
    expect(adopted.diagnostics()).toEqual(validated.diagnostics());
    expect(adopted.inspect()).toEqual(validated.inspect());

    // Adopting registries share the validated commands, never their mutable route indexes.
    expect(adopted.unregister("open").ok).toBe(true);
    expect(adopted.register(command("save", "c"))).toMatchObject({
      ok: false,
      error: { code: "interaction-command-conflict" },
    });
    expect(other.inspect()).toEqual(validated.inspect());
    const later = new CommandRegistry();
    expect(later.replace(definitions).ok).toBe(true);
    expect(later.list()).toEqual(validated.list());
  });

  it("is validated again by a command registry whose limits differ", () => {
    const definitions = deepFrozen([command("open", "o"), command("close", "c")]);
    expect(new CommandRegistry().replace(definitions).ok).toBe(true);
    const before = replacementValidations.commands;

    expect(new CommandRegistry({ maxCommands: 1 }).replace(definitions)).toMatchObject({
      ok: false,
      error: { code: "interaction-limit-exceeded" },
    });
    expect(replacementValidations.commands).toBe(before + 1);
  });
});

describe("a replacement that was not prepared", () => {
  it("is validated by every registry, frozen or not, and refused when malformed", () => {
    const targets = Object.freeze([Object.freeze(target(1n))]);
    const regions = Object.freeze([Object.freeze(region(1n))]);
    const definitions = Object.freeze([Object.freeze(command("open", "o"))]);
    const before = { ...replacementValidations };
    for (let round = 0; round < 2; round += 1) {
      expect(new EventDispatcher().replaceTargets(targets).ok).toBe(true);
      expect(new HitTester().replace(regions).ok).toBe(true);
      expect(new CommandRegistry().replace(definitions).ok).toBe(true);
    }
    expect(replacementValidations).toEqual({
      commands: before.commands + 2,
      hitRegions: before.hitRegions + 2,
      targets: before.targets + 2,
    });

    expect(new EventDispatcher().replaceTargets([target(1n, 2n), target(2n, 1n)])).toMatchObject({
      ok: false,
      error: { code: "interaction-target-invalid" },
    });
    expect(new HitTester().replace([{ ...region(1n), paintOrder: -1 }])).toMatchObject({
      ok: false,
      error: { code: "interaction-hit-test-invalid" },
    });
    expect(
      new CommandRegistry().replace([command("open", "o"), command("open", "p")]),
    ).toMatchObject({ ok: false, error: { code: "interaction-command-invalid" } });
  });

  it("re-reads a mutable array a dispatcher and a tester were already given", () => {
    const targets = [target(1n)];
    const regions = [region(1n)];
    const dispatcher = new EventDispatcher();
    const tester = new HitTester();
    expect(dispatcher.replaceTargets(targets).ok).toBe(true);
    expect(tester.replace(regions).ok).toBe(true);

    targets.push(target(2n));
    regions.push({ ...region(2n), paintOrder: -1 });

    expect(dispatcher.replaceTargets(targets).ok).toBe(true);
    expect(dispatcher.getTarget(2n)).toEqual(target(2n));
    expect(tester.replace(regions)).toMatchObject({
      ok: false,
      error: { code: "interaction-hit-test-invalid" },
    });
  });

  it("re-reads a shallow-frozen array a registry was already given", () => {
    const open: { -readonly [Key in keyof CommandDefinition]: CommandDefinition[Key] } = command(
      "open",
      "o",
    );
    const close = { ...command("close", "c") };
    const definitions = Object.freeze([open, close]);
    const registry = new CommandRegistry();
    expect(registry.replace(definitions).ok).toBe(true);

    open.keyboardRoutes = [{ keys: [{ key: "p" }] }];
    expect(registry.replace(definitions).ok).toBe(true);
    expect(registry.get("open")?.keyboardRoutes).toEqual([{ keys: [{ key: "p" }] }]);

    close.id = "open";
    expect(registry.replace(definitions)).toMatchObject({
      ok: false,
      error: { code: "interaction-command-invalid" },
    });
  });

  it("does not remember a deeply frozen replacement that failed validation", () => {
    const targets = deepFrozen([target(1n, 9n)]);
    const before = replacementValidations.targets;

    expect(new EventDispatcher().replaceTargets(targets).ok).toBe(false);
    expect(new EventDispatcher().replaceTargets(targets).ok).toBe(false);

    expect(replacementValidations.targets).toBe(before + 2);
  });
});
