import type { Declaration, ProgramRecord } from "../tailwind/contract.ts";
import type { Instance, Page } from "./elements-tree.ts";
import { holds, isRtl, parentOf, type ConditionFacts } from "./styles-conditions.ts";
import { isLogical, loweredKeys, takes } from "./styles-lowering.ts";

/** A class, or a property of the `style` prop, that may style an element. */
interface Applied {
  /** The class as written, or `style`. */
  readonly from: string;
  readonly declarations: readonly Declaration[];
  readonly defaults: ProgramRecord["customPropertyDefaults"];
  readonly inline: boolean;
  /** False where the page does not tell whether its conditions hold. */
  readonly certain: boolean;
}

/** What decides between two declarations of a property, the later parts only on a tie. */
type Rank = readonly number[];

interface Declared {
  readonly from: string;
  readonly value: string;
  readonly rank: Rank;
  readonly certain: boolean;
}

/** One property an element has of its own, and the class it comes from. */
export interface Resolved {
  readonly value: string;
  readonly from: string | null;
  /** Everything the value is put together from; empty where a part of it is not known exactly. */
  readonly parts: readonly string[];
}

/** What the classes and the `style` of one element come to. */
export interface Outcome {
  readonly values: ReadonlyMap<string, Resolved>;
  readonly applied: readonly Applied[];
  /** Where a variable of the element is known to come from, else null. */
  readonly variableFrom: (name: string) => string | null;
  /** Whether the text may run from the right: which side a logical name means is not told then. */
  readonly turned: boolean;
}

function compare(a: Rank, b: Rank): number {
  for (let index = 0; index < a.length; index += 1) {
    const order = (a[index] ?? 0) - (b[index] ?? 0);
    if (order !== 0) return order;
  }
  return 0;
}

/** The order of CSS: importance, the `style` prop, layers, specificity, place in the sheet. */
function rankOf(declaration: Declaration, inline: boolean, place: readonly number[]): Rank {
  const layered = declaration.cssLayer !== "";
  return [
    Number(declaration.important),
    Number(inline),
    Number(declaration.important ? layered : !layered),
    ...declaration.specificity,
    declaration.ruleOrder,
    ...place,
  ];
}

interface InlineEntry {
  readonly property: string;
  readonly value: string;
}

const isInlineEntry = (entry: unknown): entry is InlineEntry =>
  typeof entry === "object" &&
  entry !== null &&
  "property" in entry &&
  typeof entry.property === "string" &&
  "value" in entry &&
  typeof entry.value === "string";

function inlineOf(instance: Instance): readonly InlineEntry[] {
  if (instance.inline === "") return [];
  const entries: unknown = JSON.parse(instance.inline);
  return Array.isArray(entries) ? entries.filter(isInlineEntry) : [];
}

/** What the engine holds for an element; null where that cannot be matched to its classes. */
function attachedTo(page: Page, instance: Instance) {
  const inline = inlineOf(instance);
  const records = new Map(
    page.view.direct.classRecords(instance.handle.node).map((record) => [record.programId, record]),
  );
  // The programs of the `style` prop come last and have no record of a class.
  const ids = instance.programs.slice(0, instance.programs.length - inline.length);
  const own = ids.map((id) => records.get(id)).filter((record) => record !== undefined);
  return own.length === ids.length ? { records: own, inline } : null;
}

/** Everything that can style `instance`; null where a part of it cannot be told. */
function appliedTo(page: Page, facts: ConditionFacts, instance: Instance): Applied[] | null {
  const attached = attachedTo(page, instance);
  if (attached === null) return null;
  const applied: Applied[] = [];
  const add = (record: ProgramRecord, on: boolean | null): void => {
    if (on === false) return;
    applied.push({
      from: record.candidate,
      declarations: record.declarations,
      defaults: record.customPropertyDefaults,
      inline: false,
      certain: on === true,
    });
  };
  for (const record of attached.records) {
    if (record.subject === "self") add(record, holds(page, facts, instance, record.conditions));
  }
  for (const { property, value } of attached.inline) {
    applied.push({
      from: "style",
      declarations: [
        {
          property,
          value,
          important: false,
          cssLayer: "",
          specificity: [0, 0, 0],
          ruleOrder: 0,
        },
      ],
      defaults: [],
      inline: true,
      certain: true,
    });
  }
  const parent = parentOf(instance);
  for (let owner = parent; owner !== null; owner = parentOf(owner)) {
    if (owner.programs.length === 0) continue;
    const above = attachedTo(page, owner);
    if (above === null) return null;
    for (const record of above.records) {
      if (record.subject === "self" || (record.subject === "child" && owner !== parent)) continue;
      const on = holds(page, facts, owner, record.conditions);
      if (on === false) continue;
      const matches = holds(page, facts, instance, record.filter);
      add(record, matches === false ? false : on === null || matches === null ? null : true);
    }
  }
  return applied;
}

