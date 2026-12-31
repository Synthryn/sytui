/** Maps official Tailwind selectors and at-rules onto the frozen record condition AST. */
import { at } from "../runtime/indexed.ts";
import { unreachable } from "../runtime/unreachable.ts";
import type { Condition, MediaFeature, STATES } from "./contract.ts";
import {
  complexSpecificity,
  parseSelectorList,
  type Complex,
  type Compound,
  type Simple,
  type Specificity,
} from "./selector.ts";

/** A CSS construct the record contract has no condition for; never silently dropped. */
export class UnsupportedError extends Error {}

function unsupported(reason: string): never {
  throw new UnsupportedError(reason);
}

const NO_UPPER_BOUND = 0xffffffff;
const STATE_BY_PSEUDO: Record<string, (typeof STATES)[number]> = {
  hover: "hover",
  focus: "focus",
  "focus-visible": "focus-visible",
  "focus-within": "focus-within",
  active: "active",
  disabled: "disabled",
  checked: "checked",
  visited: "visited",
  required: "required",
  invalid: "invalid",
  valid: "valid",
  optional: "optional",
  "user-invalid": "user-invalid",
  "user-valid": "user-valid",
  empty: "empty",
  "first-child": "first",
  "last-child": "last",
  // Tailwind's `open` is `[open], :popover-open, :open`; one terminal state covers all three.
  "popover-open": "expanded",
  open: "expanded",
};

function all(children: Condition[]): Condition {
  return children.length === 1 ? at(children, 0) : { kind: "and", children };
}

function any(children: Condition[]): Condition {
  return children.length === 1 ? at(children, 0) : { kind: "or", children };
}

interface RelationMarker {
  relation: "group" | "peer";
  name: string;
}

function marker(simple: Simple): RelationMarker | undefined {
  if (simple.t !== "class") return undefined;
  const m = /^(group|peer)(?:\/(.*))?$/u.exec(simple.name);
  return m === null
    ? undefined
    : { relation: m[1] === "group" ? "group" : "peer", name: m[2] ?? "" };
}

/** `:where(.group)` / `.group` marker of a relation compound, if any. */
function relationMarker(compound: Compound): RelationMarker | undefined {
  for (const simple of compound) {
    const direct = marker(simple);
    if (direct !== undefined) return direct;
    if (simple.t === "pseudo" && simple.name === "where" && simple.args?.length === 1) {
      const only = at(simple.args, 0).parts;
      const sole = only.length === 1 ? only[0] : undefined;
      if (sole?.length === 1) return marker(at(sole, 0));
    }
  }
  return undefined;
}

function argConditions(args: Complex[], owner: string): Condition {
  const seen = new Set<string>();
  const alternatives = args
    .map((arg) => {
      if (arg.parts.length !== 1) unsupported("combinator inside a state selector");
      return all(compoundConditions(at(arg.parts, 0), owner));
    })
    .filter((condition) => {
      const key = JSON.stringify(condition);
      return !seen.has(key) && seen.add(key);
    });
  return any(alternatives);
}

/** `:has(compound)` / `:has(> compound)`: some descendant / child satisfies the compound. */
function hasConditions(args: Complex[], owner: string): Condition {
  const alternatives = args.map((arg): Condition => {
    if (arg.parts.length !== 1) unsupported("combinator inside :has()");
    if (arg.lead !== undefined && arg.lead !== ">") unsupported(`:has(${arg.lead} ...)`);
    return {
      kind: "relation",
      relation: arg.lead === ">" ? "child" : "descendant",
      name: "",
      inner: all(compoundConditions(at(arg.parts, 0), owner)),
    };
  });
  return any(alternatives);
}

/** `:dir(ltr)` / `:dir(rtl)` as the whole argument: the nearest `dir` attribute, `ltr` when none. */
function directionOf(arg: Complex): Condition | undefined {
  const only = arg.parts.length === 1 ? arg.parts[0] : undefined;
  const pseudo = only?.length === 1 ? only[0] : undefined;
  if (pseudo?.t !== "pseudo" || pseudo.name !== "dir") return undefined;
  const value = pseudo.raw.trim().toLowerCase();
  if (value !== "ltr" && value !== "rtl") return unsupported(`:dir(${value})`);
  return { kind: "attr", namespace: "html", name: "dir", op: "equal", value };
}

