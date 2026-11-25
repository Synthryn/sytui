/**
 * The official stylesheet as plain data: rules, at-rules and declarations, nothing else the
 * compiler reads. A snapshot stores it next to its CSS so a start rebuilds the class index from
 * JSON instead of parsing the CSS with postcss.
 */
import type { ChildNode } from "postcss";
import { parseCss } from "../runtime/css-parse.ts";
import { isRecord, isUnknownArray } from "../runtime/guards.ts";

export interface TreeDecl {
  readonly type: "decl";
  readonly prop: string;
  readonly value: string;
  readonly important: boolean;
}
export interface TreeRule {
  readonly type: "rule";
  readonly selector: string;
  readonly nodes: readonly TreeNode[];
  readonly parent: TreeBlock | undefined;
}
export interface TreeAtRule {
  readonly type: "atrule";
  readonly name: string;
  readonly params: string;
  readonly nodes: readonly TreeNode[];
  readonly parent: TreeBlock | undefined;
}
export type TreeBlock = TreeRule | TreeAtRule;
export type TreeNode = TreeDecl | TreeBlock;

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/** The tree of a stylesheet; comments carry nothing the compiler uses. */
export function treeOf(css: string): TreeNode[] {
  const convert = (nodes: readonly ChildNode[], parent: TreeBlock | undefined): TreeNode[] => {
    const out: TreeNode[] = [];
    for (const node of nodes) {
      if (node.type === "decl") {
        out.push({
          type: "decl",
          prop: node.prop,
          value: node.value,
          important: node.important === true,
        });
      } else if (node.type === "rule") {
        const rule: Mutable<TreeRule> = {
          type: "rule",
          selector: node.selector,
          nodes: [],
          parent,
        };
        rule.nodes = convert(node.nodes, rule);
        out.push(rule);
      } else if (node.type === "atrule") {
        const atRule: Mutable<TreeAtRule> = {
          type: "atrule",
          name: node.name,
          params: node.params,
          nodes: [],
          parent,
        };
        atRule.nodes = convert(node.nodes ?? [], atRule);
        out.push(atRule);
      }
    }
    return out;
  };
  return convert(parseCss(css).nodes, undefined);
}

function text(value: unknown, what: string): string {
  if (typeof value !== "string") throw new TypeError(`invalid Tailwind tree: ${what}`);
  return value;
}

/** The JSON form of `tree`: the same nodes without the parent links. */
export function wireOf(tree: readonly TreeNode[]): unknown[] {
  return tree.map((node) => {
    if (node.type === "decl") return node;
    const nodes = wireOf(node.nodes);
    return node.type === "rule"
      ? { type: node.type, selector: node.selector, nodes }
      : { type: node.type, name: node.name, params: node.params, nodes };
  });
}

/** Rebuilds the linked tree from its JSON form; any other shape throws, as a file on disk is untrusted. */
export function readTree(wire: unknown, parent?: TreeBlock): TreeNode[] {
  if (!isUnknownArray(wire)) throw new TypeError("invalid Tailwind tree: not a list");
  const out: TreeNode[] = [];
  for (const node of wire) {
    if (!isRecord(node)) throw new TypeError("invalid Tailwind tree: not a node");
    if (node.type === "decl") {
      out.push({
        type: "decl",
        prop: text(node.prop, "prop"),
        value: text(node.value, "value"),
        important: node.important === true,
      });
    } else if (node.type === "rule") {
      const rule: Mutable<TreeRule> = {
        type: "rule",
        selector: text(node.selector, "selector"),
        nodes: [],
        parent,
      };
      rule.nodes = readTree(node.nodes, rule);
      out.push(rule);
    } else if (node.type === "atrule") {
      const atRule: Mutable<TreeAtRule> = {
        type: "atrule",
        name: text(node.name, "name"),
        params: text(node.params, "params"),
        nodes: [],
        parent,
      };
      atRule.nodes = readTree(node.nodes, atRule);
      out.push(atRule);
    } else throw new TypeError("invalid Tailwind tree: unknown node type");
  }
  return out;
}

/** Calls `visit` on every node of `nodes` and their descendants, parents first (document order). */
export function walkTree(nodes: readonly TreeNode[], visit: (node: TreeNode) => void): void {
  for (const node of nodes) {
    visit(node);
    if (node.type !== "decl") walkTree(node.nodes, visit);
  }
}