/** The declarations of each property, the strongest first. */
function declaredBy(
  applied: readonly Applied[],
  each: (declaration: Declaration, by: Applied) => readonly (readonly [string, boolean | null])[],
): ReadonlyMap<string, readonly Declared[]> {
  const all = new Map<string, Declared[]>();
  const groups = [...new Set(applied.map(({ from }) => from))];
  let place = 0;
  for (const by of applied) {
    const group = groups.indexOf(by.from);
    for (const [index, declaration] of by.declarations.entries()) {
      place += 1;
      const rank = rankOf(declaration, by.inline, [group, index, place]);
      for (const [key, taken] of each(declaration, by)) {
        if (taken === false) continue;
        const list = all.get(key) ?? [];
        list.push({
          from: by.from,
          value: declaration.value,
          rank,
          certain: by.certain && taken === true,
        });
        all.set(key, list);
      }
    }
  }
  for (const list of all.values()) list.sort((a, b) => compare(b.rank, a.rank));
  return all;
}

/** The strongest declaration, and whether nothing that may not count stands above it. */
function winner(list: readonly Declared[] | undefined): (Declared & { sure: boolean }) | null {
  const [strongest] = list ?? [];
  if (list === undefined || strongest === undefined) return null;
  const at = list.findIndex(({ certain }) => certain);
  const found = at === -1 ? strongest : (list[at] ?? strongest);
  const sure =
    at !== -1 &&
    list.slice(0, at).every(({ from, value }) => from === found.from && value === found.value);
  return { ...found, sure };
}

export const isVariable = (property: string): boolean => property.startsWith("--");
/** Tailwind's own variables pass a value between the classes of one element. */
export const isPassed = (name: string): boolean => name.startsWith("--tw-");
/** The innermost `var()` of a value: its name and its fallback. */
const VARIABLE = /var\(\s*(--[^\s,()]+)\s*(?:,((?:[^()]|\((?:[^()]|\([^()]*\))*\))*))?\)/u;
/** More than any value Tailwind writes refers to, and an end for one that refers to itself. */
const LONGEST_CHAIN = 64;

/** The variables one element sees, as far as its own classes set them. */
class Variables {
  readonly #declared: ReadonlyMap<string, readonly Declared[]>;
  readonly #defaults: ReadonlyMap<string, string>;

  constructor(applied: readonly Applied[]) {
    this.#declared = declaredBy(applied, ({ property }) =>
      isVariable(property) ? [[property, true]] : [],
    );
    this.#defaults = new Map(
      applied.flatMap(({ defaults }) =>
        defaults.map(({ name, value }): [string, string] => [name, value]),
      ),
    );
  }

  from(name: string): string | null {
    const found = winner(this.#declared.get(name));
    return found?.sure === true ? found.from : null;
  }

  /** `value` with the variables `wanted` put in; null when one has no value. `via` hears of each. */
  resolve(
    value: string,
    wanted: (name: string) => boolean,
    via: (found: Declared & { sure: boolean }) => void = () => undefined,
  ): string | null {
    const kept: string[] = [];
    let text = value;
    for (let step = 0; step < LONGEST_CHAIN; step += 1) {
      const match = VARIABLE.exec(text);
      if (match === null) {
        return text.replace(/\uE000(\d+);/gu, (_all, index: string) => kept[Number(index)] ?? "");
      }
      const [call, name = "", fallback] = match;
      let put = "";
      if (wanted(name)) {
        const own = winner(this.#declared.get(name));
        if (own !== null) via(own);
        const set = own?.value ?? this.#defaults.get(name);
        // CSS: a variable set to `initial` has no value.
        const found = set === undefined || set === "initial" ? fallback : set;
        if (found === undefined) return null;
        put = found.trim();
      } else {
        put = `\uE000${String(kept.length)};`;
        kept.push(call);
      }
      text = text.slice(0, match.index) + put + text.slice(match.index + call.length);
    }
    return null;
  }
}

const ALL = (): boolean => true;
/** A value written out in a class can be one the engine refuses. */
const isWritten = (from: string): boolean => /[[(]/u.test(from);

/** What `instance` has by its own classes and `style`, the properties spelled out side by side. */
export function resolveStyles(
  page: Page,
  facts: ConditionFacts,
  instance: Instance,
): Outcome | null {
  const applied = appliedTo(page, facts, instance);
  if (applied === null) return null;
  const variables = new Variables(applied);
  const turned =
    isRtl(facts, instance) ||
    applied.some(({ declarations }) =>
      declarations.some(({ property }) => property === "direction"),
    );
  const declared = declaredBy(applied, ({ property, value }, by) => {
    if (isVariable(property)) return [];
    const plain = variables.resolve(value, ALL);
    const known = !by.inline && !isWritten(by.from);
    const taken = plain === null ? null : takes(property, plain, known);
    return loweredKeys(property).map((key) => [key, turned && isLogical(property) ? null : taken]);
  });
  const resolved = new Map<string, Resolved>();
  for (const [key, list] of declared) {
    const found = winner(list);
    if (found === null) continue;
    let { sure: known } = found;
    const parts = new Set([found.from]);
    const value = variables.resolve(found.value, isPassed, (part) => {
      if (!part.sure) known = false;
      parts.add(part.from);
    });
    resolved.set(key, {
      value: (value ?? found.value).replace(/\s+/gu, " ").trim(),
      // A value put together from several classes comes from none of them alone.
      from: known && parts.size === 1 ? found.from : null,
      parts: known ? [...parts] : [],
    });
  }
  return { values: resolved, applied, variableFrom: (name) => variables.from(name), turned };
}
