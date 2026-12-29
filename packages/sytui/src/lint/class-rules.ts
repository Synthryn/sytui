/** Rules about the classes themselves, wherever an app writes them. */
import {
  child,
  classNamesOf,
  classesOf,
  classValue,
  list,
  nameOf,
  rule,
  tagOf,
  utilityOf,
  words,
  type ClassValue,
  type Node,
  type Rule,
  type Visitors,
} from "./ast.ts";
import type { ClassCheck, ClassVerdict } from "./verdicts.ts";

const CLASS_ATTRIBUTE = /^className$|ClassName$/u;
const CLASS_BINDING = /^className$|(?:ClassNames?|CLASS_NAMES?|Classes|CLASSES)$/u;
const CLASS_CALLS = new Set(["cx", "cn"]);

/** Calls `check` with every class value: class props, class constants, `cx`, `cn` and `variants`. */
function classSites(check: (value: ClassValue) => void): Visitors {
  const at = (node: Node | undefined): void => check(classValue(node));
  return {
    JSXAttribute(node) {
      if (CLASS_ATTRIBUTE.test(nameOf(child(node, "name")) ?? "")) at(child(node, "value"));
    },
    VariableDeclarator(node) {
      if (CLASS_BINDING.test(nameOf(child(node, "id")) ?? "")) at(child(node, "init"));
    },
    Property(node) {
      if (node.computed !== true && CLASS_BINDING.test(nameOf(child(node, "key")) ?? "")) {
        at(child(node, "value"));
      }
    },
    CallExpression(node) {
      const callee = nameOf(child(node, "callee"));
      const args = list(node, "arguments");
      if (callee !== undefined && CLASS_CALLS.has(callee))
        for (const argument of args) at(argument);
      else if (callee === "variants") for (const part of variantParts(args[0])) at(part);
    },
  };
}

/** `base`, the `variants` tables and the `combined` classes of one `variants({...})` config. */
function variantParts(config: Node | undefined): readonly (Node | undefined)[] {
  return list(config, "properties").flatMap((property) => {
    const key = nameOf(child(property, "key"));
    const value = child(property, "value");
    if (key === "base" || key === "variants") return [value];
    if (key !== "combined") return [];
    return list(value, "elements").map((entry) =>
      child(
        list(entry, "properties").find((own) => nameOf(child(own, "key")) === "class"),
        "value",
      ),
    );
  });
}

const verdictRule = (check: ClassCheck, kind: ClassVerdict["kind"], description: string): Rule =>
  rule(description, (context) =>
    classSites((value) => {
      for (const { node, text } of value.texts) {
        for (const verdict of check(words(text)).values()) {
          if (verdict.kind === kind) context.report({ node, message: verdict.message });
        }
      }
    }),
  );

/** Tags that lay their content out as a block unless a class says otherwise. */
const BLOCK_TAGS = new Set(
  "div section header footer nav main article aside form fieldset ul ol details dialog pre".split(
    " ",
  ),
);
const FLEX_HELPER =
  /^(?:flex-(?:col|row|wrap)(?:-reverse)?|gap-.+|items-.+|justify-(?:start|end|center|between|around|evenly))$/u;

const flexNeedsFlex = rule("flex helpers on a box that is not flex", (context) => ({
  JSXOpeningElement(node) {
    const tag = tagOf(node);
    if (tag === undefined || !BLOCK_TAGS.has(tag)) return;
    const value = classNamesOf(node);
    if (value.dynamic) return;
    const all = classesOf(value);
    if (all.some((token) => /^(?:inline-)?(?:flex|grid)$/u.test(utilityOf(token)))) return;
    const bad = all.filter((token) => FLEX_HELPER.test(utilityOf(token)));
    if (bad.length === 0) return;
    context.report({
      node,
      message: `"${bad.join(" ")}" does nothing on a <${tag}> without "flex" or "grid". Add "flex".`,
    });
  },
}));

export function classRules(check: ClassCheck): Readonly<Record<string, Rule>> {
  return {
    "known-class": verdictRule(check, "refused", "a class the terminal engine refuses"),
    "inert-class": verdictRule(check, "inert", "a class that is accepted and changes nothing"),
    "flex-needs-flex": flexNeedsFlex,
  };
}
