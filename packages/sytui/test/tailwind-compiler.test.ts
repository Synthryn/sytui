import { at } from "../src/runtime/indexed.ts";
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createTailwindCompiler, type TailwindCompiler } from "../src/tailwind/compiler.js";
import { eventually } from "./support/eventually.ts";
import { unmatchedRules } from "../src/tailwind/rule-index.ts";
import { withComponentTheme } from "../src/tailwind/default-compiler.ts";
import {
  decodeProgramRecord,
  encodeProgramRecord,
  validateProgramRecord,
  type Condition,
  type ProgramRecord,
} from "../src/tailwind/contract.js";

const directory = new URL("./fixtures/tailwind-records/", import.meta.url);
interface Fixture {
  candidate: string;
  css: string;
  programs: { record: ProgramRecord; wireHex: string }[];
}
const fixtures = readdirSync(directory)
  .filter((name) => name.endsWith(".json"))
  .toSorted()
  .map((name): Fixture => {
    const parsed: unknown = JSON.parse(readFileSync(new URL(name, directory), "utf8"));
    return Object.assign({ candidate: "", css: "", programs: [] }, parsed);
  });

const tw = await createTailwindCompiler();

function firstRecord(compiler: TailwindCompiler, candidate: string): ProgramRecord {
  const record = compiler.compileClasses(candidate).records[0];
  if (record === undefined) throw new Error(`no record for ${candidate}`);
  return record;
}

function conditionsOf(compiler: TailwindCompiler, candidate: string, index = 0): Condition[] {
  const record = compiler.compileClasses(candidate).records[index];
  if (record === undefined) throw new Error(`no record for ${candidate}`);
  if (record.conditions.kind !== "and") throw new Error("records carry an and root");
  return [...record.conditions.children];
}

describe("SyTUI classes", () => {
  it("gives the caret each of its shapes", () => {
    for (const shape of ["bar", "block", "underscore"]) {
      const result = tw.compileClasses(`caret-${shape}`);
      expect(result.unknown, shape).toEqual([]);
      expect(result.unsupported, shape).toEqual([]);
      expect(tw.css, shape).toContain(`caret-shape: ${shape}`);
    }
  });
});

describe("official fixtures via the shipped compiler", () => {
  it("reproduces every committed fixture record and wire packet", async () => {
    const compiler = await createTailwindCompiler();
    const result = compiler.compileClasses(fixtures.map((f) => f.candidate).join(" "));
    expect(fixtures).toHaveLength(41);
    expect(result.unknown).toEqual([]);
    expect(result.unsupported).toEqual([]);
    for (const fixture of fixtures) {
      const records = result.records.filter((r) => r.candidate === fixture.candidate);
      expect(records, fixture.candidate).toEqual(fixture.programs.map((p) => p.record));
      expect(
        records.map((r) => Buffer.from(encodeProgramRecord(r)).toString("hex")),
        fixture.candidate,
      ).toEqual(fixture.programs.map((p) => p.wireHex));
      expect(compiler.css).toBe(fixture.css);
    }
  });

  it("emits records that validate and round-trip the wire encoding", () => {
    const result = tw.compileClasses(
      "flex hover:bg-red-500 group-hover/x:flex md:flex @md:flex dark:p-1 supports-[display:grid]:grid",
    );
    expect(result.records.length).toBeGreaterThan(0);
    for (const record of result.records) {
      const bytes = encodeProgramRecord(record);
      expect(decodeProgramRecord(bytes)).toEqual(validateProgramRecord(record));
    }
  });
});

const declaredBy = (candidate: string): string[] =>
  tw
    .compileClasses(candidate)
    .records.map((r) => r.declarations.map((d) => `${d.property} ${d.value}`).join(";"));

