import type { SytuiApp } from "./facade-types.ts";
import type { SytuiAccessibilityNode } from "./public-types-frame.ts";

/** A string matches the whole trimmed text unless `exact` is false; a RegExp tests it. */
export type TextMatcher = string | RegExp;

export interface TextQueryOptions {
  /** Default true: the whole trimmed text must equal the string. False: substring. */
  readonly exact?: boolean;
}

export interface RoleQueryOptions {
  /** The accessible name, matched exactly (string) or by pattern. */
  readonly name?: TextMatcher;
  /** Match the published `checked` state; `"mixed"` is indeterminate. */
  readonly checked?: boolean | "mixed";
  readonly pressed?: boolean | "mixed";
  readonly expanded?: boolean;
  readonly selected?: boolean;
  readonly disabled?: boolean;
  /** Absent state counts as false. */
  readonly invalid?: boolean;
  readonly readOnly?: boolean;
  readonly required?: boolean;
  /** `true` is a bare `aria-current`; absent counts as false. */
  readonly current?: boolean | "date" | "location" | "page" | "step" | "time";
  readonly level?: number;
  readonly posInSet?: number;
  readonly setSize?: number;
  /** Absent counts as false. */
  readonly modal?: boolean;
  /** Absent counts as false. */
  readonly multiselectable?: boolean;
  readonly orientation?: "horizontal" | "vertical";
  readonly sort?: "ascending" | "descending" | "other";
  /** The accessible name of the node that holds virtual focus (`aria-activedescendant`, resolved by id). */
  readonly activeDescendant?: TextMatcher;
}

type StateOption =
  | "checked"
  | "pressed"
  | "expanded"
  | "selected"
  | "disabled"
  | "invalid"
  | "readOnly"
  | "required"
  | "current"
  | "level"
  | "posInSet"
  | "setSize"
  | "modal"
  | "multiselectable"
  | "orientation"
  | "sort";
const STATE_OPTIONS: readonly StateOption[] = [
  "checked",
  "pressed",
  "expanded",
  "selected",
  "disabled",
  "invalid",
  "readOnly",
  "required",
  "current",
  "level",
  "posInSet",
  "setSize",
  "modal",
  "multiselectable",
  "orientation",
  "sort",
];

function stateMatches(
  node: SytuiAccessibilityNode,
  options: RoleQueryOptions,
  nodes: readonly SytuiAccessibilityNode[],
): boolean {
  const { activeDescendant } = options;
  if (activeDescendant !== undefined) {
    const target = nodes.find((candidate) => candidate.id === node.state.activeDescendant);
    if (target === undefined || !matches(target.name, activeDescendant, true)) return false;
  }
  return STATE_OPTIONS.every((key) => {
    const wanted = options[key];
    if (wanted === undefined) return true;
    const actual = node.state[key];
    // Absent invalid/readOnly/required/current/modal/multiselectable mean false.
    return actual === wanted || (wanted === false && actual === undefined);
  });
}

/**
 * What a query found, usable as a `user` target. `column`/`row` are the cell the
 * match was seen at in the current frame, or null when it is not visible.
 */
export interface TestHandle {
  /** The native node the match resolved to: the accessibility node, or the text's node. */
  readonly nodeId: string | null;
  readonly role: SytuiAccessibilityNode["role"] | null;
  readonly name: string | null;
  readonly text: string;
  readonly column: number | null;
  readonly row: number | null;
}

export interface Screen {
  getByText: (text: TextMatcher, options?: TextQueryOptions) => TestHandle;
  queryByText: (text: TextMatcher, options?: TextQueryOptions) => TestHandle | null;
  findByText: (text: TextMatcher, options?: TextQueryOptions) => Promise<TestHandle>;
  getByRole: (role: SytuiAccessibilityNode["role"], options?: RoleQueryOptions) => TestHandle;
  queryByRole: (
    role: SytuiAccessibilityNode["role"],
    options?: RoleQueryOptions,
  ) => TestHandle | null;
  findByRole: (
    role: SytuiAccessibilityNode["role"],
    options?: RoleQueryOptions,
  ) => Promise<TestHandle>;
}

interface Span {
  readonly row: number;
  readonly column: number;
  readonly width: number;
  readonly text: string;
}

const FIND_ATTEMPTS = 20;

function spansOf(app: SytuiApp<null>): readonly Span[] {
  const frame = app.textSelection?.snapshot.frame;
  if (frame === null || frame === undefined) return [];
  return frame.spans.map((span) => ({
    row: span.row,
    column: span.column,
    width: span.width,
    text: span.text,
  }));
}

/** Cells of text more than this far apart are separate items, not one phrase. */
const MAX_PHRASE_GAP = 1;

/**
 * The side line of a border or of a cell-route focus ring, and the cell route's rounded edges (half
 * blocks and powerline caps): they stand beside a label and are never part of its phrase. Box-drawing
 * horizontals stay: components draw tracks with them.
 */
const LINE_GLYPHS = /^[│┃┆┇┊┋║▐▌▄▀\u{E0B4}\u{E0B6}]+$/u;

/** The frame's graphemes joined into the phrases a user reads: one per run of near-adjacent cells. */
function runsOf(app: SytuiApp<null>): readonly Span[] {
  const ordered = spansOf(app)
    .filter((span) => !LINE_GLYPHS.test(span.text))
    .toSorted((a, b) => a.row - b.row || a.column - b.column);
  const runs: Span[] = [];
  for (const span of ordered) {
    const last = runs.at(-1);
    const end = last === undefined ? 0 : last.column + last.width;
    if (last !== undefined && last.row === span.row && span.column - end <= MAX_PHRASE_GAP) {
      const gap = " ".repeat(span.column - end);
      runs[runs.length - 1] = {
        ...last,
        width: span.column + span.width - last.column,
        text: `${last.text}${gap}${span.text}`,
      };
    } else runs.push(span);
  }
  return runs;
}

