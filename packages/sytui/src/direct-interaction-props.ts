import type { AccessibilitySourceNode } from "./core/accessibility.ts";
import { isSemanticRole, semanticRoleSemantics, type SemanticRole } from "./spec/index.ts";
import type { DirectInstance } from "./react/index.ts";
import { append } from "./runtime/append.ts";

const MAX_NAME = 512;
/** Longest text one announcement carries: the accessibility schema's bound for a live update. */
const MAX_LIVE_TEXT = 16_384;
/** Roles that take their name from what they hold; the web gives every other role only a given one. */
const NAMED_BY_CONTENT: ReadonlySet<SemanticRole> = new Set([
  "button",
  "cell",
  "checkbox",
  "columnheader",
  "gridcell",
  "heading",
  "link",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "radio",
  "row",
  "switch",
  "tab",
  "tooltip",
  "treeitem",
]);
/** Landmarks that are published although they hold no text. */
const LANDMARKS: ReadonlySet<SemanticRole> = new Set(["form", "navigation"]);
/** C0, DEL and C1 controls, except the white space a name or value may hold. */
const HIDDEN_CONTROLS = /(?![\t\n\r])\p{Cc}/gu;
const PRESS_COMMAND = /^sytui\/(\d+)\/press$/u;

/**
 * Component text on its way into an accessibility record: a lone surrogate (a slice through an
 * emoji) becomes U+FFFD and control characters are removed, so no label can fail the frame.
 */
function recordText(text: string): string {
  return text.toWellFormed().replace(HIDDEN_CONTROLS, "");
}

function isHandler(value: unknown): value is (event: unknown) => unknown {
  return typeof value === "function";
}

export function propFunction(
  instance: DirectInstance,
  name: string,
): ((event: unknown) => unknown) | null {
  const value = instance.props[name];
  return isHandler(value) ? value : null;
}

export function isDisabled(instance: DirectInstance): boolean {
  return instance.props.isDisabled === true;
}

function hasPressProp(instance: DirectInstance): boolean {
  return (
    propFunction(instance, "onPress") !== null ||
    propFunction(instance, "onPressStart") !== null ||
    propFunction(instance, "onPressEnd") !== null
  );
}

export function isPressable(instance: DirectInstance): boolean {
  return !isDisabled(instance) && hasPressProp(instance);
}

/** The tags a browser disables, and `a`, which a disabled `Link` is. */
const CONTROL_TAGS: ReadonlySet<string> = new Set([
  "a",
  "button",
  "input",
  "select",
  "summary",
  "textarea",
]);

/**
 * A disabled element that is there to be clicked: a form control or link, an element with the
 * role of a control, or one with a press callback. A disabled box that only holds things is none.
 */
export function isDisabledControl(instance: DirectInstance): boolean {
  if (!isDisabled(instance)) return false;
  const { role } = instance.props;
  return (
    instance.kind === "input" ||
    CONTROL_TAGS.has(instance.tag) ||
    CONTROL_ROLES.has(role) ||
    role === "link" ||
    hasPressProp(instance)
  );
}

/**
 * The nearest element at or above `hit` that `takes` a click. A disabled control on the way keeps
 * the click: nobody gets it. Pointer events do not go this way.
 */
export function clickReceiver(
  hit: DirectInstance | undefined,
  takes: (instance: DirectInstance) => boolean,
): DirectInstance | null {
  for (let at = hit ?? null; at !== null; at = at.parent) {
    if (isDisabledControl(at)) return null;
    if (takes(at)) return at;
  }
  return null;
}

/** Roles of an element that is there to be pressed: its text is a label, not something to read and copy. */
const CONTROL_ROLES: ReadonlySet<unknown> = new Set<SemanticRole>([
  "button",
  "checkbox",
  "columnheader",
  "combobox",
  "gridcell",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "radio",
  "searchbox",
  "slider",
  "spinbutton",
  "switch",
  "tab",
  "textbox",
  "treeitem",
]);
const NOT_SELECTABLE_CLASS = /(?:^|\s)select-none(?:\s|$)/u;

/** Whether a drag that starts on the element is its own; a link without a handler is text that opens. */
function isControl(instance: DirectInstance): boolean {
  const { className, collectionItem, role } = instance.props;
  return (
    instance.kind === "input" ||
    instance.tag === "summary" ||
    collectionItem === true ||
    CONTROL_ROLES.has(role) ||
    (role === "link" && isPressable(instance)) ||
    (typeof className === "string" && NOT_SELECTABLE_CLASS.test(className))
  );
}

