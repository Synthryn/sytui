/**
 * The parts of the ESTree + JSX tree and of the rule context that ESLint and oxlint's JS plugins
 * share, read defensively so the rules need neither linter's types.
 */
export interface Node {
  readonly type: string;
  readonly parent?: Node | null;
  readonly [key: string]: unknown;
}

interface Report {
  report(finding: { readonly node: Node; readonly message: string }): void;
}

/** What a linter hands a rule. ESLint's type also allows a binary source, which has no text. */
interface LinterContext extends Report {
  readonly sourceCode: object;
}

interface RuleContext extends Report {
  readonly textOf: (node: Node) => string;
}

export type Visitors = Readonly<Record<string, (node: Node) => void>>;

function sourceText(source: object, node: Node): string {
  const getText: unknown = Reflect.get(source, "getText");
  return typeof getText === "function" ? String(Reflect.apply(getText, source, [node])) : "";
}

export interface Rule {
  readonly meta: {
    readonly type: "problem" | "suggestion";
    readonly docs: { readonly description: string };
    readonly schema: readonly never[];
  };
  create(context: LinterContext): Visitors;
}

/** Messages quote the source being linted, whose strings may hold terminal escape sequences. */
const printable = (text: string): string =>
  text.replace(
    /[\p{Cc}\p{Cf}]/gu,
    (character) => `\\u{${(character.codePointAt(0) ?? 0).toString(16)}}`,
  );

export const rule = (description: string, create: (context: RuleContext) => Visitors): Rule => ({
  meta: { type: "problem", docs: { description }, schema: [] },
  create: (context) =>
    create({
      textOf: (node) => sourceText(context.sourceCode, node),
      report: ({ node, message }) => context.report({ node, message: printable(message) }),
    }),
});

function isNode(value: unknown): value is Node {
  return typeof value === "object" && value !== null && "type" in value;
}

export function child(node: Node | undefined, key: string): Node | undefined {
  const value = node?.[key];
  return isNode(value) ? value : undefined;
}

export function list(node: Node | undefined, key: string): readonly Node[] {
  const value: unknown = node?.[key];
  return Array.isArray(value) ? value.filter(isNode) : [];
}

export function nameOf(node: Node | undefined): string | undefined {
  if (node?.type === "Identifier" || node?.type === "JSXIdentifier") {
    return typeof node.name === "string" ? node.name : undefined;
  }
  return node?.type === "Literal" && typeof node.value === "string" ? node.value : undefined;
}

export function attribute(open: Node | undefined, name: string): Node | undefined {
  return list(open, "attributes").find(
    (entry) => entry.type === "JSXAttribute" && nameOf(child(entry, "name")) === name,
  );
}

export const hasSpread = (open: Node): boolean =>
  list(open, "attributes").some((entry) => entry.type === "JSXSpreadAttribute");

/** The tag of an opening element when it is an HTML one. */
export function tagOf(open: Node | undefined): string | undefined {
  const name = nameOf(child(open, "name"));
  return name !== undefined && /^[a-z]/u.test(name) ? name : undefined;
}

/** A piece of class text written in the source, and the node to report it on. */
interface ClassText {
  readonly node: Node;
  readonly text: string;
}

export interface ClassValue {
  readonly texts: ClassText[];
  /** Part of the value comes from somewhere else, so a class that is not seen may be there. */
  dynamic: boolean;
  /** Written as a function, which replaces a component's own classes. */
  fn: Node | undefined;
}

const WRAPPERS = new Set([
  "JSXExpressionContainer",
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
  "ParenthesizedExpression",
]);

/**
 * The class strings an expression can produce. Calls are left to the call visitor, which reads the
 * class helpers (`cx`, `cn`) wherever they stand.
 */
export function classValue(node: Node | undefined): ClassValue {
  const out: ClassValue = { texts: [], dynamic: false, fn: undefined };
  collect(node, out);
  return out;
}

function collect(node: Node | undefined, out: ClassValue): void {
  if (node === undefined) return;
  if (WRAPPERS.has(node.type)) return collect(child(node, "expression"), out);
  switch (node.type) {
    case "Literal":
      if (typeof node.value === "string") out.texts.push({ node, text: node.value });
      return;
    case "TemplateLiteral":
      return collectTemplate(node, out);
    case "ConditionalExpression":
      collect(child(node, "consequent"), out);
      return collect(child(node, "alternate"), out);
    case "LogicalExpression":
      if (node.operator !== "&&") collect(child(node, "left"), out);
      return collect(child(node, "right"), out);
    case "BinaryExpression":
      return collectJoined(node, out);
    case "ArrayExpression":
      for (const element of list(node, "elements")) collect(element, out);
      return;
    case "ObjectExpression":
      for (const property of list(node, "properties")) collect(child(property, "value"), out);
      return;
    case "ArrowFunctionExpression":
    case "FunctionExpression":
      out.fn = node;
      return collectReturned(child(node, "body"), out);
    default:
      out.dynamic = true;
  }
}

