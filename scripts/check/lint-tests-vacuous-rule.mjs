import {
  FUNCTIONS,
  ITERATION_CALLBACKS,
  NON_EMPTY,
  WEAK_MATCHERS,
  isNode,
} from "./lint-tests-vocabulary.mjs";
import { unwrap, unwrapAwait, propertyName, referencePath } from "./lint-tests-ast.mjs";
import {
  subtree,
  resolveDeclaration,
  isReference,
  describeAssertion,
} from "./lint-tests-context.mjs";
import { constantValue } from "./lint-tests-constants.mjs";

function isTestCallee(context, callee) {
  const node = unwrap(callee);
  if (node.type === "Identifier") return context.testNames.has(node.name);
  if (node.type === "CallExpression") return isTestCallee(context, node.callee);
  if (node.type !== "MemberExpression") return false;
  const name = propertyName(node);
  if ((name === "test" || name === "it") && unwrap(node.object).type === "Identifier") return true;
  return isTestCallee(context, node.object);
}

function isTestCallback(context, fn) {
  const parent = context.parents.get(fn);
  return (
    parent?.type === "CallExpression" &&
    parent.arguments.includes(fn) &&
    isTestCallee(context, parent.callee)
  );
}

function isIterationCallback(context, fn) {
  const parent = context.parents.get(fn);
  return (
    parent?.type === "CallExpression" &&
    parent.arguments[0] === fn &&
    ITERATION_CALLBACKS.has(propertyName(unwrap(parent.callee)) ?? "")
  );
}

function owningTest(context, node) {
  let current = context.parents.get(node);
  while (current !== undefined) {
    if (FUNCTIONS.has(current.type)) {
      if (isTestCallback(context, current)) return current;
      if (!isIterationCallback(context, current)) return null;
    }
    current = context.parents.get(current);
  }
  return null;
}

function isNonEmptyLiteral(node) {
  const current = unwrap(node);
  if (!isNode(current)) return false;
  if (current.type === "ArrayExpression") return current.elements.length > 0;
  if (current.type === "ObjectExpression") return current.properties.length > 0;
  if (current.type === "ConditionalExpression") {
    return isNonEmptyLiteral(current.consequent) && isNonEmptyLiteral(current.alternate);
  }
  if (current.type === "NewExpression" || current.type === "CallExpression") {
    const callee = unwrap(current.callee);
    const name = callee.type === "Identifier" ? callee.name : propertyName(callee);
    return ["Map", "Set", "freeze"].includes(name ?? "") && isNonEmptyLiteral(current.arguments[0]);
  }
  return false;
}

// Returns the dotted collection key, NON_EMPTY when the collection is provably
// non-empty (directly or through a length-preserving derivation), or null when
// it cannot be named.
function collectionKey(context, node, depth = 0) {
  const current = unwrapAwait(node);
  if (!isNode(current) || depth > 6) return null;
  if (isNonEmptyLiteral(current)) return NON_EMPTY;
  if (current.type === "Identifier") {
    const declaration = resolveDeclaration(context, current.name, current.start);
    const init = declaration?.init;
    return init && collectionKey(context, init, depth + 1) === NON_EMPTY ? NON_EMPTY : current.name;
  }
  if (current.type === "MemberExpression") return referencePath(current);
  if (current.type === "ArrayExpression") {
    const [element] = current.elements;
    return current.elements.length === 1 && element?.type === "SpreadElement"
      ? collectionKey(context, element.argument, depth + 1)
      : null;
  }
  if (current.type !== "CallExpression") return null;
  const callee = unwrap(current.callee);
  const method = propertyName(callee);
  const owner = callee.type === "MemberExpression" ? referencePath(callee.object) : null;
  if (
    (owner === "Object" && ["entries", "keys", "values"].includes(method)) ||
    (owner === "Array" && method === "from") ||
    (owner === "Promise" && ["all", "allSettled"].includes(method))
  ) {
    return collectionKey(context, current.arguments[0], depth + 1);
  }
  if (
    ["entries", "keys", "values", "map", "toSorted", "toReversed", "sort", "reverse"].includes(
      method,
    )
  ) {
    return collectionKey(context, callee.object, depth + 1);
  }
  return null;
}

