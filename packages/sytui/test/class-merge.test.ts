import { beforeAll, describe, expect, it } from "vitest";
import { variants } from "../src/components/shared/variants.ts";
import { cn } from "../src/jsx/class-names.ts";
import { createClassPolicy, withoutOverridden } from "../src/react/direct/classes.ts";
import { createTailwindCompiler } from "../src/tailwind/compiler.ts";
import type { ProgramRecord } from "../src/tailwind/contract.ts";
import { withComponentTheme } from "../src/tailwind/default-compiler.ts";

// An application's own theme names: no merge table knows them.
const THEME = `@theme {
  --spacing-col-1: 8px; --spacing-col-2: 16px; --spacing-col-3: 24px; --spacing-row-1: 16px; --spacing-row-2: 32px;
  --spacing-modal-md: 480px; --radius-control: 6px; --radius-card: 10px; --radius-button: 8px;
  --color-subtle: #888888; --color-ink: #111111; --color-raised: #222222; --color-surface: #333333;
}`;
const DEFAULTS = [
  "flex shrink-0 flex-row items-center justify-center text-center w-fit h-8 rounded-md px-4 bg-primary text-primary-foreground data-[hovered]:bg-primary/85 data-[focus-visible]:ring-2 data-[focus-visible]:ring-ring data-[disabled]:bg-muted",
  "min-w-[12ch] flex flex-row items-center justify-start text-start h-8 rounded-md px-4 text-foreground inset-ring-1 inset-ring-border focus-within:inset-ring-2",
  "flex w-fit gap-1 h-8 rounded-full px-4 py-0 bg-muted text-foreground data-[selected]:bg-primary",
  "flex flex-col gap-4 rounded-xl border border-border bg-card px-4 py-4 text-foreground",
];
const AUTHOR =
  "w-full w-24 h-12 h-4 min-h-12 min-w-0 max-w-xs size-8 p-0 px-8 pl-2 py-2 pt-1 m-2 mt-0 rounded-full rounded-none rounded-t-lg bg-destructive bg-transparent text-muted-foreground text-start text-right justify-start justify-between items-start flex-col grow flex-1 shrink hidden inline-flex border-0 border-b border-border gap-2 gap-x-2 font-bold opacity-50 overflow-hidden truncate shadow-lg ring-0 inset-ring-0 data-[hovered]:bg-accent data-[focus-visible]:ring-0 focus-within:inset-ring-1 hover:bg-accent focus-visible:ring-4 disabled:bg-transparent absolute inset-x-0 text-lg leading-none px-col-1 px-col-2 pl-col-3 py-row-1 gap-col-1 gap-row-1 rounded-control rounded-card rounded-button text-subtle text-ink bg-raised bg-surface w-modal-md h-row-2".split(
    " ",
  );

// The judge reads the compiled CSS itself, independently of the merge under test.
const SIDES = ["top", "right", "bottom", "left"];
const LONGHAND: Readonly<Record<string, readonly string[]>> = {
  padding: SIDES.map((s) => `padding-${s}`),
  "padding-inline": ["padding-left", "padding-right"],
  "padding-block": ["padding-top", "padding-bottom"],
  margin: SIDES.map((s) => `margin-${s}`),
  "margin-inline": ["margin-left", "margin-right"],
  "margin-block": ["margin-top", "margin-bottom"],
  gap: ["row-gap", "column-gap"],
  overflow: ["overflow-x", "overflow-y"],
  flex: ["flex-grow", "flex-shrink", "flex-basis"],
  "inset-inline": ["left", "right"],
  "border-radius": ["top-left", "top-right", "bottom-left", "bottom-right"].map(
    (c) => `border-${c}-radius`,
  ),
  "border-width": SIDES.map((s) => `border-${s}-width`),
  "border-color": SIDES.map((s) => `border-${s}-color`),
  "border-style": SIDES.map((s) => `border-${s}-style`),
};
/** `hover:` and the component's own `data-[hovered]:` are one moment; `@supports` only guards a rule. */
const WORDS: Readonly<Record<string, string>> = {
  hovered: "hover",
  "focus-visible": "focus-visible",
  "focus-within": "focus-within",
  disabled: "disabled",
};
const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null;
const isGuard = (value: unknown): boolean =>
  isObject(value) &&
  (value.kind === "supports" || (value.kind === "media" && value.feature === "hover"));
function aim(value: unknown): unknown {
  if (Array.isArray(value)) {
    const entries: readonly unknown[] = value;
    return entries.filter((entry) => !isGuard(entry));
  }
  if (!isObject(value) || value.kind !== "attr" || value.namespace !== "data") return value;
  const word = value.op === "present" ? WORDS[String(value.name)] : undefined;
  return word === undefined ? value : { kind: "state", name: word };
}
const scopeOf = (record: ProgramRecord): string =>
  JSON.stringify([record.conditions, record.subject, record.filter], (_key, value: unknown) =>
    aim(value),
  );