describe("condition mapping", () => {
  it("maps the query scale at two columns per rem", () => {
    const scale = { sm: 80, md: 96, lg: 128, xl: 160, "2xl": 192 };
    for (const [name, columns] of Object.entries(scale)) {
      expect(conditionsOf(tw, `${name}:flex`)).toEqual([
        { kind: "media", feature: "min-columns", value: columns },
      ]);
    }
    expect(conditionsOf(tw, "max-md:flex")).toEqual([
      { kind: "media", feature: "max-columns", value: 96 },
    ]);
    expect(conditionsOf(tw, "min-[30rem]:flex")).toEqual([
      { kind: "media", feature: "min-columns", value: 60 },
    ]);
    expect(conditionsOf(tw, "min-[320px]:flex")).toEqual([
      { kind: "media", feature: "min-columns", value: 40 },
    ]);
  });

  it("keeps both bounds of stacked responsive variants", () => {
    expect(conditionsOf(tw, "sm:max-md:flex")).toEqual(
      expect.arrayContaining([
        { kind: "media", feature: "min-columns", value: 80 },
        { kind: "media", feature: "max-columns", value: 96 },
      ]),
    );
  });

  it("maps container queries, named and ranged", () => {
    expect(conditionsOf(tw, "@md:flex")).toEqual([
      { kind: "container", name: "", minColumns: 56, maxColumns: 0xffffffff },
    ]);
    expect(conditionsOf(tw, "@max-md/side:flex")).toEqual([
      { kind: "container", name: "side", minColumns: 0, maxColumns: 56 },
    ]);
    expect(conditionsOf(tw, "@min-md:@max-lg:flex")).toEqual(
      expect.arrayContaining([
        { kind: "container", name: "", minColumns: 56, maxColumns: 0xffffffff },
        { kind: "container", name: "", minColumns: 0, maxColumns: 64 },
      ]),
    );
  });

  it("maps boolean media features with an explicit 0/1 value", () => {
    expect(conditionsOf(tw, "dark:flex")).toEqual([{ kind: "media", feature: "dark", value: 1 }]);
    expect(conditionsOf(tw, "motion-safe:flex")).toEqual([
      { kind: "media", feature: "prefers-reduced-motion", value: 0 },
    ]);
    expect(conditionsOf(tw, "not-dark:flex")).toEqual([
      { kind: "not", inner: { kind: "media", feature: "dark", value: 1 } },
    ]);
  });

  it("maps cell: and pixel: to the grid media feature", () => {
    expect(conditionsOf(tw, "cell:h-3")).toEqual([{ kind: "media", feature: "grid", value: 1 }]);
    expect(conditionsOf(tw, "pixel:h-2")).toEqual([
      { kind: "not", inner: { kind: "media", feature: "grid", value: 1 } },
    ]);
  });

  it("maps enabled: to not disabled and only: to first and last", () => {
    expect(conditionsOf(tw, "enabled:flex")).toEqual([
      { kind: "not", inner: { kind: "state", name: "disabled" } },
    ]);
    expect(conditionsOf(tw, "only:flex")).toEqual([
      { kind: "state", name: "first" },
      { kind: "state", name: "last" },
    ]);
  });

  it("maps a state stacked inside a variant that opens a media query", () => {
    expect(tw.compileClasses("group-hover:focus:flex").unsupported).toEqual([]);
    expect(conditionsOf(tw, "group-hover:focus:flex")).toContainEqual({
      kind: "state",
      name: "focus",
    });
  });

  it("matches every element with :not(svg)", () => {
    expect(conditionsOf(tw, "[&:not(svg)]:flex")).toEqual([
      { kind: "not", inner: { kind: "or", children: [] } },
    ]);
  });

  it("maps nth-* to An+B steps, counted from either end", () => {
    expect(conditionsOf(tw, "nth-3:flex")).toEqual([{ kind: "state", name: "nth(0,3)" }]);
    expect(conditionsOf(tw, "nth-[3n+1]:flex")).toEqual([{ kind: "state", name: "nth(3,1)" }]);
    expect(conditionsOf(tw, "nth-[-n+2]:flex")).toEqual([{ kind: "state", name: "nth(-1,2)" }]);
    expect(conditionsOf(tw, "nth-last-2:flex")).toEqual([{ kind: "state", name: "nth-last(0,2)" }]);
  });

  it("maps pseudo-class states, including the structural ones", () => {
    const states: Record<string, string> = {
      "first:flex": "first",
      "last:flex": "last",
      "odd:flex": "odd",
      "even:flex": "even",
      "empty:flex": "empty",
      "disabled:flex": "disabled",
      "required:flex": "required",
      "checked:flex": "checked",
      "active:flex": "active",
      "visited:flex": "visited",
      "focus-within:flex": "focus-within",
    };
    for (const [candidate, name] of Object.entries(states)) {
      expect(conditionsOf(tw, candidate), candidate).toEqual([{ kind: "state", name }]);
    }
  });

  it("keeps hover as both an official media gate and a state", () => {
    expect(conditionsOf(tw, "hover:flex")).toEqual([
      { kind: "state", name: "hover" },
      { kind: "media", feature: "hover", value: 1 },
    ]);
  });

  it("represents negation per official rule without dropping either rule", () => {
    const result = tw.compileClasses("not-hover:flex");
    expect(result.records.map((r) => r.conditions)).toEqual([
      { kind: "and", children: [{ kind: "not", inner: { kind: "state", name: "hover" } }] },
      {
        kind: "and",
        children: [{ kind: "not", inner: { kind: "media", feature: "hover", value: 1 } }],
      },
    ]);
  });

  it("maps aria and data attributes with their operators", () => {
    expect(conditionsOf(tw, "aria-[sort=ascending]:flex")).toEqual([
      { kind: "attr", namespace: "aria", name: "sort", op: "equal", value: "ascending" },
    ]);
    expect(conditionsOf(tw, "data-active:flex")).toEqual([
      { kind: "attr", namespace: "data", name: "active", op: "present", value: "" },
    ]);
    expect(conditionsOf(tw, "data-[x~=y]:flex")).toEqual([
      { kind: "attr", namespace: "data", name: "x", op: "includes", value: "y" },
    ]);
  });

  it("maps group and peer relations including names and attribute state", () => {
    expect(conditionsOf(tw, "group-aria-selected:flex")).toEqual([
      {
        kind: "relation",
        relation: "group",
        name: "",
        inner: { kind: "attr", namespace: "aria", name: "selected", op: "equal", value: "true" },
      },
    ]);
    expect(conditionsOf(tw, "peer-focus/x:flex")).toEqual([
      { kind: "relation", relation: "peer", name: "x", inner: { kind: "state", name: "focus" } },
    ]);
    expect(conditionsOf(tw, "group-hover/foo:flex")).toContainEqual({
      kind: "relation",
      relation: "group",
      name: "foo",
      inner: { kind: "state", name: "hover" },
    });
  });

  it("retains supports queries verbatim", () => {
    expect(conditionsOf(tw, "supports-[display:grid]:flex")).toEqual([
      { kind: "supports", query: "(display:grid)" },
    ]);
  });
});