/**
 * Whether the text at `instance` can be selected although a press there presses something: as in a
 * browser, a handler on a box around text leaves the text selectable, a control does not.
 */
export function pressKeepsText(instance: DirectInstance | undefined): boolean {
  let pressable = false;
  let at = instance ?? null;
  for (; at !== null && at.kind !== "overlay"; at = at.parent) {
    if (isControl(at)) return false;
    pressable ||= isPressable(at);
  }
  return pressable;
}

const SELECTABLE_CLASS = /(?:^|\s)select-text(?:\s|$)/u;

/**
 * The elements a selection can start in from `instance`, innermost first and up to the outermost
 * one marked `selectable` or `select-text`; empty when none is, or in a control. As in a browser,
 * `select-none` further out does not reach into an element that allows selecting; a text run in it
 * is still the label of what is pressed.
 */
export function selectableAround(instance: DirectInstance | undefined): readonly DirectInstance[] {
  const around: DirectInstance[] = [];
  let count = 0;
  let allows = false;
  let at = instance ?? null;
  for (; at !== null && at.kind !== "overlay"; at = at.parent) {
    const { className, selectable } = at.props;
    const classes = typeof className === "string" ? className : "";
    if (isControl(at) && !(allows && NOT_SELECTABLE_CLASS.test(classes))) return [];
    around.push(at);
    const hasClass = SELECTABLE_CLASS.test(classes);
    if (selectable === true || hasClass) count = around.length;
    allows ||= hasClass || (selectable === true && at.kind !== "text");
  }
  return around.slice(0, count);
}

export function isFocusable(instance: DirectInstance): boolean {
  // An item with virtual focus is pressable but never takes native focus from its input.
  if (isDisabled(instance) || instance.props.focusable === false) return false;
  return (
    instance.kind === "input" ||
    isPressable(instance) ||
    instance.props.focusable === true ||
    instance.props.tabIndex === 0
  );
}

/**
 * A widget that is one Tab stop sets this on a part, such as a table on a cell: what is inside is
 * reached with the widget's own keys and Tab passes it. An overlay opened from there is not inside.
 */
export const CONTENT_OUT_OF_TAB_ORDER = "data-content-out-of-tab-order";

function insideOneTabStop(instance: DirectInstance): boolean {
  for (let at = instance; at.kind !== "overlay" && at.parent !== null; at = at.parent) {
    if (at.parent.props[CONTENT_OUT_OF_TAB_ORDER] === true) return true;
  }
  return false;
}

/**
 * Focusable, and reached by Tab: `excludeFromTabOrder`, `tabIndex={-1}` and a place inside a widget
 * that is one Tab stop leave only `ref.focus()`.
 */
export function isTabStop(instance: DirectInstance): boolean {
  return (
    isFocusable(instance) &&
    instance.props.excludeFromTabOrder !== true &&
    instance.props.tabIndex !== -1 &&
    !insideOneTabStop(instance)
  );
}

/** An author kept Tab away from this element, so it has its own way to the keyboard or none needed. */
export function leftOutOfTabOrder(instance: DirectInstance | undefined): boolean {
  const props = instance?.props;
  return (
    props?.excludeFromTabOrder === true || props?.tabIndex === -1 || props?.focusable === false
  );
}

/** The author named this element with ARIA, so what it draws need not be its whole name. */
export function namedByAria(instance: DirectInstance | undefined): boolean {
  const props = instance?.props;
  return props?.["aria-label"] !== undefined || props?.["aria-labelledby"] !== undefined;
}

export function hasHandler(instance: DirectInstance, names: readonly string[]): boolean {
  return names.some((name) => propFunction(instance, name) !== null);
}

/** The nearest element from `instance` upwards with one of the handlers. */
export function nearestWithHandler(
  instance: DirectInstance | undefined,
  names: readonly string[],
): DirectInstance | null {
  let at = instance ?? null;
  while (at !== null && !hasHandler(at, names)) at = at.parent;
  return at;
}

export function pressCommandId(node: bigint): string {
  return `sytui/${node.toString(10)}/press`;
}

export function pressCommandNode(commandId: string): bigint | null {
  const match = PRESS_COMMAND.exec(commandId);
  return match?.[1] === undefined ? null : BigInt(match[1]);
}

function textOf(instance: DirectInstance, budget: { left: number }): string {
  if (budget.left <= 0) return "";
  if (instance.text !== null && instance.kind !== "input") {
    budget.left -= instance.text.length;
    return instance.text;
  }
  let text = "";
  for (const child of instance.children) {
    if (!child.hidden && !isAriaHidden(child)) text += textOf(child, budget);
  }
  return text;
}

