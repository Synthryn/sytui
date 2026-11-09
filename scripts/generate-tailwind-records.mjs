import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { compile } from "tailwindcss";
import { parse } from "postcss";
import { encodeProgramRecord } from "../packages/sytui/src/tailwind/contract.ts";

// This is a finite fixture generator, not the runtime selector compiler.
const candidates = [
  "flex",
  "grid",
  "grid-cols-3",
  "col-span-2",
  "w-1/2",
  "p-4",
  "-mx-2",
  "text-wrap",
  "truncate",
  "bg-red-500/50",
  "bg-linear-to-r",
  "from-red-500",
  "to-blue-500",
  "rounded-full",
  "shadow-md",
  "hover:bg-red-500",
  "group-hover:flex",
  "peer-checked:flex",
  "aria-selected:flex",
  "data-[state=open]:flex",
  "md:flex",
  "@container",
  "@md:flex",
  "dark:bg-red-500",
  "motion-reduce:transition-none",
  "w-[20px]",
  "grid-cols-[1fr_2fr]",
  "focus-visible:flex",
  "hover:focus:flex",
  "p-4!",
  "[color:rebeccapurple]",
];
const root = resolve(import.meta.dirname, "..");
const theme = readFileSync(resolve(root, "node_modules/tailwindcss/theme.css"), "utf8");
const compiler = await compile(`${theme}\n@layer utilities { @tailwind utilities; }`);
const css = compiler.build(candidates);
const ast = parse(css);
const defaults = new Map();
ast.walkRules((rule) => {
  if (rule.selector !== ":root, :host") return;
  rule.walkDecls((d) => defaults.set(d.prop, { name: d.prop, value: d.value, inherits: true }));
});
ast.walkAtRules("property", (rule) => {
  let value = "initial",
    inherits = false;
  rule.walkDecls((d) => {
    if (d.prop === "initial-value") value = d.value;
    if (d.prop === "inherits") inherits = d.value === "true";
  });
  defaults.set(rule.params, { name: rule.params, value, inherits });
});
const allDefaults = [...defaults.values()];
const rules = [];
ast.walkRules((rule) => {
  rules.push(rule);
});
const directory = resolve(root, "packages/sytui/test/fixtures/tailwind-records");
mkdirSync(directory, { recursive: true });
let programId = 1;
const state = (name) => ({ kind: "state", name });
const media = (feature, value = 1) => ({ kind: "media", feature, value });
function candidateConditions(candidate) {
  if (candidate.startsWith("group-hover:"))
    return [{ kind: "relation", relation: "group", name: "", inner: state("hover") }];
  if (candidate.startsWith("peer-checked:"))
    return [{ kind: "relation", relation: "peer", name: "", inner: state("checked") }];
  if (candidate.startsWith("aria-selected:"))
    return [{ kind: "attr", namespace: "aria", name: "selected", op: "equal", value: "true" }];
  if (candidate.startsWith("data-[state=open]:"))
    return [{ kind: "attr", namespace: "data", name: "state", op: "equal", value: "open" }];
  return candidate
    .split(":")
    .slice(0, -1)
    .flatMap((variant) => {
      if (["hover", "focus", "focus-visible"].includes(variant)) return [state(variant)];
      return [];
    });
}
for (const [index, candidate] of candidates.entries()) {
  const escaped = `.${candidate.replace(/[^a-zA-Z0-9_-]/gu, (c) => `\\${c}`)}`;
  const records = [];
  for (const [ruleOrder, rule] of rules.entries()) {
    const start = rule.selector.indexOf(escaped);
    if (start < 0 || /[a-zA-Z0-9_\\-]/u.test(rule.selector[start + escaped.length] ?? "")) continue;
    const conditions = candidateConditions(candidate);
    let layer = "";
    for (let parent = rule.parent; parent !== undefined; parent = parent.parent) {
      if (parent.type !== "atrule") continue;
      if (parent.name === "layer") layer = parent.params + (layer === "" ? "" : `.${layer}`);
      else if (parent.name === "media") {
        if (parent.params === "(hover: hover)") conditions.push(media("hover"));
        else if (parent.params === "(prefers-color-scheme: dark)") conditions.push(media("dark"));
        else if (parent.params === "(prefers-reduced-motion: reduce)")
          conditions.push(media("prefers-reduced-motion"));
        else if (parent.params === "(width >= 48rem)") conditions.push(media("min-columns", 48));
        else throw new Error(`Unmapped fixture media: ${parent.params}`);
      } else if (parent.name === "container") {
        if (parent.params !== "(width >= 28rem)")
          throw new Error(`Unmapped fixture container: ${parent.params}`);
        conditions.push({ kind: "container", name: "", minColumns: 28, maxColumns: 0xffffffff });
      } else if (parent.name === "supports")
        conditions.push({ kind: "supports", query: parent.params });
      else throw new Error(`Unmapped fixture at-rule: ${parent.name}`);
    }
    // These finite selectors have one class plus one pseudo/attribute per local variant;
    // group/peer :where markers contribute zero, but their state contributes one.
    const specificity = [0, 1 + candidateConditions(candidate).length, 0];
    const add = (node, extra) => {
      const ds = node.nodes
        .filter((d) => d.type === "decl")
        .map((d) => ({
          property: d.prop,
          value: d.value,
          important: Boolean(d.important),
          cssLayer: layer,
          specificity,
          ruleOrder,
        }));
      if (ds.length === 0) return;
      const record = {
        programId: programId++,
        candidate,
        declarations: ds,
        conditions: { kind: "and", children: [...conditions, ...extra] },
        customPropertyDefaults: allDefaults,
        source: {
          compiler: "tailwindcss@4.3.5",
          stylesheet: "theme.css + @layer utilities { @tailwind utilities; }",
          selector: rule.selector,
        },
      };
      records.push({ record, wireHex: Buffer.from(encodeProgramRecord(record)).toString("hex") });
    };
    add(rule, []);
    for (const child of rule.nodes) {
      if (child.type === "atrule" && child.name === "supports")
        add(child, [{ kind: "supports", query: child.params }]);
      else if (child.type !== "decl" && child.type !== "comment")
        throw new Error(`Unmapped fixture nesting: ${child.toString()}`);
    }
  }
  if (records.length === 0) throw new Error(`No official rules for ${candidate}`);
  const fixture = { revision: "0.1", candidate, css, programs: records };
  writeFileSync(
    resolve(directory, `${String(index + 1).padStart(2, "0")}.json`),
    `${JSON.stringify(fixture, null, 2)}\n`,
  );
}
