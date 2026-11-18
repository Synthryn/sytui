import { WRAPPERS, isNode } from "./lint-tests-vocabulary.mjs";

export function unwrap(node) {
  let current = node;
  while (isNode(current) && WRAPPERS.has(current.type)) current = current.expression;
  return current;
}

export function unwrapAwait(node) {
  let current = unwrap(node);
  while (isNode(current) && current.type === "AwaitExpression") current = unwrap(current.argument);
  return current;
}

export function propertyName(member) {
  if (member.type !== "MemberExpression") return null;
  if (!member.computed && member.property.type === "Identifier") return member.property.name;
  if (member.computed && member.property.type === "Literal") {
    const { value } = member.property;
    return typeof value === "string" || typeof value === "number" ? String(value) : null;
  }
  return null;
}

// Dotted path for side-effect-free references such as `a`, `this.a`, `a.b[0]`.
export function referencePath(node) {
  const current = unwrap(node);
  if (!isNode(current)) return null;
  if (current.type === "Identifier") return current.name;
  if (current.type === "ThisExpression") return "this";
  if (current.type !== "MemberExpression") return null;
  const name = propertyName(current);
  if (name === null) return null;
  const object = referencePath(current.object);
  return object === null ? null : `${object}.${name}`;
}