const specificity = (candidate: string): readonly number[] =>
  at(firstRecord(tw, candidate).declarations, 0).specificity;

describe("cascade metadata", () => {
  it("computes specificity from the official selector, with :where free and :is maximal", () => {
    expect(specificity("flex")).toEqual([0, 1, 0]);
    expect(specificity("hover:focus:flex")).toEqual([0, 3, 0]);
    expect(specificity("group-hover:flex")).toEqual([0, 2, 0]);
    expect(specificity("data-[state=open]:flex")).toEqual([0, 2, 0]);
  });

  it("carries layer, importance, and the original selector", () => {
    const [record] = tw.compileClasses("p-4!").records;
    expect(record?.declarations[0]).toMatchObject({ important: true, cssLayer: "utilities" });
    expect(record?.source.selector).toBe(".p-4\\!");
    expect(tw.compileClasses("p-4").records[0]?.declarations[0]?.important).toBe(false);
  });

  it("emits one record per rule branch for nested @supports and nested at-rules", () => {
    const supports = tw.compileClasses("bg-red-500/50").records;
    expect(supports).toHaveLength(2);
    expect(supports[0]?.conditions).toEqual({ kind: "and", children: [] });
    expect(supports[1]?.conditions).toMatchObject({ children: [{ kind: "supports" }] });
    const container = tw.compileClasses("container").records;
    expect(container.length).toBe(6);
    expect(container.map((r) => r.programId)).toEqual([
      ...new Set(container.map((r) => r.programId)),
    ]);
  });

  it("collects @property and theme defaults without resolving them", () => {
    const defaults = firstRecord(tw, "shadow-md").customPropertyDefaults;
    expect(defaults).toContainEqual({ name: "--tw-shadow", value: "0 0 #0000", inherits: false });
    expect(defaults.every((d) => d.name.startsWith("--"))).toBe(true);
  });

  it("limits defaults to the properties a record's declarations use, transitively", () => {
    const flex = firstRecord(tw, "flex");
    expect(flex.customPropertyDefaults).toEqual([]);
    const shadow = firstRecord(tw, "shadow-md").customPropertyDefaults.map((d) => d.name);
    expect(shadow).toContain("--tw-shadow");
    expect(shadow.length).toBeLessThan(40);
    const p4 = firstRecord(tw, "p-4").customPropertyDefaults.map((d) => d.name);
    expect(p4).toEqual(["--spacing"]);
  });

  it("keeps ruleOrder consistent for one class string compiled across builds", async () => {
    const compiler = await createTailwindCompiler();
    const firstId = firstRecord(compiler, "px-2").programId;
    const second = compiler.compileClasses("px-2 p-4");
    const px = at(second.records, 0);
    const p = at(second.records, 1);
    expect(second.generation).toBeGreaterThan(1);
    expect(px.candidate).toBe("px-2");
    expect(px.programId).toBe(firstId);
    // Official order puts the shorthand before its longhand, so px overrides p.
    expect(at(p.declarations, 0).ruleOrder).toBeLessThan(at(px.declarations, 0).ruleOrder);
  });
});