/** The visible text rows of the current frame, without trailing blanks. */
export function frameText(app: SytuiApp<null>): string {
  const rows = app.textSelection?.snapshot.frame?.rows ?? 0;
  const lines = Array.from({ length: rows }, () => "");
  const used = Array.from({ length: rows }, () => 0);
  const ordered = spansOf(app).toSorted((a, b) => a.row - b.row || a.column - b.column);
  for (const span of ordered) {
    const line = lines[span.row];
    const column = used[span.row];
    if (line === undefined || column === undefined) continue;
    lines[span.row] = `${line}${" ".repeat(Math.max(0, span.column - column))}${span.text}`;
    used[span.row] = Math.max(column, span.column + span.width);
  }
  return lines
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n+$/u, "");
}

function matches(value: string, matcher: TextMatcher, exact: boolean): boolean {
  if (typeof matcher === "string")
    return exact ? value.trim() === matcher : value.includes(matcher);
  matcher.lastIndex = 0;
  return matcher.test(value);
}

function describe(matcher: TextMatcher): string {
  return typeof matcher === "string" ? JSON.stringify(matcher) : matcher.toString();
}

function center(span: Span): Pick<TestHandle, "column" | "row"> {
  return { column: span.column + Math.floor(Math.max(1, span.width) / 2), row: span.row };
}

function within(
  rect: Pick<Span, "row" | "column" | "width"> & { readonly height: number },
  span: Span,
): boolean {
  return (
    span.row >= rect.row &&
    span.row < rect.row + rect.height &&
    span.column >= rect.column &&
    span.column + span.width <= rect.column + rect.width
  );
}

function queryText(
  app: SytuiApp<null>,
  text: TextMatcher,
  options: TextQueryOptions = {},
): TestHandle | null {
  const found = runsOf(app).filter((span) => matches(span.text, text, options.exact ?? true));
  if (found.length > 1) {
    throw new Error(`screen: text ${describe(text)} matched ${String(found.length)} places`);
  }
  const span = found[0];
  if (span === undefined) return null;
  return Object.freeze({
    nodeId: null,
    role: null,
    name: null,
    text: span.text.trim(),
    ...center(span),
  });
}

function queryRole(
  app: SytuiApp<null>,
  role: SytuiAccessibilityNode["role"],
  options: RoleQueryOptions = {},
): TestHandle | null {
  const nodes = app.interaction.artifacts?.accessibility.nodes ?? [];
  const found = nodes.filter(
    (node) =>
      node.role === role &&
      (options.name === undefined || matches(node.name, options.name, true)) &&
      stateMatches(node, options, nodes),
  );
  const label = `${role}${options.name === undefined ? "" : ` named ${describe(options.name)}`}`;
  if (found.length > 1) {
    throw new Error(`screen: ${String(found.length)} ${label} accessibility nodes found`);
  }
  const node = found[0];
  if (node === undefined) return null;
  const rect = app.interaction.artifacts?.hitRegions.find(
    (region) => region.visible && String(region.targetId) === node.id,
  )?.rect;
  // The node's own text names where it sits, but only inside its own rectangle: another element
  // may show the same words (a column header "Team" beside a Select labelled "Team").
  const span = runsOf(app).find(
    (candidate) =>
      candidate.text.trim() === node.name.trim() && (rect === undefined || within(rect, candidate)),
  );
  // An `aria-label` that differs from the visible text names no span: the node's own rectangle places it.
  const at =
    span !== undefined
      ? center(span)
      : rect === undefined
        ? null
        : center({ ...rect, text: node.name });
  return Object.freeze({
    nodeId: node.id,
    role: node.role,
    name: node.name,
    text: node.name,
    column: at?.column ?? null,
    row: at?.row ?? null,
  });
}

/** Queries over the running app's current frame and accessibility snapshot. */
const get =
  <Args extends unknown[]>(
    query: (...args: Args) => TestHandle | null,
    describeArgs: (...args: Args) => string,
  ) =>
  (...args: Args): TestHandle => {
    const handle = query(...args);
    if (handle === null) throw new Error(`screen: ${describeArgs(...args)} not found`);
    return handle;
  };

export function createScreen(app: SytuiApp<null>, settle: () => Promise<void>): Screen {
  const find =
    <Args extends unknown[]>(query: (...args: Args) => TestHandle | null, label: string) =>
    async (...args: Args): Promise<TestHandle> => {
      for (let attempt = 0; attempt < FIND_ATTEMPTS; attempt += 1) {
        const handle = query(...args);
        if (handle !== null) return handle;
        await settle();
      }
      throw new Error(`screen: ${label} not found after waiting`);
    };
  const text = (matcher: TextMatcher, options?: TextQueryOptions) =>
    queryText(app, matcher, options);
  const role = (name: SytuiAccessibilityNode["role"], options?: RoleQueryOptions) =>
    queryRole(app, name, options);
  return Object.freeze({
    queryByText: text,
    getByText: get(text, (matcher) => `text ${describe(matcher)}`),
    findByText: find(text, "text"),
    queryByRole: role,
    getByRole: get(
      role,
      (name, options) =>
        `${name}${options?.name === undefined ? "" : ` named ${describe(options.name)}`}`,
    ),
    findByRole: find(role, "role"),
  });
}