const MAX_DIALOG_BODY = 2000;
/** The class `<strong>`, `<em>`, `<a>` and the other inline tags are lowered with. */
const INLINE_CLASS = /(?:^|\s)inline(?:\s|$)/u;

/**
 * A dialog's own words, as linear mode says them when it opens: its text outside its controls, the
 * elements that name the dialog or a control in it, and its live regions, which are said as such.
 */
export function dialogBody(dialog: DirectInstance): string {
  const names = new Set<string>();
  const stack = [dialog];
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    const ids = next.props["aria-labelledby"];
    // A section's heading is text of the dialog; a control's label is said with the control.
    const named = next === dialog || next.kind === "input" || isFocusable(next) || isDisabled(next);
    if (named && typeof ids === "string") for (const id of ids.split(/\s+/u)) names.add(id);
    append(stack, next.children);
  }
  let body = "";
  const read = (instance: DirectInstance): void => {
    if (body.length >= MAX_DIALOG_BODY || instance.hidden || isAriaHidden(instance)) return;
    if (instance.kind === "input" || isPressable(instance) || isDisabled(instance)) return;
    if (typeof instance.props.id === "string" && names.has(instance.props.id)) return;
    if (isLiveRegion(instance.props)) return;
    if (instance.text !== null) {
      body += instance.text;
      return;
    }
    // A block's words stand apart from their neighbours'; a text run's join them.
    const { className } = instance.props;
    const block =
      instance.kind !== "text" && !(typeof className === "string" && INLINE_CLASS.test(className));
    if (block) body += " ";
    for (const child of instance.children) read(child);
    if (block) body += " ";
  };
  for (const child of dialog.children) read(child);
  return body.slice(0, MAX_DIALOG_BODY);
}

/** Whether the element is published with live text, as `accessibilitySource` decides it. */
function isLiveRegion(props: DirectInstance["props"]): boolean {
  const { role } = props;
  if (typeof role !== "string" || !isSemanticRole(role)) return false;
  return (livePoliteness(props["aria-live"]) ?? semanticRoleSemantics(role).defaultLive) !== "off";
}

function ariaBoolean(props: DirectInstance["props"], name: string): boolean | null {
  const value = props[name];
  if (typeof value === "boolean") return value;
  return value === "true" ? true : value === "false" ? false : null;
}

/** `aria-hidden="true"`: the element and its subtree are out of the accessibility tree and its names. */
export function isAriaHidden(instance: DirectInstance): boolean {
  return ariaBoolean(instance.props, "aria-hidden") === true;
}

const CURRENT_TOKENS = ["page", "step", "location", "date", "time"] as const;
const ORIENTATIONS = ["horizontal", "vertical"] as const;
const SORT_DIRECTIONS = ["ascending", "descending", "other"] as const;

function ariaTristate(props: DirectInstance["props"], name: string): boolean | "mixed" | null {
  return props[name] === "mixed" ? "mixed" : ariaBoolean(props, name);
}

/** Finds a mounted element by its `id` prop; `aria-labelledby`/`aria-describedby` resolve through it. */
export type InstanceLookup = (id: string) => DirectInstance | undefined;

interface Referenced {
  readonly text: string;
  readonly nodes: readonly bigint[];
}

/**
 * The text and native ids of the elements a space-separated `id` list names. A referenced
 * element reads as its own `aria-label`, else its text (accname 2C), the element itself included.
 */
function referenced(value: unknown, lookup: InstanceLookup): Referenced {
  const texts: string[] = [];
  const nodes: bigint[] = [];
  if (typeof value === "string") {
    for (const id of value.split(/\s+/u)) {
      const target = id.length === 0 ? undefined : lookup(id);
      if (target === undefined) continue;
      const own = target.props["aria-label"];
      const text = (
        typeof own === "string" && own.trim().length > 0 ? own : textOf(target, { left: MAX_NAME })
      ).trim();
      if (text.length > 0) texts.push(text);
      nodes.push(target.handle.node);
    }
  }
  return { text: texts.join(" ").slice(0, MAX_NAME), nodes };
}