const PARTIAL_MATCHES: Record<string, "includes" | "prefix" | "suffix" | "substring"> = {
  "~=": "includes",
  "^=": "prefix",
  "$=": "suffix",
  "*=": "substring",
};

function attrConditions(s: Extract<Simple, { t: "attr" }>): Condition[] {
  const namespace = s.name.startsWith("aria-") ? "aria" : s.name.startsWith("data-") ? "data" : "";
  if (s.name === "open" && s.op === "") return [{ kind: "state", name: "expanded" }];
  if (namespace === "") return unsupported(`attribute [${s.name}]`);
  const name = s.name.slice(namespace.length + 1);
  if (s.op === "") return [{ kind: "attr", namespace, name, op: "present", value: "" }];
  if (s.op === "=") return [{ kind: "attr", namespace, name, op: "equal", value: s.value }];
  const op = PARTIAL_MATCHES[s.op];
  if (op !== undefined) return [{ kind: "attr", namespace, name, op, value: s.value }];
  return unsupported(`attribute operator ${s.op}`);
}

const AN_PLUS_B = /^(?:([+-]?\d*)n(?:\s*([+-])\s*(\d+))?|([+-]?\d+))$/u;

/** `:nth-child(odd | even | B | An+B)` and its `-last-` form; `of <selector>` is not matched. */
function nthCondition(s: Extract<Simple, { t: "pseudo" }>): Condition {
  const arg = s.raw.trim().toLowerCase();
  const fromEnd = s.name === "nth-last-child";
  if (!fromEnd && (arg === "odd" || arg === "even")) return { kind: "state", name: arg };
  const spelled = arg === "odd" ? "2n+1" : arg === "even" ? "2n" : arg;
  const match = AN_PLUS_B.exec(spelled);
  if (match === null) return unsupported(`:${s.name}(${arg})`);
  const [, step, sign, offset, lone] = match;
  const a =
    step === undefined ? 0 : step === "" || step === "+" ? 1 : step === "-" ? -1 : Number(step);
  const b = lone === undefined ? Number(`${sign ?? ""}${offset ?? 0}`) : Number(lone);
  if (Math.abs(a) > 999999 || Math.abs(b) > 999999) return unsupported(`:${s.name}(${arg})`);
  return { kind: "state", name: `${fromEnd ? "nth-last" : "nth"}(${a},${b})` };
}

function pseudoConditions(s: Extract<Simple, { t: "pseudo" }>, owner: string): Condition[] {
  if (s.element) return unsupported(`pseudo-element ::${s.name}`);
  if (s.args === undefined) return plainPseudoConditions(s);
  if (s.name === "is" || s.name === "where" || s.name === "matches") {
    // Tailwind's `ltr:`/`rtl:` list `:dir()` beside its `[dir]` fallbacks; `:dir()` is the nearest-wins one.
    const dir = s.args.map(directionOf).find((found) => found !== undefined);
    if (dir !== undefined) return [dir];
    return [argConditions(s.args, owner)];
  }
  if (s.name === "has") return [hasConditions(s.args, owner)];
  if (s.name === "not") return [{ kind: "not", inner: argConditions(s.args, owner) }];
  if (s.name === "nth-child" || s.name === "nth-last-child") return [nthCondition(s)];
  return unsupported(`:${s.name}`);
}

/** A pseudo-class written without an argument list. */
function plainPseudoConditions(s: Extract<Simple, { t: "pseudo" }>): Condition[] {
  const state = STATE_BY_PSEUDO[s.name];
  if (state !== undefined) return [{ kind: "state", name: state }];
  // `:enabled` is every node without the disabled state; `:only-child` is both ends at once.
  if (s.name === "enabled") return [{ kind: "not", inner: { kind: "state", name: "disabled" } }];
  if (s.name === "read-only" || s.name === "placeholder-shown") {
    const name = s.name === "read-only" ? "html-readonly" : "html-placeholder-shown";
    return [{ kind: "attr", namespace: "aria", name, op: "equal", value: "true" }];
  }
  if (s.name === "only-child") {
    return [
      { kind: "state", name: "first" },
      { kind: "state", name: "last" },
    ];
  }
  if (s.name === "nth-child" || s.name === "nth-last-child") return [nthCondition(s)];
  return unsupported(`:${s.name}`);
}