const twRecord = (candidate: string): ProgramRecord => firstRecord(tw, candidate);

describe("candidate classification", () => {
  it("reports unknown candidates without records", () => {
    const result = tw.compileClasses("flex not-a-utility group peer hover:nope");
    expect(result.unknown).toEqual(["not-a-utility", "group", "peer", "hover:nope"]);
    expect(result.records.map((r) => r.candidate)).toEqual(["flex"]);
  });

  it("reports official CSS the contract cannot express instead of registering it", () => {
    const result = tw.compileClasses("placeholder:p-1 +:flex");
    expect(result.records).toEqual([]);
    expect(result.unknown).toEqual(["+:flex"]);
    expect(result.unsupported.map((u) => u.candidate)).toEqual(["placeholder:p-1"]);
  });

  it("leaves logical edges and alignment to the direction the engine computes", () => {
    expect(declaredBy("ps-2")).toEqual([expect.stringMatching(/^padding-inline-start /u)]);
    expect(declaredBy("start-0")).toEqual([expect.stringMatching(/^inset-inline-start /u)]);
    expect(declaredBy("text-start")).toEqual(["text-align start"]);
  });

  it("maps child, descendant, ancestor and descendant-state selectors to subjects and relations", () => {
    const space = twRecord("space-x-2");
    expect(space.subject).toBe("child");
    expect(space.conditions).toEqual({ kind: "and", children: [] });
    expect(space.filter).toEqual({
      kind: "and",
      children: [{ kind: "not", inner: { kind: "state", name: "last" } }],
    });
    expect(space.declarations[0]?.specificity).toEqual([0, 0, 0]);
    expect(twRecord("divide-y").subject).toBe("child");
    const children = twRecord("*:p-2");
    expect([children.subject, children.filter]).toEqual(["child", { kind: "and", children: [] }]);
    expect(children.declarations[0]?.specificity).toEqual([0, 1, 0]);
    expect(twRecord("**:text-sm").subject).toBe("descendant");
    // The variant's own conditions stay on the owner; the structural filter follows the subject.
    const hovered = twRecord("hover:*:p-2");
    expect(hovered.conditions).toEqual({
      kind: "and",
      children: [
        { kind: "state", name: "hover" },
        { kind: "media", feature: "hover", value: 1 },
      ],
    });
    expect(twRecord("*:hover:p-2").filter).toEqual({
      kind: "and",
      children: [{ kind: "state", name: "hover" }],
    });
    expect(twRecord("has-[:checked]:bg-blue-50").conditions).toEqual({
      kind: "and",
      children: [
        {
          kind: "relation",
          relation: "descendant",
          name: "",
          inner: { kind: "state", name: "checked" },
        },
      ],
    });
    expect(twRecord("has-[>:checked]:flex").conditions).toMatchObject({
      children: [{ kind: "relation", relation: "child" }],
    });
    expect(twRecord("in-focus:opacity-100").conditions).toEqual({
      kind: "and",
      children: [
        {
          kind: "relation",
          relation: "ancestor",
          name: "",
          inner: { kind: "state", name: "focus" },
        },
      ],
    });
    expect(twRecord("open:block").conditions).toEqual({
      kind: "and",
      children: [{ kind: "state", name: "expanded" }],
    });
    expect(twRecord("group-has-[:checked]:flex").conditions).toMatchObject({
      children: [{ kind: "relation", relation: "group", inner: { relation: "descendant" } }],
    });
  });

  it("keeps diagnosing selector shapes with no subject mapping", () => {
    const result = tw.compileClasses("has-[+a]:flex *:*:flex [&+*]:flex");
    expect(result.records).toEqual([]);
    expect(result.unsupported.map((u) => u.candidate)).toEqual([
      "has-[+a]:flex",
      "*:*:flex",
      "[&+*]:flex",
    ]);
  });

  it("deduplicates repeated candidates and ignores whitespace shape", () => {
    const result = tw.compileClasses("  flex\n flex\tgrid ");
    expect(result.records.map((r) => r.candidate)).toEqual(["flex", "grid"]);
  });

  it("returns an empty result for an empty string", () => {
    expect(tw.compileClasses("  ")).toMatchObject({ records: [], unknown: [], unsupported: [] });
  });
});

