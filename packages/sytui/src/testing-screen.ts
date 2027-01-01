import type { SytuiApp, SytuiFrameAccessibility, SytuiFrameNode } from "./facade-types.ts";
import type { SytuiAccessibilityNode } from "./public-types-frame.ts";
import type { VirtualCell as TerminalCell } from "./testing-virtual-screen.ts";
import { waitFor, type WaitForOptions } from "./testing-wait.ts";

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

const STATE_OPTIONS = [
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
] as const satisfies readonly (keyof RoleQueryOptions)[];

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
  /** The matched accessibility node's id; null for a text match. */
  readonly nodeId: string | null;
  readonly role: SytuiAccessibilityNode["role"] | null;
  readonly name: string | null;
  readonly text: string;
  readonly column: number | null;
  readonly row: number | null;
  /** The cells the match covers; null when it is not visible. */
  readonly bounds: Readonly<{ column: number; row: number; width: number; height: number }> | null;
}

/** An element found by its `data-testid`, with the boxes the last frame gave it. */
export interface TestIdHandle extends TestHandle {
  /** The border box as laid out, also where it is scrolled or clipped out of view. */
  readonly rect: SytuiFrameNode["rect"];
  /** The box inside the border and padding. */
  readonly contentRect: SytuiFrameNode["contentRect"];
  /** The border box in device pixels where layout is in pixels, else null. */
  readonly pixelRect: SytuiFrameNode["pixelRect"];
}

export interface Screen {
  getByText: (text: TextMatcher, options?: TextQueryOptions) => TestHandle;
  queryByText: (text: TextMatcher, options?: TextQueryOptions) => TestHandle | null;
  findByText: (
    text: TextMatcher,
    options?: TextQueryOptions,
    waitOptions?: WaitForOptions,
  ) => Promise<TestHandle>;
  getAllByText: (text: TextMatcher, options?: TextQueryOptions) => TestHandle[];
  queryAllByText: (text: TextMatcher, options?: TextQueryOptions) => TestHandle[];
  findAllByText: (
    text: TextMatcher,
    options?: TextQueryOptions,
    waitOptions?: WaitForOptions,
  ) => Promise<TestHandle[]>;
  getByRole: (role: SytuiAccessibilityNode["role"], options?: RoleQueryOptions) => TestHandle;
  queryByRole: (
    role: SytuiAccessibilityNode["role"],
    options?: RoleQueryOptions,
  ) => TestHandle | null;
  findByRole: (
    role: SytuiAccessibilityNode["role"],
    options?: RoleQueryOptions,
    waitOptions?: WaitForOptions,
  ) => Promise<TestHandle>;
  getAllByRole: (role: SytuiAccessibilityNode["role"], options?: RoleQueryOptions) => TestHandle[];
  queryAllByRole: (
    role: SytuiAccessibilityNode["role"],
    options?: RoleQueryOptions,
  ) => TestHandle[];
  findAllByRole: (
    role: SytuiAccessibilityNode["role"],
    options?: RoleQueryOptions,
    waitOptions?: WaitForOptions,
  ) => Promise<TestHandle[]>;
  /** Elements by their `data-testid`; `bounds` is the box of cells they show. */
  getByTestId: (testId: TextMatcher) => TestIdHandle;
  queryByTestId: (testId: TextMatcher) => TestIdHandle | null;
  findByTestId: (testId: TextMatcher, waitOptions?: WaitForOptions) => Promise<TestIdHandle>;
  getAllByTestId: (testId: TextMatcher) => TestIdHandle[];
  queryAllByTestId: (testId: TextMatcher) => TestIdHandle[];
  findAllByTestId: (testId: TextMatcher, waitOptions?: WaitForOptions) => Promise<TestIdHandle[]>;
  /** The node that holds keyboard focus, or null. */
  focused: () => TestHandle | null;
  /** What the terminal shows in one cell: its text, colours and attributes. */
  cellAt: (column: number, row: number) => TerminalCell;
}

interface Span {
  readonly row: number;
  readonly column: number;
  readonly width: number;
  readonly text: string;
  readonly sourceNode?: string | null;
}

/** A phrase, with the text each element on it shows. */
interface Run extends Span {
  readonly parts: readonly Span[];
}

/** Cells of text more than this far apart are separate items, not one phrase. */
const MAX_PHRASE_GAP = 1;

/**
 * Borders, focus-ring sides and rounded caps sit beside a label and are not part of it. Box-drawing
 * horizontals are kept: components draw tracks with them.
 */
const LINE_GLYPHS = /^[│┃┆┇┊┋║▐▌▄▀\u{E0B4}\u{E0B6}]+$/u;