function simpleConditions(s: Simple, owner: string): Condition[] {
  switch (s.t) {
    case "univ":
      return [];
    case "class":
      if (s.name === owner) return [];
      return unsupported(`class .${s.name}`);
    case "id":
    case "type":
    case "nest":
      return unsupported(`${s.t} selector`);
    case "attr":
      return attrConditions(s);
    case "pseudo":
      return pseudoConditions(s, owner);
    default:
      return unreachable(s);
  }
}

function compoundConditions(compound: Compound, owner: string): Condition[] {
  // No element is an `<svg>`, so a compound that names one is valid and matches nothing.
  if (compound.some((s) => s.t === "type" && s.name === "svg")) {
    return [{ kind: "or", children: [] }];
  }
  return compound.flatMap((s) => simpleConditions(s, owner));
}

/**
 * The one complex selector of `:is()/:where()` that the candidate's element matches it by: the only
 * one there is, or the only one naming the candidate (`:is(.a, .b)` is how `.a, .b { &:hover }` is
 * emitted, and an element compiled for `.a` carries `.a`).
 */
function wrappedSelector(s: Simple, candidate: string): Complex | undefined {
  if (s.t !== "pseudo" || (s.name !== "is" && s.name !== "where")) return undefined;
  if (s.args === undefined) return undefined;
  const fitting = s.args.length === 1 ? s.args : s.args.filter((arg) => mentions(arg, candidate));
  return fitting.length === 1 ? fitting[0] : undefined;
}

/** Inlines `:is()/:where()` that only wrap one complex selector so relations become visible. */
function flatten(c: Complex, candidate: string): Complex {
  const parts: Compound[] = [];
  const combs: string[] = [];
  const push = (compound: Compound, comb: string | undefined): void => {
    if (comb !== undefined) combs.push(comb);
    parts.push(compound);
  };
  c.parts.forEach((compound, index) => {
    const left = index === 0 ? undefined : c.combs[index - 1];
    let wrapped = -1;
    let only: Complex | undefined;
    for (let i = 0; i < compound.length && only === undefined; i++) {
      only = wrappedSelector(at(compound, i), candidate);
      wrapped = i;
    }
    if (only === undefined) {
      push(compound, left);
      return;
    }
    const inner = flatten(only, candidate);
    const rest = compound.filter((_, i) => i !== wrapped);
    const last = inner.parts.at(-1);
    if (rest.length === 0) {
      inner.parts.forEach((p, i) => push(p, i === 0 ? left : inner.combs[i - 1]));
    } else if (last !== undefined) {
      // `.x:is(ANCESTOR *)` and `:is(ANCESTOR .x):focus`: the wrapped compound's own simples and
      // the last wrapped one describe the same subject.
      inner.parts.slice(0, -1).forEach((p, i) => push(p, i === 0 ? left : inner.combs[i - 1]));
      const comb = inner.parts.length > 1 ? inner.combs.at(-1) : left;
      push([...last.filter((s) => s.t !== "univ"), ...rest], comb);
    } else {
      push(compound, left);
    }
  });
  return { parts, combs };
}

export interface MappedSelector {
  /** Evaluated at the node carrying the candidate. */
  readonly conditions: Condition[];
  /** Which node the declarations style: the candidate's node, its children or its descendants. */
  readonly subject: "self" | "child" | "descendant";
  /** Evaluated at each styled child/descendant; empty for `self`. */
  readonly filter: Condition[];
  readonly specificity: Specificity;
}

function holds(compound: Compound, candidate: string): boolean {
  return compound.some((s) => s.t === "class" && s.name === candidate);
}

/** Every alternative of a selector list that carries the candidate, each with its own specificity. */
export function mapSelectors(
  selector: string,
  candidate: string,
): { mapped: MappedSelector[]; refused: string[]; inapplicable: boolean } {
  const list = parseSelectorList(selector);
  const mapped: MappedSelector[] = [];
  const refused: string[] = [];
  let inapplicable = false;
  for (const complex of list) {
    if (list.length > 1 && !mentions(complex, candidate)) continue;
    // A terminal tree holds no svg element: a selector that needs one matches nothing.
    if (complex.parts.some((compound) => compound.some(isSvg))) {
      inapplicable = true;
      continue;
    }
    try {
      const one = mapComplex(complex, candidate);
      if (one !== undefined) mapped.push(one);
    } catch (error) {
      if (!(error instanceof UnsupportedError)) throw error;
      refused.push(error.message);
    }
  }
  return { mapped, refused, inapplicable };
}