describe("theme and custom variants", () => {
  it("uses a custom @theme and treats the same candidate as unknown without it", async () => {
    const themed = await createTailwindCompiler({ theme: "@theme { --color-brand: #09f; }" });
    const record = themed.compileClasses("bg-brand").records[0];
    expect(record?.declarations[0]).toMatchObject({
      property: "background-color",
      value: "var(--color-brand)",
    });
    expect(record?.customPropertyDefaults).toContainEqual({
      name: "--color-brand",
      value: "#09f",
      inherits: true,
    });
    expect(record?.source.stylesheet).not.toBe(tw.stylesheet);
    expect(tw.compileClasses("bg-brand").unknown).toEqual(["bg-brand"]);
  });

  it("orders cascade layers and keeps the usable rules beside a selector list", async () => {
    const themed = await createTailwindCompiler({
      theme: [
        "@layer aa, bb;",
        "@layer bb { .x { width: 1ch; } }",
        "@layer aa { .x { width: 2ch; } }",
        ".y, .z { height: 1lh; }",
      ].join("\n"),
    });
    const [later, earlier] = themed
      .compileClasses("x")
      .records.map((record) => Number(record.declarations[0]?.specificity[0]));
    expect(later).toBeGreaterThan(Number(earlier));
    expect(themed.compileClasses("y z").records).toHaveLength(2);
  });

  it("accepts a theme that imports tailwindcss and names what it cannot load", async () => {
    const themed = await createTailwindCompiler({
      theme: '@import "tailwindcss";\n@theme { --color-brand: #09f; }',
    });
    expect(themed.compileClasses("bg-brand").records).toHaveLength(1);
    await expect(createTailwindCompiler({ theme: '@plugin "daisyui";' })).rejects.toThrow(
      '@plugin "daisyui"',
    );
  });

  it("finds rules that no element can match, at their own lines", () => {
    const sheet = [
      ":root { --radius: 1px; }",
      "@theme { --color-brand: #09f; }",
      "@keyframes k { from { opacity: 0; } }",
      "body, .x { color: red; }",
      "@layer base { * { border-color: red; } }",
      ".card { & p { color: red; } }",
    ].join("\n");
    expect(unmatchedRules(sheet)).toEqual([
      { selector: "body", line: 4 },
      { selector: "*", line: 5 },
    ]);
  });

  it("keeps the components' classes under an app's prefix and accepts prefixed ones", async () => {
    const themed = await createTailwindCompiler({ theme: '@import "tailwindcss" prefix(tw);' });
    const result = themed.compileClasses("flex tw:gap-2 tw:hover:p-2");
    expect(result.unknown).toEqual([]);
    expect(result.records.map((record) => record.candidate)).toEqual([
      "flex",
      "tw:gap-2",
      "tw:hover:p-2",
    ]);
  });

  it.each(["@theme { --*: initial; }", "@theme { --container-*: initial; }"])(
    "leaves an app's class of a scale no component names without a style under %s",
    async (theme) => {
      const themed = await createTailwindCompiler(withComponentTheme({ theme }));
      expect(themed.compileClasses("w-md max-w-lg").unknown).toEqual(["w-md", "max-w-lg"]);
    },
  );

  it.each(["@theme { --*: initial; }", "@theme { --color-*: initial; }"])(
    "keeps the components' classes, and only theirs, under %s",
    async (theme) => {
      const themed = await createTailwindCompiler(withComponentTheme({ theme }));
      const result = themed.compileClasses("gap-2 rounded-md text-sm bg-primary bg-red-500");
      expect(result.unknown).toEqual(["bg-red-500"]);
    },
  );

  it("registers custom variants through the same condition mapping", async () => {
    const custom = await createTailwindCompiler({
      customVariants: { loud: "&[data-loud]", wide: "@media (width >= 20rem)" },
    });
    expect(conditionsOf(custom, "loud:flex")).toEqual([
      { kind: "attr", namespace: "data", name: "loud", op: "present", value: "" },
    ]);
    expect(conditionsOf(custom, "wide:flex")).toEqual([
      { kind: "media", feature: "min-columns", value: 40 },
    ]);
  });
});