function loopCollection(node) {
  if (node.type === "ForOfStatement" || node.type === "ForInStatement") return node.right;
  if (node.type === "ForStatement") {
    const test = unwrap(node.test);
    // `index <= xs.length` runs at least once, so only `<` can skip the body.
    if (test?.type !== "BinaryExpression" || test.operator !== "<") return null;
    const bound = unwrap(test.right);
    return bound.type === "MemberExpression" && ["length", "size"].includes(propertyName(bound))
      ? bound.object
      : null;
  }
  return null;
}

function maximalPaths(context, root) {
  const paths = [];
  for (const node of subtree(root)) {
    if (node.type !== "Identifier" && node.type !== "MemberExpression") continue;
    const parent = context.parents.get(node);
    if (
      parent?.type === "MemberExpression" &&
      parent.object === node &&
      propertyName(parent) !== null
    )
      continue;
    if (node.type === "Identifier" && !isReference(context, node)) continue;
    const path = referencePath(node);
    if (path !== null) paths.push(path);
  }
  return paths;
}

function relatesTo(path, key) {
  return path === key || key.startsWith(`${path}.`) || path.startsWith(`${key}.`);
}

function guardsCollection(context, assertion, family) {
  if (assertion.kind === "plan") return true;
  const operands =
    assertion.kind === "expect" ? [assertion.actual, ...assertion.args] : assertion.args;
  const paths = operands.filter(isNode).flatMap((operand) => maximalPaths(context, operand));
  const related = paths.filter((path) => family.some((key) => relatesTo(path, key)));
  if (related.some((path) => family.some((key) => path === `${key}.every`))) return false;
  const derived = related.some((path) => !family.includes(path));
  if (assertion.kind === "expect") {
    return derived || (related.length > 0 && !WEAK_MATCHERS.has(assertion.matcher));
  }
  if (assertion.kind === "assert" && assertion.method === "ok") return derived;
  return related.length > 0;
}

// A collection, the collection it was derived from by a length-preserving
// operation, and local collections derived from either share one guard.
function collectionFamily(context, key, owner, offset) {
  const family = [key];
  let current = key;
  while (!current.includes(".") && family.length < 8) {
    const init = resolveDeclaration(context, current, offset)?.init;
    const source = init ? collectionKey(context, init) : null;
    if (typeof source !== "string" || source === current || family.includes(source)) break;
    family.push(source);
    current = source;
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const node of context.nodes) {
      if (node.type !== "VariableDeclarator" || node.id.type !== "Identifier" || node.init === null)
        continue;
      if (node.start < owner.start || node.end > owner.end || family.includes(node.id.name))
        continue;
      const init = unwrapAwait(node.init);
      if (init.type !== "CallExpression" && init.type !== "ArrayExpression") continue;
      const source = collectionKey(context, init);
      if (typeof source === "string" && family.includes(source)) {
        family.push(node.id.name);
        changed = true;
      }
    }
  }
  return family;
}

// Module-level or imported SCREAMING_CASE bindings are static tables; a loop
// over one is table-driven, not evidence that runtime work occurred.
function isStaticTable(context, key, offset) {
  const [root] = key.split(".");
  if (!/^[A-Z][A-Z0-9_]*$/u.test(root)) return false;
  const declaration = resolveDeclaration(context, root, offset);
  return declaration === null || declaration.scope.type === "Program";
}