const isSvg = (simple: Simple): boolean => simple.t === "type" && simple.name === "svg";

function mentions(complex: Complex, candidate: string): boolean {
  return complex.parts.some((compound) =>
    compound.some(
      (s) =>
        (s.t === "class" && s.name === candidate) ||
        (s.t === "pseudo" && s.args?.some((arg) => mentions(arg, candidate)) === true),
    ),
  );
}

/**
 * Maps a resolved, single-complex official selector. The candidate's class sits on the subject
 * (`.x:hover`) or on the parent of the subject (`.space-x-2 > :not(:last-child)`, `.x *`).
 * Returns `undefined` when the rule is not owned by the candidate (only a group/peer marker).
 */
function mapComplex(original: Complex, candidate: string): MappedSelector | undefined {
  const complex = flatten(original, candidate);
  const last = complex.parts.length - 1;
  let owner = last;
  if (!holds(at(complex.parts, last), candidate)) {
    if (marker({ t: "class", name: candidate }) !== undefined) return undefined;
    owner = last - 1;
    if (owner < 0 || !holds(at(complex.parts, owner), candidate)) {
      return unsupported("candidate is not the selector subject");
    }
  }
  let subject: MappedSelector["subject"] = "self";
  let filter: Condition[] = [];
  if (owner !== last) {
    const comb = complex.combs[owner];
    if (comb !== ">" && comb !== " ") return unsupported(`target combinator ${comb}`);
    subject = comb === ">" ? "child" : "descendant";
    filter = compoundConditions(at(complex.parts, last), "");
  }
  const conditions = compoundConditions(at(complex.parts, owner), candidate);
  for (let i = owner - 1; i >= 0; i--) {
    const compound = at(complex.parts, i);
    const found = relationMarker(compound);
    const comb = complex.combs[i];
    if (found === undefined) {
      if (comb !== " ") return unsupported(`ancestor/sibling combinator ${comb} without a marker`);
      conditions.push({
        kind: "relation",
        relation: "ancestor",
        name: "",
        inner: all(compoundConditions(compound, "")),
      });
      continue;
    }
    if (comb !== (found.relation === "group" ? " " : "~")) {
      return unsupported(`${found.relation} with combinator ${comb}`);
    }
    const rest = compound.filter((s) => {
      if (marker(s) !== undefined) return false;
      return !(
        s.t === "pseudo" &&
        s.name === "where" &&
        s.args?.length === 1 &&
        relationMarker([s])
      );
    });
    conditions.push({
      kind: "relation",
      relation: found.relation,
      name: found.name,
      inner: all(compoundConditions(rest, "")),
    });
  }
  return { conditions, subject, filter, specificity: complexSpecificity(original) };
}

const LENGTH = /^([0-9]*\.?[0-9]+)(rem|em|px|ch)$/u;

function columns(text: string): number {
  const m = LENGTH.exec(text.trim());
  if (m === null) return unsupported(`length ${text}`);
  const n = Number(m[1]);
  // A cell is 8px wide and `1ch`; a rem of 16px is two columns, as for a width.
  if (m[2] === "ch") return n;
  return m[2] === "px" ? n / 8 : n * 2;
}

interface Range {
  min: number;
  max: number;
}

function width(feature: string, into: Range): boolean {
  const legacy = /^\(\s*(min|max)-width\s*:\s*([^)]+?)\s*\)$/u.exec(feature);
  const modern = /^\(\s*width\s*(>=|<=|>|<)\s*([^)]+?)\s*\)$/u.exec(feature);
  let op: string;
  let value: number;
  if (legacy !== null) {
    op = legacy[1] === "min" ? ">=" : "<=";
    value = columns(at(legacy, 2));
  } else if (modern !== null) {
    op = at(modern, 1);
    value = columns(at(modern, 2));
  } else return false;
  // Columns are integers: min is inclusive, max exclusive.
  if (op === ">=") into.min = Math.max(into.min, Math.ceil(value));
  else if (op === ">") into.min = Math.max(into.min, Math.floor(value) + 1);
  else if (op === "<") into.max = Math.min(into.max, Math.ceil(value));
  else into.max = Math.min(into.max, Math.floor(value) + 1);
  return true;
}

