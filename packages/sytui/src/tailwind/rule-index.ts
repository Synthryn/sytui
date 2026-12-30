/** The class-rule index of a compiled sheet and the records derived from it. */
import type { ChildNode } from "postcss";
import { logSuppressedFailure } from "../core/logging.ts";
import { isThemeVariableName } from "../theme-provider/scope-host.ts";
import { parseCss } from "../runtime/css-parse.ts";
import { at } from "../runtime/indexed.ts";
import { atRuleConditions, UnsupportedError, mapSelectors } from "./conditions.ts";
import {
  type Condition,
  type Declaration,
  type ProgramRecord,
  RECORD_LIMITS,
  RecordContractError,
} from "./contract.ts";
import {
  type TreeBlock,
  type TreeNode,
  type TreeRule,
  readTree,
  treeOf,
  walkTree,
} from "./rule-tree.ts";
import { type Specificity, unescapeIdent } from "./selector.ts";

const CLASS_TOKEN = /\.((?:\\[0-9a-fA-F]{1,6}\s?|\\.|[^\s.#[\]:>+~,()*&\\])+)/gu;

type Declared = Pick<Declaration, "property" | "value" | "important">;

export interface Branch {
  id: number;
  /** Position of the owning rule in the candidate's rule list, for `ruleOrder` refresh. */
  readonly slot: number;
  readonly selector: string;
  readonly conditions: Condition;
  readonly subject: ProgramRecord["subject"];
  readonly filter: Condition;
  readonly layer: string;
  readonly specificity: Specificity;
  readonly declarations: readonly Declared[];
}
interface RuleRef {
  readonly rule: TreeRule;
  readonly selector: string;
  readonly order: number;
}
type Default = ProgramRecord["customPropertyDefaults"][number];
export interface Index {
  readonly tree: readonly TreeNode[];
  readonly byClass: Map<string, RuleRef[]>;
  /** Every official custom-property default of the sheet, in document order. */
  readonly defaults: ReadonlyMap<string, Default>;
  readonly layers: LayerOrder;
}
/** Cascade layers of the sheet: full name per `@layer` block and rank (1 = weakest) per full name. */
interface LayerOrder {
  readonly nameOf: ReadonlyMap<TreeBlock, string>;
  readonly rank: ReadonlyMap<string, number>;
}
const VAR_REF = /var\(\s*(--[^\s,)]+)/gu;

/** Only the defaults the declarations reference, directly or through other defaults. */
export function usedDefaults(
  declared: readonly Declared[],
  defaults: ReadonlyMap<string, Default>,
): Default[] {
  const used = new Set<string>();
  const queue: string[] = [];
  const scan = (text: string): void => {
    for (const match of text.matchAll(VAR_REF)) {
      const name = match[1];
      if (name !== undefined && defaults.has(name) && !used.has(name)) {
        used.add(name);
        queue.push(name);
      }
    }
  };
  for (const declaration of declared) scan(declaration.value);
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    scan(defaults.get(queue[cursor] ?? "")?.value ?? "");
  }
  return [...defaults.values()].filter((entry) => used.has(entry.name));
}

/**
 * What the sheet declares at `:root` for `names` and for every variable their values refer to.
 * Registered `--tw-*` properties that do not inherit are not the theme's.
 */
export function themeDefaults(
  names: ReadonlySet<string>,
  defaults: ReadonlyMap<string, Default>,
): Readonly<Record<string, string>> {
  const references = [...names].map((name) => ({
    property: name,
    value: `var(${name})`,
    important: false,
  }));
  return Object.fromEntries(
    usedDefaults(references, defaults).flatMap(({ name, value, inherits }) =>
      inherits && isThemeVariableName(name) ? [[name, value]] : [],
    ),
  );
}

/** The selector's alternatives: it splits at commas outside brackets and parentheses. */
function alternatives(selector: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < selector.length; index += 1) {
    const char = selector[index];
    if (char === "(" || char === "[") depth += 1;
    else if (char === ")" || char === "]") depth -= 1;
    else if (char === "," && depth === 0) {
      out.push(selector.slice(start, index).trim());
      start = index + 1;
    }
  }
  out.push(selector.slice(start).trim());
  return out;
}

function resolveSelector(rule: TreeRule): string {
  let parent = rule.parent;
  // Nesting reaches through at-rules: `&:focus` inside `&:hover { @media (hover) {` is one selector.
  while (parent?.type === "atrule") parent = parent.parent;
  if (parent?.type !== "rule") return rule.selector;
  // One selector for each pair of an outer and an inner entry, as CSS nesting means it.
  const outers = alternatives(resolveSelector(parent));
  return alternatives(rule.selector)
    .flatMap((inner) =>
      outers.map((outer) =>
        inner.includes("&") ? inner.replaceAll("&", outer) : `${outer} ${inner}`,
      ),
    )
    .join(", ");
}

function hasClassRule(block: TreeBlock): boolean {
  return block.nodes.some(
    (node) =>
      (node.type === "rule" && node.selector.includes(".")) ||
      (node.type === "atrule" && node.name !== "layer" && hasClassRule(node)),
  );
}

/** CSS Cascade 5: layers rank by first appearance; a layer's own rules outrank its nested layers. */
function layerOrder(tree: readonly TreeNode[]): LayerOrder {
  const nameOf = new Map<TreeBlock, string>();
  const children = new Map<string, string[]>([["", []]]);
  let anonymous = 0;
  const declare = (parent: string, path: string): string => {
    let full = parent;
    for (const part of path.split(".")) {
      const next = full === "" ? part : `${full}.${part}`;
      if (!children.has(next)) {
        children.set(next, []);
        children.get(full)?.push(next);
      }
      full = next;
    }
    return full;
  };
  const visit = (nodes: readonly TreeNode[], parent: string): void => {
    for (const node of nodes) {
      if (node.type === "decl") continue;
      if (node.type !== "atrule" || node.name !== "layer") {
        visit(node.nodes, parent);
        continue;
      }
      const names = node.params.split(",").map((name) => name.trim());
      if (node.nodes.length === 0) for (const name of names) declare(parent, name);
      else {
        const full = declare(parent, names[0] === "" ? `(anonymous-${++anonymous})` : at(names, 0));
        nameOf.set(node, full);
        visit(node.nodes, full);
      }
    }
  };
  visit(tree, "");
  const rank = new Map<string, number>();
  const number = (name: string): void => {
    for (const child of children.get(name) ?? []) number(child);
    if (name !== "") rank.set(name, rank.size + 1);
  };
  number("");
  // A sheet whose classes all sit in one layer (Tailwind's own utilities) has nothing to order.
  const styled = new Set(
    [...nameOf].filter(([block]) => hasClassRule(block)).map(([, name]) => name),
  );
  if (styled.size < 2) rank.clear();
  return { nameOf, rank };
}

/**
 * The engine compares specificity before rule order and knows only layered against unlayered, so the
 * layer's rank travels in the high byte of the id count (which the contract bounds at 65535).
 */
export function layeredSpecificity(
  { rank }: LayerOrder,
  layer: string,
  important: boolean,
  [ids, classes, types]: Specificity,
): Specificity {
  const own = rank.get(layer);
  if (own === undefined || rank.size > 254) return [ids, classes, types];
  return [(important ? rank.size + 1 - own : own) * 256 + Math.min(ids, 255), classes, types];
}

/** Whether an at-rule other than `@layer` encloses the rule (`:root` inside `@media` is not a constant). */
function conditional(rule: TreeRule): boolean {
  for (let p: TreeBlock | undefined = rule.parent; p !== undefined; p = p.parent)
    if (p.type === "atrule" && p.name !== "layer") return true;
  return false;
}

const ROOT_SELECTORS = new Set([":root", ":host", ":root, :host", "html"]);
/** At-rules whose blocks are not style rules of the page. */
const NOT_STYLE_RULES =
  /^(?:theme|utility|custom-variant|property|font-face|(?:-\w+-)?keyframes)$/u;

/**
 * Rules of a hand-written sheet that no element can match, because nothing in them names a class.
 * A `:root` block that declares custom properties is read for their values and is not one.
 */
export function unmatchedRules(css: string): { selector: string; line: number }[] {
  const out: { selector: string; line: number }[] = [];
  const visit = (nodes: readonly ChildNode[]): void => {
    for (const node of nodes) {
      if (node.type === "atrule") {
        if (!NOT_STYLE_RULES.test(node.name)) visit(node.nodes ?? []);
        continue;
      }
      if (node.type !== "rule") continue;
      const variables = node.nodes.some((d) => d.type === "decl" && d.prop.startsWith("--"));
      if (variables && ROOT_SELECTORS.has(node.selector)) continue;
      let nested = false;
      node.walkRules((rule) => {
        nested ||= rule.selector.includes(".");
      });
      if (nested) continue;
      for (const selector of alternatives(node.selector)) {
        if (!selector.includes(".")) out.push({ selector, line: node.source?.start?.line ?? 0 });
      }
    }
  };
  if (css.includes("{")) visit(parseCss(css).nodes);
  return out;
}

/** The `font-variant-numeric` words that ask for figures nothing here draws differently. */
const UNDRAWN_NUMERIC: ReadonlySet<string> = new Set([
  "ordinal",
  "slashed-zero",
  "lining-nums",
  "oldstyle-nums",
  "diagonal-fractions",
  "stacked-fractions",
]);

/** Tailwind's numeric utilities each set one of these and share one `font-variant-numeric` list. */
const NUMERIC_PARTS: ReadonlySet<string> = new Set([
  "--tw-ordinal",
  "--tw-slashed-zero",
  "--tw-numeric-figure",
  "--tw-numeric-spacing",
  "--tw-numeric-fraction",
]);

/**
 * Only tabular figures are drawn and the engine takes one keyword: a list keeps `tabular-nums` and
 * the other words are reported in `ignored`.
 */
function drawnNumeric(declaration: Declared, ignored: Set<string>): Declared {
  const { property, value } = declaration;
  if (NUMERIC_PARTS.has(property)) {
    if (UNDRAWN_NUMERIC.has(value)) ignored.add(value);
    // Proportional figures are what `normal` draws.
    return value === "proportional-nums" ? { ...declaration, value: "normal" } : declaration;
  }
  if (property !== "font-variant-numeric") return declaration;
  if (value.includes("var(--tw-numeric-spacing")) {
    return { ...declaration, value: "var(--tw-numeric-spacing, normal)" };
  }
  const words = value.split(/\s+/u);
  const undrawn = words.filter((word) => UNDRAWN_NUMERIC.has(word));
  if (undrawn.length === 0) return declaration;
  for (const word of undrawn) ignored.add(word);
  return { ...declaration, value: words.includes("tabular-nums") ? "tabular-nums" : "normal" };
}

/** Official emitted order = document pre-order over every rule, exactly as postcss walks it. */
function buildIndex(tree: readonly TreeNode[]): Index {
  const byClass = new Map<string, RuleRef[]>();
  let order = 0;
  const defaults = new Map<string, Default>();
  walkTree(tree, (node) => {
    if (node.type !== "rule") return;
    const ref: RuleRef = { rule: node, selector: resolveSelector(node), order: order++ };
    for (const match of ref.selector.matchAll(CLASS_TOKEN)) {
      const name = unescapeIdent(at(match, 1));
      const list = byClass.get(name);
      if (list === undefined) byClass.set(name, [ref]);
      else if (list[list.length - 1] !== ref) list.push(ref);
    }
  });
  walkTree(tree, (node) => {
    if (
      node.type === "rule" &&
      ROOT_SELECTORS.has(node.selector) &&
      node.parent?.type !== "rule" &&
      !conditional(node)
    ) {
      walkTree(node.nodes, (d) => {
        if (d.type === "decl" && d.prop.startsWith("--"))
          defaults.set(d.prop, { name: d.prop, value: d.value, inherits: true });
      });
    }
  });
  walkTree(tree, (node) => {
    if (node.type !== "atrule" || node.name !== "property") return;
    let value = "initial";
    let inherits = false;
    walkTree(node.nodes, (d) => {
      if (d.type !== "decl") return;
      if (d.prop === "initial-value") value = d.value;
      if (d.prop === "inherits") inherits = d.value === "true";
    });
    defaults.set(node.params, { name: node.params, value, inherits });
  });
  if (defaults.size > RECORD_LIMITS.defaults)
    throw new RecordContractError("tailwind_record.limit");
  return { tree, byClass, defaults, layers: layerOrder(tree) };
}

/** The index of `css`, from its stored rule tree when the snapshot carries one, else parsed. */
export function indexOfSheet(css: string, tree?: readonly unknown[]): Index {
  if (tree !== undefined) {
    try {
      return buildIndex(readTree(tree));
    } catch (error: unknown) {
      // The sheet is still good: parsing it gives the same index.
      logSuppressedFailure("sytui.tailwind.snapshot-tree-unreadable", error);
    }
  }
  return buildIndex(treeOf(css));
}

interface Walk {
  readonly extra: readonly Condition[];
  readonly layer: string;
}

/** Enclosing at-rules of a rule, innermost first, as the cascade reads them outward. */
function enclosing(rule: TreeRule, layers: LayerOrder): Walk {
  const extra: Condition[] = [];
  let layer = "";
  for (let p: TreeBlock | undefined = rule.parent; p !== undefined; p = p.parent) {
    if (p.type !== "atrule") continue;
    if (p.name === "layer") layer ||= layers.nameOf.get(p) ?? p.params;
    else extra.push(...atRuleConditions(p.name, p.params));
  }
  return { extra, layer };
}

/** One unusable rule is reported and skipped; the candidate's other rules still apply, as in CSS. */
export function derive(
  name: string,
  refs: RuleRef[],
  nextId: () => number,
  reuse: Branch[],
  layers: LayerOrder,
): { branches: Branch[]; refused: string[]; ignored: string[]; inapplicable: boolean } {
  const branches: Branch[] = [];
  const refused: string[] = [];
  const ignored = new Set<string>();
  let inapplicable = false;
  const attempt = (work: () => void): void => {
    try {
      work();
    } catch (error) {
      if (!(error instanceof UnsupportedError)) throw error;
      refused.push(error.message);
    }
  };
  refs.forEach((ref, slot) =>
    attempt(() => {
      const selectors = mapSelectors(ref.selector, name);
      const all = selectors.mapped;
      refused.push(...selectors.refused);
      inapplicable ||= selectors.inapplicable;
      const outer = enclosing(ref.rule, layers);
      for (const mapped of all) {
        const emit = (node: TreeBlock, walk: Walk): void => {
          const declarations: Declared[] = [];
          for (const child of node.nodes) {
            if (child.type === "decl") {
              const declaration = {
                property: child.prop,
                value: child.value,
                important: child.important,
              };
              declarations.push(drawnNumeric(declaration, ignored));
            }
          }
          if (declarations.length > 0) {
            branches.push({
              id: reuse[branches.length]?.id ?? nextId(),
              slot,
              selector: ref.rule.selector,
              conditions: { kind: "and", children: [...mapped.conditions, ...walk.extra] },
              subject: mapped.subject,
              filter: { kind: "and", children: mapped.filter },
              layer: walk.layer,
              specificity: mapped.specificity,
              declarations,
            });
          }
          for (const child of node.nodes) {
            if (child.type !== "atrule") continue;
            if (child.name === "layer") {
              const layer = layers.nameOf.get(child) ?? child.params;
              emit(child, { extra: walk.extra, layer });
            } else {
              const extra = [...atRuleConditions(child.name, child.params), ...walk.extra];
              emit(child, { extra, layer: walk.layer });
            }
          }
        };
        emit(ref.rule, outer);
      }
    }),
  );
  return { branches, refused, ignored: [...ignored], inapplicable };
}
