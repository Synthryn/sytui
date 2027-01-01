import { classLists } from "../react/direct/classes.ts";
import type { Declaration, ProgramRecord } from "../tailwind/contract.ts";
import { idOf, type Instance, type Page } from "./elements-tree.ts";
import type { ElementClass } from "./schema.ts";
import { isPassed, isVariable, type Outcome, type Resolved } from "./styles-cascade.ts";
import { holds, type ConditionFacts } from "./styles-conditions.ts";
import { isLogical, loweredKeys, takes } from "./styles-lowering.ts";

type Values = ReadonlyMap<string, Resolved>;

const isPart = (values: Values | null, name: string): boolean =>
  values !== null && [...values.values()].some(({ parts }) => parts.includes(name));

/** The elements a class of `instance` can style besides its own: its children, or all inside it. */
function* inside(instance: Instance, deep: boolean): Generator<Instance> {
  for (const child of instance.children) {
    // A theme scope has no place of its own: what it holds stands in its parent.
    if (child.kind === "scope") yield* inside(child, deep);
    else {
      yield child;
      if (deep) yield* inside(child, deep);
    }
  }
}

/** What the values `declaration` sets come from, one list for each; null where one is not known. */
function settersOf(
  { property, value }: Declaration,
  name: string,
  { values, applied, variableFrom, turned }: Outcome,
): readonly (readonly string[])[] | null {
  if (isVariable(property)) {
    const from = variableFrom(property);
    if (from !== null && from !== name) return [[from]];
    // A variable that only hands a value on, and that no other class reads, sets nothing.
    const read = applied.some(
      (by) => by.from !== name && by.declarations.some((other) => other.value.includes(property)),
    );
    return isPassed(property) && !read ? [] : null;
  }
  const keys = loweredKeys(property);
  // A value the engine refuses did not lose to another one.
  if (keys.length === 0 || takes(property, value, true) === false) return null;
  if (turned && isLogical(property)) return null;
  const setters = keys.map((key) => values.get(key)?.parts ?? []);
  return setters.some((parts) => parts.length === 0 || parts.includes(name)) ? null : setters;
}

/** What `records`, which all count now, lost every value to; null where that is not known. */
function winnersOver(
  records: readonly ProgramRecord[],
  name: string,
  outcome: Outcome,
): readonly (readonly string[])[] | null {
  const all: (readonly string[])[] = [];
  for (const { declarations } of records) {
    for (const declaration of declarations) {
      const setters = settersOf(declaration, name, outcome);
      if (setters === null) return null;
      all.push(...setters);
    }
  }
  return all.length === 0 ? null : all;
}

/** Each class of `instance` once, in its order. `valuesOf` gives the styles of an element inside it. */
export function classesOf(
  page: Page,
  facts: ConditionFacts,
  instance: Instance,
  outcome: Outcome,
  valuesOf: (inner: Instance) => Values | null,
): readonly ElementClass[] {
  const names = new Set(classLists(instance.classes).plain.split(/\s+/u));
  names.delete("");
  const compiled = page.view.direct.classRecords(instance.handle.node);
  const marks = facts.evidence.get(BigInt(idOf(instance)));
  const markers = new Set([
    ...(marks?.groups ?? []).map((group) => (group === "" ? "group" : `group/${group}`)),
    ...(marks?.peers ?? []).map((peer) => (peer === "" ? "peer" : `peer/${peer}`)),
  ]);
  const refused = new Map(
    page.view.direct
      .refusedClasses(instance.handle.node)
      .map(({ name, reason }): [string, ElementClass["reason"]] => [name, reason]),
  );

  const applies = (name: string, records: readonly ProgramRecord[]): boolean => {
    if (markers.has(name) || isPart(outcome.values, name)) return true;
    const sets = records.flatMap(({ declarations }) => declarations);
    if (sets.some(({ property }) => !isPassed(property) && outcome.variableFrom(property) === name))
      return true;
    const outward = records.filter(({ subject }) => subject !== "self");
    if (outward.length === 0) return false;
    for (const inner of inside(
      instance,
      outward.some(({ subject }) => subject === "descendant"),
    )) {
      if (isPart(valuesOf(inner), name)) return true;
    }
    return false;
  };

  return [...names].map((name): ElementClass => {
    const records = compiled.filter(({ candidate }) => candidate === name);
    const became = (
      state: ElementClass["state"],
      rest: Partial<Pick<ElementClass, "to" | "reason">> = {},
    ): ElementClass => ({ name, state, to: null, reason: null, ...rest });
    // First, since Tailwind has no CSS for a marker such as `group` either.
    if (applies(name, records)) return became("applies");
    const reason = refused.get(name);
    if (reason !== undefined) return became("rejected", { reason });
    const counting = records
      .map((record) => ({ record, on: holds(page, facts, instance, record.conditions) }))
      .filter(({ on }) => on !== false);
    if (records.length > 0 && counting.length === 0) return became("off");
    const winners = counting.every(({ record, on }) => on === true && record.subject === "self")
      ? winnersOver(
          counting.map(({ record }) => record),
          name,
          outcome,
        )
      : null;
    if (winners === null) return became("unknown");
    const [first = [], ...others] = winners;
    const common = first.filter((from) => others.every((parts) => parts.includes(from)));
    return became("lost", { to: common.length === 1 ? (common[0] ?? null) : null });
  });
}