function features(query: string): string[] {
  return query.trim().split(/\s+and\s+/u);
}

/** `(query: yes)` is `feature = 1`; `(query: no)`, when present, is `feature = 0`. */
const BOOLEAN_FEATURES: readonly {
  query: string;
  feature: MediaFeature;
  yes: string;
  no?: string;
}[] = [
  { query: "hover", feature: "hover", yes: "hover", no: "none" },
  { query: "any-hover", feature: "hover", yes: "hover", no: "none" },
  { query: "pointer", feature: "pointer-fine", yes: "fine" },
  { query: "pointer", feature: "pointer-coarse", yes: "coarse" },
  { query: "pointer", feature: "pointer-none", yes: "none" },
  { query: "any-pointer", feature: "pointer-fine", yes: "fine" },
  { query: "any-pointer", feature: "pointer-coarse", yes: "coarse" },
  { query: "any-pointer", feature: "pointer-none", yes: "none" },
  { query: "orientation", feature: "orientation-portrait", yes: "portrait", no: "landscape" },
  { query: "forced-colors", feature: "forced-colors", yes: "active", no: "none" },
  { query: "prefers-contrast", feature: "prefers-contrast-more", yes: "more", no: "no-preference" },
  { query: "prefers-contrast", feature: "prefers-contrast-less", yes: "less" },
  {
    query: "prefers-reduced-motion",
    feature: "prefers-reduced-motion",
    yes: "reduce",
    no: "no-preference",
  },
  { query: "prefers-color-scheme", feature: "dark", yes: "dark", no: "light" },
];

function media(params: string): Condition[] {
  const query = params.trim();
  const negated = /^not\s+/u.exec(query);
  if (negated !== null) {
    return [{ kind: "not", inner: all(media(query.slice(negated[0].length))) }];
  }
  const out: Condition[] = [];
  const range: Range = { min: 0, max: NO_UPPER_BOUND };
  for (const feature of features(query.replace(/^only\s+/u, ""))) {
    if (feature === "screen" || feature === "all") continue;
    // A terminal user agent is never printed.
    if (feature === "print") {
      out.push({ kind: "media", feature: "print", value: 1 });
      continue;
    }
    if (width(feature, range)) continue;
    // Media Queries: a character-cell device is a grid device.
    if (feature === "(grid)") {
      out.push({ kind: "media", feature: "grid", value: 1 });
      continue;
    }
    const m = /^\(\s*([a-z-]+)\s*:\s*([a-z-]+)\s*\)$/u.exec(feature);
    const known = BOOLEAN_FEATURES.find(
      (f) => f.query === m?.[1] && (f.yes === m[2] || f.no === m[2]),
    );
    if (known === undefined) unsupported(`@media ${feature}`);
    out.push({ kind: "media", feature: known.feature, value: known.yes === m?.[2] ? 1 : 0 });
  }
  if (range.min > 0) out.push({ kind: "media", feature: "min-columns", value: range.min });
  if (range.max !== NO_UPPER_BOUND) {
    out.push({ kind: "media", feature: "max-columns", value: range.max });
  }
  return out;
}

function container(params: string): Condition[] {
  const m = /^(?:([^\s(]+)\s+)?(\(.*)$/u.exec(params.trim());
  if (m === null) return unsupported(`@container ${params}`);
  const range: Range = { min: 0, max: NO_UPPER_BOUND };
  for (const feature of features(at(m, 2))) {
    if (!width(feature, range)) unsupported(`@container ${feature}`);
  }
  // An empty range is still a valid contract value: min inclusive, max exclusive.
  return [
    {
      kind: "container",
      name: m[1] ?? "",
      minColumns: range.min,
      maxColumns: Math.max(range.min, range.max),
    },
  ];
}

/** Conditions of one enclosing at-rule; `@layer` is handled by the caller. */
export function atRuleConditions(name: string, params: string): Condition[] {
  switch (name) {
    case "media":
      return media(params);
    case "container":
      return container(params);
    case "supports":
      return [{ kind: "supports", query: params }];
    default:
      return unsupported(`@${name}`);
  }
}
