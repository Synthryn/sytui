import type { Condition, MediaFeature } from "../tailwind/contract.ts";
import { unreachable } from "../runtime/unreachable.ts";
import type { StyleEnvironment } from "../public-types-style.ts";
import type { DirectStyleEvidence } from "../react/index.ts";
import type { ElementState } from "./schema.ts";
import { idOf, isPageElement, type Instance, type Page } from "./elements-tree.ts";

/**
 * What the engine can have answered for a condition, as a set of bits. It answers with one of three
 * words; the page does not show all it read, so more than one may stay possible.
 */
type Answers = number;
const TRUE = 1;
const FALSE = 2;
/** The engine had nothing to go by: such a class does not apply, and neither does its `not-`. */
const UNKNOWN = 4;
const EITHER = TRUE | FALSE;
const ANY = EITHER | UNKNOWN;

const of = (value: boolean): Answers => (value ? TRUE : FALSE);

/** The answers of `and` over every pairing of what two parts can answer. */
function both(a: Answers, b: Answers): Answers {
  let out = 0;
  if ((a & FALSE) !== 0 || (b & FALSE) !== 0) out |= FALSE;
  if ((a & TRUE) !== 0 && (b & TRUE) !== 0) out |= TRUE;
  if (((a & UNKNOWN) !== 0 && (b & ~FALSE) !== 0) || ((b & UNKNOWN) !== 0 && (a & ~FALSE) !== 0)) {
    out |= UNKNOWN;
  }
  return out;
}

const negated = (a: Answers): Answers =>
  (a & UNKNOWN) | ((a & TRUE) === 0 ? 0 : FALSE) | ((a & FALSE) === 0 ? 0 : TRUE);

const either = (a: Answers, b: Answers): Answers => negated(both(negated(a), negated(b)));

/** The `@supports` questions the engine has an answer to; any other makes a class not apply. */
const SUPPORTS: ReadonlyMap<string, boolean> = new Map([
  ["(background-image: linear-gradient(in lab, red, red))", true],
  ["(color: color-mix(in lab, red, red))", true],
  [
    "((-webkit-hyphens: none) and (not (margin-trim: block))) or ((-moz-orient: inline) and (not (color:rgb(from red r g b))))",
    false,
  ],
]);

/** What the page and its surroundings tell about one frame. */
export interface ConditionFacts {
  readonly columns: number;
  readonly environment: StyleEnvironment | null;
  /** Cells draw the surfaces; null where that is not known. */
  readonly grid: boolean | null;
  readonly pixelLayout: boolean;
  /** Elements under the pointer, under a pressed one and around the focus. */
  readonly hovered: ReadonlySet<Instance>;
  readonly active: ReadonlySet<Instance>;
  readonly focused: Instance | null;
  readonly focusVisible: boolean;
  readonly focusWithin: ReadonlySet<Instance>;
  /** Elements the engine was given a state of, whatever it was. */
  readonly bound: ReadonlySet<string>;
  readonly evidence: ReadonlyMap<bigint, DirectStyleEvidence>;
}

/** Whether `condition` holds at `instance`; null when the page does not tell. */
export function holds(
  page: Page,
  facts: ConditionFacts,
  instance: Instance,
  condition: Condition,
): boolean | null {
  const answers = answer({ page, facts }, instance, condition);
  if (answers === TRUE) return true;
  return (answers & TRUE) === 0 ? false : null;
}

interface Scene {
  readonly page: Page;
  readonly facts: ConditionFacts;
}

function answer(scene: Scene, at: Instance, condition: Condition): Answers {
  switch (condition.kind) {
    case "and":
      return condition.children.reduce((all, child) => both(all, answer(scene, at, child)), TRUE);
    case "or":
      return condition.children.reduce(
        (any, child) => either(any, answer(scene, at, child)),
        FALSE,
      );
    case "not":
      return negated(answer(scene, at, condition.inner));
    case "state":
      return state(scene, at, condition.name);
    case "attr":
      return attribute(scene, at, condition);
    case "relation":
      return relation(scene, at, condition);
    case "media":
      // A theme around the element can have a scheme of its own.
      if (condition.feature === "dark" && hasTheme(at)) return EITHER;
      return media(scene.facts, condition.feature, condition.value);
    case "container":
      return container(scene, at, condition);
    case "supports": {
      const verdict = SUPPORTS.get(condition.query.trim());
      return verdict === undefined ? UNKNOWN : of(verdict);
    }
    default:
      return unreachable(condition);
  }
}

/** A scope only carries a theme: it has no place in the engine's tree. */
export function parentOf(instance: Instance): Instance | null {
  let parent = instance.parent;
  while (parent?.kind === "scope") parent = parent.parent;
  return parent;
}