function collectReturned(body: Node | undefined, out: ClassValue): void {
  if (body?.type !== "BlockStatement") return collect(body, out);
  out.dynamic = true;
  for (const statement of list(body, "body")) {
    if (statement.type === "ReturnStatement") collect(child(statement, "argument"), out);
  }
}

const operands = (node: Node | undefined): readonly (Node | undefined)[] =>
  node?.type === "BinaryExpression" && node.operator === "+"
    ? [...operands(child(node, "left")), ...operands(child(node, "right"))]
    : [node];

/** `a + b`: literals side by side are one string; a word glued to any other operand is not read. */
function collectJoined(node: Node, out: ClassValue): void {
  if (node.operator !== "+") return;
  const runs: { node: Node; text: string; before: boolean; after: boolean }[] = [];
  let open = false;
  let glued = false;
  for (const part of operands(node)) {
    const last = runs.at(-1);
    if (part?.type === "Literal" && typeof part.value === "string") {
      if (open && last !== undefined) last.text += part.value;
      else runs.push({ node: part, text: part.value, before: glued, after: false });
      open = true;
      continue;
    }
    if (open && last !== undefined) last.after = true;
    open = false;
    glued = true;
    out.dynamic = true;
    collect(part, out);
  }
  for (const run of runs) {
    let { text } = run;
    if (run.before) text = text.replace(/^\S+/u, "");
    if (run.after) text = text.replace(/\S+$/u, "");
    out.texts.push({ node: run.node, text });
  }
}

/** A word glued to a `${...}` hole is only part of a class, so it is not read. */
function collectTemplate(node: Node, out: ClassValue): void {
  const quasis = list(node, "quasis");
  for (const [index, quasi] of quasis.entries()) {
    const value = quasi.value;
    let text =
      typeof value === "object" && value !== null && "cooked" in value ? String(value.cooked) : "";
    if (index > 0) text = text.replace(/^\S+/u, "");
    if (index < quasis.length - 1) text = text.replace(/\S+$/u, "");
    out.texts.push({ node: quasi, text });
  }
  for (const expression of list(node, "expressions")) {
    out.dynamic = true;
    collect(expression, out);
  }
}

/** The classes of one string, without the separator `cn` puts between lists. */
export const words = (text: string): string[] =>
  text.split(/\s+/u).filter((word) => word !== "" && word !== "|");

export const classesOf = (value: ClassValue): string[] =>
  value.texts.flatMap(({ text }) => words(text));

export const classNamesOf = (open: Node): ClassValue =>
  classValue(child(attribute(open, "className"), "value"));

/** A candidate without its variants. */
export const utilityOf = (token: string): string => token.slice(token.lastIndexOf(":") + 1);

/** Tracks which local names are imports of the framework, so an app's own `Button` is left alone. */
export function frameworkImports(): {
  readonly visitor: (node: Node) => void;
  readonly imported: (local: string | undefined) => string | undefined;
} {
  const names = new Map<string, string>();
  return {
    visitor(node) {
      if (nameOf(child(node, "source")) !== "@synthryn/sytui") return;
      for (const specifier of list(node, "specifiers")) {
        const local = nameOf(child(specifier, "local"));
        const imported = nameOf(child(specifier, "imported"));
        if (local !== undefined && imported !== undefined) names.set(local, imported);
      }
    },
    imported: (local) => (local === undefined ? undefined : names.get(local)),
  };
}

/** The elements written directly in an element, through `&&`, `?:` and `map`. */
export function childElements(element: Node): readonly Node[] {
  return list(element, "children").flatMap((entry) =>
    entry.type === "JSXExpressionContainer"
      ? producedElements(child(entry, "expression"))
      : entry.type === "JSXElement"
        ? [entry]
        : [],
  );
}

function producedElements(node: Node | undefined): readonly Node[] {
  if (node === undefined) return [];
  if (node.type === "JSXElement") return [node];
  if (node.type === "LogicalExpression") return producedElements(child(node, "right"));
  if (node.type === "ConditionalExpression") {
    return [
      ...producedElements(child(node, "consequent")),
      ...producedElements(child(node, "alternate")),
    ];
  }
  return node.type === "CallExpression"
    ? producedElements(child(list(node, "arguments")[0], "body"))
    : [];
}

export const elementName = (element: Node): string | undefined =>
  nameOf(child(child(element, "openingElement"), "name"));
