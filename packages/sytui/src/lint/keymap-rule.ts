/**
 * Keymaps written as literals are compiled at lint time by the compiler the app itself runs, so a
 * key that can never be typed, a shadowed route or a malformed command is reported as written.
 */
import {
  compileKeymap,
  parseKeySequence,
  type KeymapCompileOptions,
  type KeymapInput,
} from "../core/interaction-keymap-authoring.ts";
import { child, list, nameOf, rule, type Node, type Rule } from "./ast.ts";

const COMPILERS = new Set(["defineKeymap", "compileKeymap", "setKeymap"]);
/** A value the source does not spell out. */
const UNKNOWN = Symbol("unknown");

function literal(node: Node | undefined): unknown {
  if (node === undefined) return UNKNOWN;
  switch (node.type) {
    case "Literal":
      return node.value;
    case "TSAsExpression":
    case "TSSatisfiesExpression":
      return literal(child(node, "expression"));
    case "ArrayExpression": {
      const items = list(node, "elements").map(literal);
      return items.includes(UNKNOWN) ? UNKNOWN : items;
    }
    case "ObjectExpression": {
      const entries: [string, unknown][] = [];
      for (const property of list(node, "properties")) {
        const key = nameOf(child(property, "key"));
        const value = literal(child(property, "value"));
        // A handler or predicate takes no part in compiling the routes.
        if (key === "contextPredicate" || key === "argumentSchema") continue;
        if (key === undefined || value === UNKNOWN) return UNKNOWN;
        entries.push([key, value]);
      }
      return Object.fromEntries(entries);
    }
    default:
      return UNKNOWN;
  }
}

/** `compileKeymap` checks every field itself; anything that is not an object is left to the types. */
const isKeymap = (value: unknown): value is KeymapInput =>
  typeof value === "object" && value !== null;
const isOptions = (value: unknown): value is KeymapCompileOptions =>
  typeof value === "object" && value !== null;

/** Every `keys` string written in a keymap, with its node. */
function writtenKeys(node: Node | undefined): readonly Node[] {
  if (node === undefined) return [];
  if (node.type === "ArrayExpression") return list(node, "elements").flatMap(writtenKeys);
  if (node.type !== "ObjectExpression") return [];
  return list(node, "properties").flatMap((property) => {
    const key = nameOf(child(property, "key"));
    const value = child(property, "value");
    if (key === "layers" || key === "commands") return writtenKeys(value);
    if (key !== "keys" || value === undefined) return [];
    const strings = value.type === "ArrayExpression" ? list(value, "elements") : [value];
    return strings.filter((entry) => entry.type === "Literal");
  });
}

export const keymapRule: Rule = rule("a keymap that cannot work", (context) => {
  const check = (input: Node | undefined, options: Node | undefined): void => {
    let broken = false;
    for (const node of writtenKeys(input)) {
      const parsed = parseKeySequence(String(node.value));
      if (parsed.ok) continue;
      broken = true;
      context.report({
        node,
        message: `"${String(node.value)}" is no key sequence: expected ${parsed.error.expected.join(", ")}. Write keys like "ctrl+k", "shift+enter" or "g g".`,
      });
    }
    const value = literal(input);
    const settings = options === undefined ? {} : literal(options);
    if (broken || value === UNKNOWN || settings === UNKNOWN || input === undefined) return;
    if (!isKeymap(value) || !isOptions(settings)) return;
    const compiled = compileKeymap(value, settings);
    if (compiled.ok) return;
    context.report({
      node: input,
      message: `This keymap does not compile: expected ${compiled.error.expected.join(", ")}; got ${compiled.error.received.filter(Boolean).join(", ")}.`,
    });
  };
  // The local names of the framework's `run` and `render`, whose options hold a keymap.
  const starters = new Set<string>();
  const checkOptions = (options: Node | undefined): void => {
    const properties = list(options, "properties");
    const own = (name: string): Node | undefined =>
      child(
        properties.find((property) => nameOf(child(property, "key")) === name),
        "value",
      );
    const keymap = own("keymap");
    // `keymapOptions` beside it may allow overlaps.
    if (keymap?.type === "ArrayExpression" || keymap?.type === "ObjectExpression") {
      check(keymap, own("keymapOptions"));
    }
  };
  return {
    ImportDeclaration(node) {
      const source = child(node, "source")?.value;
      if (source !== "@synthryn/sytui" && source !== "@synthryn/sytui/testing") return;
      for (const specifier of list(node, "specifiers")) {
        const imported = nameOf(child(specifier, "imported"));
        const local = nameOf(child(specifier, "local"));
        if ((imported === "run" || imported === "render") && local !== undefined) {
          starters.add(local);
        }
      }
    },
    CallExpression(node) {
      const callee = child(node, "callee");
      const name = nameOf(callee?.type === "MemberExpression" ? child(callee, "property") : callee);
      if (name === undefined) return;
      const [input, options] = list(node, "arguments");
      if (callee?.type !== "MemberExpression" && starters.has(name)) checkOptions(options);
      else if (COMPILERS.has(name)) check(input, options);
    },
  };
});