/** Graphemes joined into the phrases a user reads. */
function runsOf(app: SytuiApp<null>): readonly Run[] {
  const ordered = (app.textSelection?.snapshot.frame?.spans ?? [])
    .filter((span) => !LINE_GLYPHS.test(span.text))
    .toSorted((a, b) => a.row - b.row || a.column - b.column);
  const runs: Run[] = [];
  for (const span of ordered) {
    const last = runs.at(-1);
    const end = last === undefined ? 0 : last.column + last.width;
    if (last !== undefined && last.row === span.row && span.column - end <= MAX_PHRASE_GAP) {
      const part = last.parts.at(-1);
      const parts =
        part !== undefined && part.sourceNode === span.sourceNode
          ? [...last.parts.slice(0, -1), joined(part, span)]
          : [...last.parts, span];
      runs[runs.length - 1] = { ...joined(last, span), parts };
    } else runs.push({ ...span, parts: [span] });
  }
  return runs;
}

/** `first` and the `next` span on its row as one. */
function joined(first: Span, next: Span): Span {
  const gap = " ".repeat(next.column - first.column - first.width);
  return {
    ...first,
    width: next.column + next.width - first.column,
    text: `${first.text}${gap}${next.text}`,
  };
}

export function frameText(app: SytuiApp<null>): string {
  const frame = app.textSelection?.snapshot.frame;
  const rows = frame?.rows ?? 0;
  const lines = Array.from({ length: rows }, () => "");
  const used = Array.from({ length: rows }, () => 0);
  const ordered = (frame?.spans ?? []).toSorted((a, b) => a.row - b.row || a.column - b.column);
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

function queryAllText(
  app: SytuiApp<null>,
  text: TextMatcher,
  options: TextQueryOptions = {},
): TestHandle[] {
  const found = (span: Span): boolean => matches(span.text, text, options.exact ?? true);
  // Elements that touch on a line read as one phrase; each still has a text of its own.
  return runsOf(app)
    .flatMap((run): readonly Span[] => (found(run) ? [run] : run.parts.filter(found)))
    .map((span) =>
      Object.freeze({
        nodeId: null,
        role: null,
        name: null,
        text: span.text.trim(),
        bounds: Object.freeze({ column: span.column, row: span.row, width: span.width, height: 1 }),
        ...center(span),
      }),
    );
}

function projected(app: SytuiApp<null>, id: string): string | undefined {
  return app.interaction.artifacts?.accessibility.textualProjection.find(
    (line) => line.nodeId === id,
  )?.text;
}

function nodeHandle(
  app: SytuiApp<null>,
  node: SytuiAccessibilityNode,
  runs: readonly Span[],
): TestHandle {
  const region = app.interaction.artifacts?.hitRegions.find(
    (candidate) => candidate.visible && String(candidate.targetId) === node.id,
  );
  const rect = region?.rect;
  // The rectangle around an element on several lines covers words before and after it.
  const [part] = region?.parts ?? [];
  // Search only inside the node's rectangle: another element may show the same words.
  const span = runs.find(
    (candidate) =>
      node.name !== "" &&
      candidate.text.trim() === node.name.trim() &&
      (rect === undefined || within(rect, candidate)),
  );
  // An `aria-label` that differs from the visible text matches no span, so the rectangle places it.
  const at =
    span !== undefined
      ? center(span)
      : rect === undefined
        ? null
        : center({
            row: rect.row + (part?.row ?? 0),
            column: rect.column + (part?.column ?? 0),
            width: part?.width ?? rect.width,
            text: node.name,
          });
  return Object.freeze({
    nodeId: node.id,
    role: node.role,
    name: node.name,
    // An unnamed node, as a status or a list, is read by what it holds.
    text: node.name === "" ? (projected(app, node.id) ?? "") : node.name,
    column: at?.column ?? null,
    row: at?.row ?? null,
    bounds:
      rect === undefined
        ? null
        : Object.freeze({
            column: rect.column,
            row: rect.row,
            width: rect.width,
            height: rect.height,
          }),
  });
}

function queryAllRole(
  app: SytuiApp<null>,
  role: SytuiAccessibilityNode["role"],
  options: RoleQueryOptions = {},
): TestHandle[] {
  const nodes = app.interaction.artifacts?.accessibility.nodes ?? [];
  const found = nodes.filter(
    (node) =>
      node.role === role &&
      (options.name === undefined || matches(node.name, options.name, true)) &&
      stateMatches(node, options, nodes),
  );
  const runs = runsOf(app);
  return found.map((node) => nodeHandle(app, node, runs));
}

function testIdHandle(app: SytuiApp<null>, node: SytuiFrameNode): TestIdHandle {
  const rect = node.bounds;
  const text = runsOf(app)
    .filter((span) => rect !== null && within(rect, span))
    .map((span) => span.text.trim())
    .join(" ");
  const at = rect === null ? null : center({ ...rect, text });
  return Object.freeze({
    nodeId: node.id,
    role: node.role,
    name: node.name,
    text,
    column: at?.column ?? null,
    row: rect === null ? null : rect.row + Math.floor(rect.height / 2),
    bounds: rect === null ? null : Object.freeze({ ...rect }),
    rect: node.rect,
    contentRect: node.contentRect,
    pixelRect: node.pixelRect,
  });
}

function focusedHandle(app: SytuiApp<null>): TestHandle | null {
  const accessibility = app.interaction.artifacts?.accessibility;
  const node = accessibility?.nodes.find(({ id }) => id === accessibility.focusedNodeId);
  return node === undefined ? null : nodeHandle(app, node, runsOf(app));
}

function roleLabel(role: SytuiAccessibilityNode["role"], options: RoleQueryOptions = {}): string {
  return `${role}${options.name === undefined ? "" : ` named ${describe(options.name)}`}`;
}

/** The `queryBy`, `getBy`, `getAllBy` and `find` variants of one query, as Testing Library has them. */
function queries<Matcher, Options, Handle extends TestHandle = TestHandle>(
  queryAll: (matcher: Matcher, options?: Options) => Handle[],
  label: (matcher: Matcher, options?: Options) => string,
  settle: () => Promise<void>,
) {
  const queryBy = (matcher: Matcher, options?: Options): Handle | null => {
    const found = queryAll(matcher, options);
    if (found.length > 1) {
      throw new Error(
        `screen: ${label(matcher, options)} matched ${String(found.length)} places; use an AllBy query`,
      );
    }
    return found[0] ?? null;
  };
  const missing = (matcher: Matcher, options?: Options): Error =>
    new Error(`screen: ${label(matcher, options)} not found`);
  const getBy = (matcher: Matcher, options?: Options): Handle => {
    const handle = queryBy(matcher, options);
    if (handle === null) throw missing(matcher, options);
    return handle;
  };
  const getAllBy = (matcher: Matcher, options?: Options): Handle[] => {
    const found = queryAll(matcher, options);
    if (found.length === 0) throw missing(matcher, options);
    return found;
  };
  const find = <Result>(get: () => Result, waitOptions?: WaitForOptions): Promise<Result> =>
    waitFor(async () => {
      await settle();
      return get();
    }, waitOptions);
  return {
    queryBy,
    getBy,
    getAllBy,
    findBy: (matcher: Matcher, options?: Options, waitOptions?: WaitForOptions) =>
      find(() => getBy(matcher, options), waitOptions),
    findAllBy: (matcher: Matcher, options?: Options, waitOptions?: WaitForOptions) =>
      find(() => getAllBy(matcher, options), waitOptions),
  };
}

export function createScreen(
  app: SytuiApp<null>,
  settle: () => Promise<void>,
  cellAt: Screen["cellAt"],
  committed: () => SytuiFrameAccessibility | null,
): Screen {
  const allText = (matcher: TextMatcher, options?: TextQueryOptions) =>
    queryAllText(app, matcher, options);
  const allRole = (name: SytuiAccessibilityNode["role"], options?: RoleQueryOptions) =>
    queryAllRole(app, name, options);
  const text = queries(allText, (matcher) => `text ${describe(matcher)}`, settle);
  const role = queries(allRole, roleLabel, settle);
  const allTestId = (testId: TextMatcher) =>
    (committed()?.nodes ?? [])
      .filter((node) => matches(node.testId, testId, true))
      .map((node) => testIdHandle(app, node));
  const byTestId = queries(allTestId, (testId) => `test id ${describe(testId)}`, settle);
  return Object.freeze({
    queryByText: text.queryBy,
    getByText: text.getBy,
    findByText: text.findBy,
    queryAllByText: allText,
    getAllByText: text.getAllBy,
    findAllByText: text.findAllBy,
    queryByRole: role.queryBy,
    getByRole: role.getBy,
    findByRole: role.findBy,
    queryAllByRole: allRole,
    getAllByRole: role.getAllBy,
    findAllByRole: role.findAllBy,
    queryByTestId: byTestId.queryBy,
    getByTestId: byTestId.getBy,
    findByTestId: (testId: TextMatcher, waitOptions?: WaitForOptions) =>
      byTestId.findBy(testId, undefined, waitOptions),
    queryAllByTestId: allTestId,
    getAllByTestId: byTestId.getAllBy,
    findAllByTestId: (testId: TextMatcher, waitOptions?: WaitForOptions) =>
      byTestId.findAllBy(testId, undefined, waitOptions),
    focused: () => focusedHandle(app),
    cellAt,
  });
}