function everyCollection(assertion) {
  let subject = null;
  if (assertion.kind === "expect") {
    const expected = assertion.args.length === 0 ? true : constantValue(assertion.args[0]);
    const truthy =
      (["toBe", "toEqual", "toStrictEqual"].includes(assertion.matcher) && expected === true) ||
      assertion.matcher === "toBeTruthy";
    if (truthy !== assertion.negated) subject = assertion.actual;
  } else if (assertion.kind === "assert") {
    if (assertion.method === "ok") subject = assertion.args[0];
    if (
      ["equal", "strictEqual"].includes(assertion.method) &&
      constantValue(assertion.args[1]) === true
    ) {
      subject = assertion.args[0];
    }
  }
  const call = unwrapAwait(subject);
  if (call?.type !== "CallExpression") return null;
  const callee = unwrap(call.callee);
  return propertyName(callee) === "every" ? callee.object : null;
}

function containsAssertion(context, node) {
  return subtree(node).some(
    (inner) =>
      inner.type === "CallExpression" &&
      ["expect", "assert", "helper"].includes(describeAssertion(context, inner)?.kind),
  );
}

function vacuousCandidates(context, calls) {
  const candidates = [];
  for (const { node, assertion } of calls) {
    const collection = everyCollection(assertion);
    if (collection !== null) candidates.push({ node, collection, kind: "every" });
  }
  for (const node of context.nodes) {
    if (node.type === "CallExpression" && propertyName(unwrap(node.callee)) === "forEach") {
      const [callback] = node.arguments;
      if (FUNCTIONS.has(callback?.type) && containsAssertion(context, callback.body)) {
        candidates.push({ node, collection: unwrap(node.callee).object, kind: "loop" });
      }
      continue;
    }
    const collection = loopCollection(node);
    if (collection !== null && containsAssertion(context, node.body)) {
      candidates.push({ node, collection, kind: "loop" });
    }
  }
  return candidates;
}

const BRANCHING = new Set([
  "CatchClause",
  "ConditionalExpression",
  "DoWhileStatement",
  "ForInStatement",
  "ForOfStatement",
  "ForStatement",
  "IfStatement",
  "LogicalExpression",
  "SwitchCase",
  "WhileStatement",
  ...FUNCTIONS,
]);

// `xs.push(value)` that always runs in the test before the loop makes `xs`
// non-empty by construction.
function populatedUnconditionally(context, key, owner, loop) {
  return context.nodes.some((node) => {
    if (node.type !== "CallExpression" || node.start < owner.start || node.end > loop.start) {
      return false;
    }
    const callee = unwrap(node.callee);
    if (!["add", "push", "set", "unshift"].includes(propertyName(callee) ?? "")) return false;
    if (node.arguments.length === 0 || referencePath(callee.object) !== key) return false;
    let current = context.parents.get(node);
    while (current !== undefined && current !== owner) {
      if (BRANCHING.has(current.type)) return false;
      current = context.parents.get(current);
    }
    return current === owner;
  });
}

export function vacuousCollectionRule(context, calls, report) {
  for (const candidate of vacuousCandidates(context, calls)) {
    const owner = owningTest(context, candidate.node);
    if (owner === null) continue;
    const key = collectionKey(context, candidate.collection);
    if (typeof key !== "string" || isStaticTable(context, key, candidate.node.start)) continue;
    if (populatedUnconditionally(context, key, owner, candidate.node)) continue;
    const family = collectionFamily(context, key, owner, candidate.node.start);
    const guarded = calls.some(
      ({ node, assertion }) =>
        node !== candidate.node &&
        node.start >= owner.start &&
        node.end <= owner.end &&
        !(node.start >= candidate.node.start && node.end <= candidate.node.end) &&
        guardsCollection(context, assertion, family),
    );
    if (guarded) continue;
    const shape = candidate.kind === "every" ? `\`${key}.every(...)\`` : `loop over \`${key}\``;
    report(
      "vacuous-collection-assertion",
      candidate.node,
      `${shape} passes when \`${key}\` is empty; assert its length or identity in this test`,
    );
  }
}
