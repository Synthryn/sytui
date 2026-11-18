import { visitorKeys } from "oxc-parser";
import {
  ASSERTION_HELPER_PATTERN,
  ASSERT_MODULES,
  TEST_MODULES,
  FS_MODULES,
  READ_FUNCTIONS,
  FUNCTIONS,
  SCOPES,
  EXPECT_MODIFIERS,
  isNode,
} from "./lint-tests-vocabulary.mjs";
import { unwrap, propertyName } from "./lint-tests-ast.mjs";

function indexProgram(program) {
  const parents = new Map();
  const nodes = [];
  const stack = [program];
  while (stack.length > 0) {
    const node = stack.pop();
    nodes.push(node);
    const keys = visitorKeys[node.type] ?? [];
    for (let key = keys.length - 1; key >= 0; key -= 1) {
      const value = node[keys[key]];
      const children = Array.isArray(value) ? value : [value];
      for (let index = children.length - 1; index >= 0; index -= 1) {
        const child = children[index];
        if (!isNode(child)) continue;
        parents.set(child, node);
        stack.push(child);
      }
    }
  }
  return { nodes, parents };
}

export function subtree(node) {
  const nodes = [];
  const stack = [node];
  while (stack.length > 0) {
    const current = stack.pop();
    nodes.push(current);
    for (const key of visitorKeys[current.type] ?? []) {
      const value = current[key];
      for (const child of Array.isArray(value) ? value : [value]) {
        if (isNode(child)) stack.push(child);
      }
    }
  }
  return nodes;
}

function importedName(specifier) {
  const { imported } = specifier;
  return imported.type === "Identifier" ? imported.name : String(imported.value);
}

function bindingNames(pattern, names = []) {
  if (!isNode(pattern)) return names;
  switch (pattern.type) {
    case "Identifier":
      names.push(pattern.name);
      break;
    case "ObjectPattern":
      for (const property of pattern.properties) {
        bindingNames(property.type === "RestElement" ? property.argument : property.value, names);
      }
      break;
    case "ArrayPattern":
      for (const element of pattern.elements) bindingNames(element, names);
      break;
    case "AssignmentPattern":
      bindingNames(pattern.left, names);
      break;
    case "RestElement":
      bindingNames(pattern.argument, names);
      break;
    default:
      break;
  }
  return names;
}

export function createContext(program, filename, root) {
  const { nodes, parents } = indexProgram(program);
  const context = {
    filename,
    root,
    nodes,
    parents,
    assertObjects: new Map(),
    assertFunctions: new Map(),
    expectNames: new Set(["expect"]),
    testNames: new Set(["it", "test"]),
    readFunctions: new Set(READ_FUNCTIONS),
    declarations: new Map(),
    tainted: new Set(),
  };
  for (const statement of program.body) {
    if (statement.type === "ImportDeclaration") registerImport(context, statement);
  }
  for (const node of nodes) registerDeclarations(context, node);
  return context;
}

function registerImport(context, statement) {
  const from = statement.source.value;
  for (const specifier of statement.specifiers) {
    const local = specifier.local.name;
    const name = specifier.type === "ImportSpecifier" ? importedName(specifier) : "default";
    if (ASSERT_MODULES.has(from)) {
      const strict = from.endsWith("/strict");
      if (name === "default" || specifier.type === "ImportNamespaceSpecifier") {
        context.assertObjects.set(local, strict);
      } else if (name === "strict") {
        context.assertObjects.set(local, true);
      } else {
        context.assertFunctions.set(local, { method: name, strict });
      }
    } else if (TEST_MODULES.has(from)) {
      if (name === "expect") context.expectNames.add(local);
      if (name === "assert") context.assertObjects.set(local, false);
      if (name === "it" || name === "test" || (from === "node:test" && name === "default")) {
        context.testNames.add(local);
      }
    } else if (FS_MODULES.has(from) && READ_FUNCTIONS.has(name)) {
      context.readFunctions.add(local);
    }
  }
}

function addDeclaration(context, name, declaration) {
  const list = context.declarations.get(name) ?? [];
  list.push(declaration);
  context.declarations.set(name, list);
}

function enclosingScope(context, node) {
  let current = context.parents.get(node);
  while (current !== undefined && !SCOPES.has(current.type)) current = context.parents.get(current);
  return current ?? node;
}