/** What holds per condition, in the engine's own order. */
function cascade(records: readonly ProgramRecord[]): Map<string, string> {
  const all = records.flatMap((r) => r.declarations.map((d) => ({ d, scope: scopeOf(r) })));
  all.sort(
    (a, b) =>
      Number(a.d.important) - Number(b.d.important) ||
      a.d.specificity.join().localeCompare(b.d.specificity.join()) ||
      a.d.ruleOrder - b.d.ruleOrder,
  );
  const out = new Map<string, string>();
  for (const { d, scope } of all) {
    for (const p of LONGHAND[d.property] ?? [d.property]) out.set(`${scope} ${p}`, d.value);
  }
  return out;
}

let compiler: Awaited<ReturnType<typeof createTailwindCompiler>>;
const records = (source: string): readonly ProgramRecord[] =>
  compiler.compileClasses(source).records;

/** The default and author pairs whose merge differs from "the author's values over the default's". */
function misMerged(): { readonly cases: number; readonly wrong: readonly string[] } {
  const pairs = DEFAULTS.flatMap((base) => AUTHOR.map((word) => ({ base, word })));
  const wrong = pairs.filter(({ base, word }) => {
    const mine = records(word);
    if (mine.length === 0) return true;
    const expected = new Map([...cascade(records(base)), ...cascade(mine)]);
    const merged = cascade(withoutOverridden([records(base), mine]));
    return merged.size !== expected.size || [...expected].some(([k, v]) => merged.get(k) !== v);
  });
  return {
    cases: pairs.length,
    wrong: wrong.map(({ base, word }) => `${base.slice(0, 20)} + ${word}`),
  };
}

/** The programs one node is given for `source`, as the direct renderer asks for them. */
function admitted(source: string): {
  readonly programs: readonly string[];
  readonly reported: readonly string[];
} {
  const reported: string[] = [];
  const encoded: ProgramRecord[] = [];
  const policy = createClassPolicy({
    compiler,
    encode: (record: ProgramRecord) => {
      encoded.push(record);
      return new Uint8Array([1]);
    },
    log: (_event, fields) => reported.push(String(fields.token)),
  });
  policy.admit(source, { component: "test", element: "view", owner: "test" });
  return {
    programs: encoded.map((r) =>
      JSON.stringify([scopeOf(r), r.declarations.map((d) => [d.property, d.value])]),
    ),
    reported,
  };
}

describe("class merging by compiled CSS", () => {
  beforeAll(async () => {
    compiler = await createTailwindCompiler(withComponentTheme({ theme: THEME }));
    compiler.prime([...DEFAULTS, ...AUTHOR]);
  });

  it("lets the author's class win over every default it replaces and keeps the rest", () => {
    const { cases, wrong } = misMerged();
    expect(wrong).toEqual([]);
    expect(cases).toBe(DEFAULTS.length * AUTHOR.length);
  });

  it("gives priority to the later list, not to the stylesheet's order", () => {
    expect(admitted(cn("w-24", "w-full")).programs).toEqual(admitted("w-full").programs);
    expect(admitted(cn("w-full", "w-24")).programs).toEqual(admitted("w-24").programs);
    expect(admitted(cn(cn("w-fit", "w-24"), "w-full")).programs).toEqual(
      admitted("w-full").programs,
    );
    expect(admitted(cn("p-4", "px-8")).programs).toHaveLength(2);
  });

  it("drops nothing within one list or across different conditions", () => {
    expect(admitted("w-24 w-full").programs).toHaveLength(2);
    expect(admitted(cn("bg-primary", "hover:bg-accent")).programs).toHaveLength(2);
  });

  it("keeps the defaults beside an unknown class and reports only that class", () => {
    const { programs, reported } = admitted(cn("w-fit px-4", "not-a-class"));
    expect(programs).toEqual(admitted("w-fit px-4").programs);
    expect(reported).toEqual(["not-a-class"]);
  });

  it("is empty for no classes", () => {
    expect(cn(undefined, false, "")).toBe("");
  });

  it("builds variants from defaults, choices, combinations and then the caller's classes", () => {
    const badge = variants({
      base: "rounded-md",
      variants: {
        tone: { primary: "bg-primary", quiet: "bg-muted" },
        size: { sm: "h-4", lg: "h-12" },
      },
      defaults: { tone: "primary", size: "sm" },
      combined: [{ tone: "quiet", size: "lg", class: "font-bold" }],
    });
    expect(badge()).toBe("rounded-md | bg-primary | h-4");
    expect(badge({ tone: "quiet", size: "lg", className: "w-full" })).toBe(
      "rounded-md | bg-muted | h-12 | font-bold | w-full",
    );
    expect(badge({ tone: undefined, size: "lg" })).toBe("rounded-md | bg-primary | h-12");
    // Only untyped code can pass a name the table does not have: it means the default.
    const untyped = {};
    Reflect.set(untyped, "tone", "default");
    Reflect.set(untyped, "size", "toString");
    expect(badge(untyped)).toBe("rounded-md | bg-primary | h-4");
  });
});