function hasTheme(at: Instance): boolean {
  for (let up: Instance | null = at; up !== null; up = up.parent) {
    if (up.scopeId !== 0) return true;
  }
  return false;
}

/** What the engine has under an element, raw text included. */
function childrenOf(instance: Instance): readonly Instance[] {
  return instance.children.flatMap((child) => {
    if (child.hidden || !child.emitted) return [];
    return child.kind === "scope" ? childrenOf(child) : [child];
  });
}

const isText = ({ type }: Instance): boolean => type === "#text";

/** The elements beside `instance`, itself among them; loose text is none. */
function siblingsOf(instance: Instance): readonly Instance[] {
  const parent = parentOf(instance);
  if (parent === null) return [instance];
  return childrenOf(parent).filter((child) => child === instance || !isText(child));
}

function state(scene: Scene, at: Instance, name: string): Answers {
  if (name === "empty") return of(childrenOf(at).length === 0);
  const siblings = siblingsOf(at);
  const position = siblings.indexOf(at) + 1;
  if (position === 0) return ANY;
  switch (name) {
    case "first":
      return of(position === 1);
    case "last":
      return of(position === siblings.length);
    case "odd":
      return of(position % 2 === 1);
    case "even":
      return of(position % 2 === 0);
    default:
      break;
  }
  const nth = /^nth(-last)?\((-?\d+),(-?\d+)\)$/u.exec(name);
  if (nth !== null) {
    const index = nth[1] === undefined ? position : siblings.length + 1 - position;
    return of(isNth(index, Number(nth[2]), Number(nth[3])));
  }
  return withEvidence(scene, at, isInState(scene, at, name));
}

function isNth(index: number, step: number, offset: number): boolean {
  const distance = index - offset;
  return step === 0 ? distance === 0 : distance % step === 0 && distance / step >= 0;
}

/** `value` where the engine was told about the element, else perhaps its "nothing to go by". */
function withEvidence({ facts }: Scene, at: Instance, value: boolean): Answers {
  const known =
    facts.bound.has(idOf(at)) || facts.evidence.has(at.handle.node) || facts.focusWithin.has(at);
  return known ? of(value) : of(value) | UNKNOWN;
}

function isInState({ page, facts }: Scene, at: Instance, name: string): boolean {
  switch (name) {
    case "hover":
      return facts.hovered.has(at);
    case "active":
      return facts.active.has(at);
    case "focus":
      return facts.focused === at;
    case "focus-visible":
      return facts.focused === at && facts.focusVisible;
    case "focus-within":
      return facts.focusWithin.has(at);
    default:
      return isFlagged(
        name,
        page.accessibility.get(idOf(at))?.state,
        facts.evidence.get(at.handle.node),
      );
  }
}

type Flags = Partial<Pick<ElementState, "checked" | "disabled" | "expanded" | "selected">>;

/** The states a control has by what the app says of it. */
function isFlagged(
  name: string,
  flags: Flags | undefined,
  evidence: DirectStyleEvidence | undefined,
): boolean {
  const aria = (key: string): string | undefined =>
    evidence?.aria.find((entry) => entry.key === key)?.value;
  const invalid = aria("invalid");
  switch (name) {
    case "disabled":
      return flags?.disabled === true || evidence?.disabled === true;
    case "selected":
      return flags?.selected === true;
    case "checked":
    case "expanded":
      return flags?.[name] === true || aria(name) === "true" || evidence?.[name] === true;
    case "invalid":
    case "user-invalid":
      return invalid !== undefined && invalid !== "false";
    case "valid":
    case "user-valid":
      return invalid === "false";
    case "required":
    case "optional": {
      const wanted = String(name === "required");
      return aria("required") === wanted || aria("html-required") === wanted;
    }
    default:
      // `visited`: nothing tells the engine of one.
      return false;
  }
}

function attribute(
  scene: Scene,
  at: Instance,
  { namespace, name, op, value }: Extract<Condition, { kind: "attr" }>,
): Answers {
  const { evidence } = scene.facts;
  if (namespace === "html") {
    return name === "dir" && op === "equal"
      ? of((isRtl(scene.facts, at) ? "rtl" : "ltr") === value)
      : UNKNOWN;
  }
  const actual = evidence.get(at.handle.node)?.[namespace].find(({ key }) => key === name)?.value;
  if (actual === undefined) return withEvidence(scene, at, false);
  switch (op) {
    case "present":
      return TRUE;
    case "equal":
      return of(actual === value);
    case "prefix":
      return of(value !== "" && actual.startsWith(value));
    case "suffix":
      return of(value !== "" && actual.endsWith(value));
    case "substring":
      return of(value !== "" && actual.includes(value));
    case "includes":
      return of(value !== "" && actual.split(/\s+/u).includes(value));
    default:
      return unreachable(op);
  }
}