describe("caches", () => {
  it("returns the identical result for a repeated exact string within a generation", async () => {
    const compiler = await createTailwindCompiler();
    const first = compiler.compileClasses("flex p-4");
    expect(compiler.compileClasses("flex p-4")).toBe(first);
    expect(compiler.stats.builds).toBe(1);
  });

  it("bounds unretained candidates and strings and retires evicted program ids", async () => {
    const compiler = await createTailwindCompiler({ maxCandidates: 3, maxStrings: 2 });
    const ids: number[] = [];
    for (let i = 1; i <= 12; i++) {
      for (const record of compiler.compileClasses(`w-[${i}px]`).records)
        ids.push(record.programId);
    }
    expect(compiler.stats.candidates).toBeLessThanOrEqual(4);
    expect(compiler.stats.strings).toBeLessThanOrEqual(3);
    const retired = compiler.takeRetired();
    expect(retired.length).toBeGreaterThanOrEqual(8);
    expect(retired.every((id) => ids.includes(id))).toBe(true);
    expect(compiler.takeRetired()).toEqual([]);
  });

  it("never evicts retained programs and keeps their ids after release-and-return", async () => {
    const compiler = await createTailwindCompiler({ maxCandidates: 2, maxStrings: 1 });
    const live = compiler.compileClasses("flex grid");
    const liveIds = live.records.map((r) => r.programId);
    compiler.retain("flex grid");
    for (let i = 1; i <= 10; i++) compiler.compileClasses(`w-[${i}px]`);
    expect(compiler.takeRetired().some((id) => liveIds.includes(id))).toBe(false);
    expect(compiler.compileClasses("flex grid").records.map((r) => r.programId)).toEqual(liveIds);
    compiler.release("flex grid");
    for (let i = 11; i <= 20; i++) compiler.compileClasses(`w-[${i}px]`);
    const retired = compiler.takeRetired();
    expect(liveIds.every((id) => retired.includes(id))).toBe(true);
    expect(compiler.compileClasses("flex").records[0]?.programId).not.toBe(liveIds[0]);
  });

  it("compacts the cumulative official sheet while keeping live ids and order", async () => {
    const compiler = await createTailwindCompiler({ maxCandidates: 8, maxStrings: 8 });
    const liveId = firstRecord(compiler, "flex").programId;
    compiler.retain("flex");
    let width = 0;
    while (width < 79) compiler.compileClasses(`w-[${++width}px]`);
    compiler.compileClasses("w-[80px]");
    // The spare official compiler is prepared off the commit path and swapped in by a later build.
    let next = 80;
    await eventually(() => {
      compiler.compileClasses(`w-[${++next}px]`);
      expect(compiler.css.match(/\.w-\\\[/gu)?.length).toBeLessThan(40);
    });
    const again = compiler.compileClasses("flex w-[80px]");
    expect(at(again.records, 0).programId).toBe(liveId);
    expect(at(at(again.records, 0).declarations, 0).ruleOrder).not.toBe(
      at(at(again.records, 1).declarations, 0).ruleOrder,
    );
    expect(again.unknown).toEqual([]);
  });

  it("balances retain and release and rejects a stray release", async () => {
    const compiler = await createTailwindCompiler({ maxCandidates: 1, maxStrings: 1 });
    compiler.retain("flex");
    compiler.retain("flex");
    compiler.release("flex");
    for (let i = 1; i <= 4; i++) compiler.compileClasses(`w-[${i}px]`);
    expect(compiler.takeRetired()).not.toContain(1);
    compiler.release("flex");
    expect(() => compiler.release("flex")).toThrow(RangeError);
    expect(() => compiler.release("never-seen")).toThrow(RangeError);
  });

  it("rejects non-positive cache bounds", async () => {
    await expect(createTailwindCompiler({ maxCandidates: 0 })).rejects.toThrow(RangeError);
    await expect(createTailwindCompiler({ maxStrings: 1.5 })).rejects.toThrow(RangeError);
  });
});

describe("batch priming", () => {
  const sources = [
    "p-2 flex bogus",
    "hover:bg-red-500 md:p-4 dark:text-white",
    "w-[13px] bg-[#123456] group-hover:underline",
    "flex p-2 focus:ring-2 not-a-class",
  ];

  it("yields the records of the per-string path with one sheet rebuild", async () => {
    const single = await createTailwindCompiler();
    const batch = await createTailwindCompiler();
    for (const s of sources) single.compileClasses(s);
    // Rule order is cumulative: compare against the single path's records at the final sheet.
    const expected = sources.map((s) => single.compileClasses(s));
    const buildsBefore = batch.stats.builds;
    batch.prime(sources);
    expect(batch.stats.builds - buildsBefore).toBe(1);
    const actual = sources.map((s) => batch.compileClasses(s));
    expect(batch.stats.builds - buildsBefore).toBe(1);
    expect(single.stats.builds).toBeGreaterThan(batch.stats.builds);
    expect(actual.map((r) => ({ ...r, generation: 0 }))).toEqual(
      expected.map((r) => ({ ...r, generation: 0 })),
    );
    expect(batch.css).toBe(single.css);
  });

  it("does not rebuild for tokens already known", async () => {
    const compiler = await createTailwindCompiler();
    compiler.prime(sources);
    const { builds } = compiler.stats;
    compiler.prime(sources);
    expect(compiler.stats.builds).toBe(builds);
  });
});

describe("selectors that name svg", () => {
  it("compiles them to rules that match nothing", () => {
    const result = tw.compileClasses(
      "[&_svg]:p-1 [&>svg]:hidden [&_svg:not([class*='size-'])]:flex",
    );
    expect(result.unsupported).toEqual([]);
    expect(result.unknown).toEqual([]);
    expect(result.records).toEqual([]);
  });
});