function numberText(value: unknown): string | null {
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : null;
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** The value text of a non-input: `aria-valuetext`, else `aria-valuenow`, else a string `value`. */
function valueText(instance: DirectInstance): string | null {
  const { props } = instance;
  const text = props["aria-valuetext"];
  if (typeof text === "string" && text.length > 0) return text;
  const input = instance.kind === "input" && typeof props.value === "string" ? props.value : null;
  return input ?? numberText(props["aria-valuenow"]) ?? numberText(props.value);
}

/** The published value; a masked field gives none. */
function recordedValue(
  instance: DirectInstance,
): Pick<AccessibilitySourceNode, "value" | "sensitive"> {
  if (instance.kind === "input" && instance.props.inputMask === true) {
    return { value: null, sensitive: true };
  }
  const text = valueText(instance);
  return { value: text === null ? null : recordText(text) };
}

/** A positive integer prop (`aria-level`, `aria-posinset`, `aria-setsize`), else null; -1 (unknown set size) is null. */
function ariaPosition(props: DirectInstance["props"], name: string): number | null {
  const value = props[name];
  const number = typeof value === "string" ? Number(value) : value;
  return typeof number === "number" && Number.isInteger(number) && number >= 1 && number <= 65_535
    ? number
    : null;
}

function ariaToken<Token extends string>(
  props: DirectInstance["props"],
  name: string,
  tokens: readonly Token[],
): Token | null {
  const value = props[name];
  return tokens.find((token) => token === value) ?? null;
}

/** The accessibility state of an element: only keys the role supports, absent optional keys omitted. */
function accessibilityState(
  instance: DirectInstance,
  role: SemanticRole,
  lookup: InstanceLookup,
): AccessibilitySourceNode["state"] {
  const { props } = instance;
  const support = semanticRoleSemantics(role).state;
  const flag = (key: "expanded", aria: string): boolean | null => {
    if (support[key] === "unsupported") return null;
    return ariaBoolean(props, aria) ?? (support[key] === "required" ? false : null);
  };
  const checked =
    support.checked === "unsupported"
      ? null
      : (ariaTristate(props, "aria-checked") ?? (support.checked === "required" ? false : null));
  const pressed = support.pressed === "unsupported" ? null : ariaTristate(props, "aria-pressed");
  const on = (
    key: "invalid" | "modal" | "multiselectable" | "readOnly" | "required",
    aria: string,
  ): boolean => support[key] !== "unsupported" && ariaBoolean(props, aria) === true;
  const admits = (key: "level" | "orientation" | "posInSet" | "setSize" | "sort"): boolean =>
    support[key] !== "unsupported";
  const level = admits("level") ? ariaPosition(props, "aria-level") : null;
  const orientation = admits("orientation")
    ? ariaToken(props, "aria-orientation", ORIENTATIONS)
    : null;
  const posInSet = admits("posInSet") ? ariaPosition(props, "aria-posinset") : null;
  const setSize = admits("setSize") ? ariaPosition(props, "aria-setsize") : null;
  const sort = admits("sort") ? ariaToken(props, "aria-sort", SORT_DIRECTIONS) : null;
  const activeId = props["aria-activedescendant"];
  const active =
    support.activeDescendant === "unsupported" || typeof activeId !== "string"
      ? undefined
      : lookup(activeId);
  const currentToken = ariaToken(props, "aria-current", CURRENT_TOKENS);
  const current = ariaBoolean(props, "aria-current") === true ? true : currentToken;
  const disabled =
    support.disabled !== "unsupported" &&
    (isDisabled(instance) || ariaBoolean(props, "aria-disabled") === true);
  const selected =
    support.selected !== "unsupported" && ariaBoolean(props, "aria-selected") === true;
  return Object.freeze({
    checked,
    disabled,
    expanded: flag("expanded", "aria-expanded"),
    ...(active === undefined ? {} : { activeDescendant: active.handle.node.toString(10) }),
    ...(support.current === "unsupported" || current === null ? {} : { current }),
    ...(on("invalid", "aria-invalid") ? { invalid: true } : {}),
    ...(level === null ? {} : { level }),
    ...(on("modal", "aria-modal") ? { modal: true } : {}),
    ...(on("multiselectable", "aria-multiselectable") ? { multiselectable: true } : {}),
    ...(orientation === null ? {} : { orientation }),
    ...(posInSet === null ? {} : { posInSet }),
    ...(pressed === null ? {} : { pressed }),
    ...(on("readOnly", "aria-readonly") ? { readOnly: true } : {}),
    ...(on("required", "aria-required") ? { required: true } : {}),
    ...(setSize === null ? {} : { setSize }),
    ...(sort === null ? {} : { sort }),
    selected,
  });
}

function livePoliteness(value: unknown): "polite" | "assertive" | "off" | null {
  return value === "polite" || value === "assertive" || value === "off" ? value : null;
}

/**
 * The accessibility record of one element, or null when it has no role or no
 * text or name to publish. `role`/`aria-*` follow the web names; `isDisabled` wins.
 * The name is `aria-labelledby`, else `aria-label`, else a fieldset's `legend`, else,
 * for the roles that allow it, the element's text, else `title`, else empty;
 * `aria-describedby` is the description; both name the elements they resolve
 * in `relationships` (the caller keeps the ones it publishes).
 */
export function accessibilitySource(
  instance: DirectInstance,
  parentId: bigint | null,
  lookup: InstanceLookup,
): AccessibilitySourceNode | null {
  const props = instance.props;
  const explicit = typeof props.role === "string" && isSemanticRole(props.role) ? props.role : null;
  const label = typeof props["aria-label"] === "string" ? props["aria-label"] : null;
  const labelledBy = referenced(props["aria-labelledby"], lookup);
  const describedBy = referenced(props["aria-describedby"], lookup);
  const pressable = isPressable(instance);
  const role: SemanticRole | null =
    explicit ??
    (instance.kind === "input"
      ? "textbox"
      : pressable
        ? "button"
        : // A text run's own `aria-label` only names it for the elements that reference it.
          (label !== null && instance.kind !== "text") || labelledBy.text.length > 0
          ? "group"
          : null);
  if (role === null) return null;
  const input = instance.kind === "input";
  const given = labelledBy.text.length > 0 ? labelledBy.text : (label ?? givenName(instance, role));
  const name = recordText(given.slice(0, MAX_NAME)).trim();
  // What the element holds, which an unnamed one is still read by.
  const held = name.length === 0 && !input ? ownText(instance, MAX_NAME) : "";
  if (name.length === 0 && !input && held.length === 0 && !LANDMARKS.has(role)) return null;
  const placeholder = typeof props.placeholder === "string" ? recordText(props.placeholder) : "";
  const focusable = isFocusable(instance);
  const live = livePoliteness(props["aria-live"]);
  // A live region announces what it holds, not what it is called.
  const announced =
    (live ?? semanticRoleSemantics(role).defaultLive) === "off"
      ? ""
      : ownText(instance, MAX_LIVE_TEXT);
  return {
    id: instance.handle.node,
    parentId,
    role,
    name: name.length === 0 && input ? placeholder.trim() : name,
    description: describedBy.text.length > 0 ? recordText(describedBy.text) : null,
    ...readContent(instance, role, held, announced, describedBy.text),
    state: accessibilityState(instance, role, lookup),
    relationships: Object.freeze([...labelledBy.nodes, ...describedBy.nodes]),
    ...(live === null ? {} : { live }),
    actions: Object.freeze([
      ...(pressable ? (["activate"] as const) : []),
      ...(focusable ? (["focus"] as const) : []),
      ...(input ? (["set-value"] as const) : []),
    ]),
  };
}

function ownText(instance: DirectInstance, limit: number): string {
  return recordText(textOf(instance, { left: limit }).slice(0, limit)).trim();
}

/** The value an element publishes, and the text it is read by where its name does not say it. */
function readContent(
  instance: DirectInstance,
  role: SemanticRole,
  held: string,
  announced: string,
  description: string,
): Pick<AccessibilitySourceNode, "value" | "sensitive" | "text"> {
  const recorded = recordedValue(instance);
  // A combobox shows its value as its content, as a `<select>` does.
  const value = recorded.value ?? (role === "combobox" && held !== "" ? held : null);
  const unnamed = [held, value === held ? "" : (value ?? ""), description]
    .filter((part) => part !== "")
    .join(": ");
  const text = announced !== "" ? announced : held !== "" ? recordText(unnamed) : "";
  return { ...recorded, value, ...(text === "" ? {} : { text }) };
}

/** The name a fieldset's `legend`, the element's own text or its `title` gives, in that order. */
function givenName(instance: DirectInstance, role: SemanticRole): string {
  const legend =
    instance.tag === "fieldset"
      ? instance.children.find((child) => child.tag === "legend" && !child.hidden)
      : undefined;
  if (legend !== undefined) return textOf(legend, { left: MAX_NAME });
  const content = NAMED_BY_CONTENT.has(role) ? textOf(instance, { left: MAX_NAME }) : "";
  if (content.trim().length > 0) return content;
  const { title } = instance.props;
  return typeof title === "string" ? title : "";
}

export function testIdOf(instance: DirectInstance | undefined): string | undefined {
  const id = instance?.props["data-testid"];
  return typeof id === "string" && id.length > 0 ? id : undefined;
}