/** Whether the nearest `dir` at or above an element says right to left. */
export function isRtl({ evidence }: ConditionFacts, at: Instance): boolean {
  for (let up: Instance | null = at; up !== null; up = parentOf(up)) {
    const dir = evidence.get(up.handle.node)?.dir;
    if (dir !== undefined) return dir === "rtl";
  }
  return false;
}

function* ancestorsOf(at: Instance): Generator<Instance> {
  for (let up = parentOf(at); up !== null; up = parentOf(up)) yield up;
}

function descendantsOf(at: Instance): readonly Instance[] {
  return childrenOf(at).flatMap((child) => [child, ...descendantsOf(child)]);
}

function relatives(
  { evidence }: ConditionFacts,
  at: Instance,
  { relation: kind, name }: Extract<Condition, { kind: "relation" }>,
): readonly Instance[] {
  switch (kind) {
    case "group":
      return [...ancestorsOf(at)].filter(
        (up) => evidence.get(up.handle.node)?.groups.includes(name) === true,
      );
    case "ancestor":
      return [...ancestorsOf(at)];
    case "peer": {
      const parent = parentOf(at);
      const beside = parent === null ? [] : childrenOf(parent);
      return beside
        .slice(0, beside.indexOf(at))
        .filter((peer) => evidence.get(peer.handle.node)?.peers.includes(name) === true);
    }
    case "child":
      return childrenOf(at);
    case "descendant":
      return descendantsOf(at);
    default:
      return unreachable(kind);
  }
}

/** The engine gives up a search of some thousand elements; well before that the page cannot tell. */
const SEARCHED = 1000;

function relation(
  scene: Scene,
  at: Instance,
  condition: Extract<Condition, { kind: "relation" }>,
): Answers {
  const found = relatives(scene.facts, at, condition);
  if (found.length > SEARCHED) return ANY;
  return found.reduce((any, one) => either(any, answer(scene, one, condition.inner)), FALSE);
}

function media(facts: ConditionFacts, feature: MediaFeature, value: number): Answers {
  if (feature === "min-columns") return of(facts.columns >= value);
  if (feature === "max-columns") return of(facts.columns < value);
  if (value > 1) return UNKNOWN;
  const answers = mediaFeature(facts, feature);
  return value === 1 ? answers : negated(answers);
}

function mediaFeature(
  { environment, grid }: Pick<ConditionFacts, "environment" | "grid">,
  feature: string,
): Answers {
  switch (feature) {
    case "print":
    case "pointer-coarse":
      return FALSE;
    case "grid":
      return grid === null ? EITHER : of(grid);
    case "hover":
    case "pointer-fine":
      if (environment === null) return ANY;
      return environment.mouse === undefined ? UNKNOWN : of(environment.mouse);
    case "pointer-none":
      return negated(mediaFeature({ environment, grid }, "hover"));
    default:
      return environment === null ? ANY : preference(environment, feature);
  }
}

function preference(environment: StyleEnvironment, feature: string): Answers {
  const { contrast } = environment;
  switch (feature) {
    case "dark":
      return of(environment.colorScheme !== "light");
    case "prefers-reduced-motion":
      return of(environment.reducedMotion === true);
    case "forced-colors":
      return of(environment.noColor === true);
    case "prefers-contrast-more":
    case "prefers-contrast-less":
      if (contrast !== "more" && contrast !== "less") return UNKNOWN;
      return of(feature.endsWith(contrast));
    default:
      // The orientation goes by the shape of a cell.
      return EITHER;
  }
}

function container(
  { page, facts }: Scene,
  at: Instance,
  { name, minColumns, maxColumns }: Extract<Condition, { kind: "container" }>,
): Answers {
  for (const up of ancestorsOf(at)) {
    // A container can also be declared by a value written out in a class.
    if (up.classes.includes("container-type") || up.inline.includes("container")) return ANY;
    const own = facts.evidence.get(up.handle.node)?.container ?? null;
    if (own === null || (name !== "" && own.name !== name)) continue;
    const placement = isPageElement(up) ? page.byId.get(idOf(up))?.placement : undefined;
    if (placement === undefined || placement.isOverlay) return ANY;
    const { width } = placement.contentRect;
    const fits = (columns: number): boolean => columns >= minColumns && columns < maxColumns;
    // Layout in pixels counts the whole columns that fit, and cells round the other way.
    const same = !facts.pixelLayout || fits(width - 1) === fits(width);
    return same ? of(fits(width)) : ANY;
  }
  return UNKNOWN;
}