function registerDeclarations(context, node) {
  if (node.type === "VariableDeclarator") {
    const scope = enclosingScope(context, node);
    const init = node.id.type === "Identifier" ? node.init : null;
    for (const name of bindingNames(node.id)) {
      addDeclaration(context, name, { init, node, scope });
    }
  } else if (FUNCTIONS.has(node.type)) {
    for (const parameter of node.params) {
      for (const name of bindingNames(parameter)) {
        addDeclaration(context, name, { init: null, node: parameter, scope: node });
      }
    }
  }
}

export function resolveDeclaration(context, name, offset) {
  let best = null;
  for (const declaration of context.declarations.get(name) ?? []) {
    const { scope } = declaration;
    if (scope.start > offset || scope.end < offset) continue;
    if (best === null || scope.end - scope.start < best.scope.end - best.scope.start) {
      best = declaration;
    }
  }
  return best;
}

export function isReference(context, identifier) {
  const parent = context.parents.get(identifier);
  if (parent === undefined) return true;
  if (parent.type === "MemberExpression") return parent.object === identifier || parent.computed;
  if (parent.type === "Property") return parent.value === identifier || parent.computed;
  return !(parent.type === "VariableDeclarator" && parent.id === identifier);
}

function isExpectCallee(context, callee) {
  const node = unwrap(callee);
  if (node.type === "Identifier") return context.expectNames.has(node.name);
  return (
    node.type === "MemberExpression" &&
    propertyName(node) === "soft" &&
    unwrap(node.object).type === "Identifier" &&
    context.expectNames.has(unwrap(node.object).name)
  );
}

function describeExpect(context, call, callee) {
  const matcher = propertyName(callee);
  if (matcher === null) return null;
  let object = unwrap(callee.object);
  let negated = false;
  while (object.type === "MemberExpression" && EXPECT_MODIFIERS.has(propertyName(object))) {
    if (propertyName(object) === "not") negated = !negated;
    object = unwrap(object.object);
  }
  if (object.type === "Identifier" && context.expectNames.has(object.name)) {
    return matcher === "assertions" || matcher === "hasAssertions" ? { kind: "plan" } : null;
  }
  if (object.type !== "CallExpression" || !isExpectCallee(context, object.callee)) return null;
  return { kind: "expect", matcher, negated, actual: object.arguments[0], args: call.arguments };
}

export function describeAssertion(context, call) {
  const callee = unwrap(call.callee);
  if (callee.type === "Identifier") {
    const { name } = callee;
    if (context.assertObjects.has(name)) {
      return {
        kind: "assert",
        method: "ok",
        strict: context.assertObjects.get(name),
        args: call.arguments,
      };
    }
    const imported = context.assertFunctions.get(name);
    if (imported !== undefined) return { kind: "assert", ...imported, args: call.arguments };
    return ASSERTION_HELPER_PATTERN.test(name) ? { kind: "helper", args: call.arguments } : null;
  }
  if (callee.type !== "MemberExpression") return null;
  const expectation = describeExpect(context, call, callee);
  if (expectation !== null) return expectation;
  const method = propertyName(callee);
  if (method === null) return null;
  let object = unwrap(callee.object);
  let strict = null;
  if (object.type === "MemberExpression" && propertyName(object) === "strict") {
    object = unwrap(object.object);
    strict = true;
  }
  if (object.type === "Identifier" && context.assertObjects.has(object.name)) {
    return {
      kind: "assert",
      method,
      strict: strict ?? context.assertObjects.get(object.name),
      args: call.arguments,
    };
  }
  if (object.type === "MemberExpression" && propertyName(object) === "assert") {
    return { kind: "assert", method, strict: true, args: call.arguments };
  }
  if (method === "plan" && object.type === "Identifier") return { kind: "plan" };
  return ASSERTION_HELPER_PATTERN.test(method) ? { kind: "helper", args: call.arguments } : null;
}

export function assertionCalls(context) {
  const calls = [];
  for (const node of context.nodes) {
    if (node.type !== "CallExpression") continue;
    const assertion = describeAssertion(context, node);
    if (assertion !== null) calls.push({ node, assertion });
  }
  return calls;
}
