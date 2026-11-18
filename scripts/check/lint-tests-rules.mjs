import nodeAssert from "node:assert";
import { posix, resolve } from "node:path";
import { parseSync, visitorKeys } from "oxc-parser";

// Syntax-tree rules for the `npm run lint:tests` lane. Every rule is
// deliberately conservative: it reports only shapes it can prove from one file,
// and stays silent when a value, path, or collection cannot be resolved.

const RULE_IDS = new Set([
  "constant-assertion",
  "no-self-compare",
  "source-spelling-assertion",
  "vacuous-collection-assertion",
  "weak-presence-assertion",
]);

const ASSERTION_HELPER_PATTERN = /^(?:expect|assert)[A-Z0-9_]/u;

const ALLOW_COMMENT = /^\s*lint-tests-allow(?<scope>-file)?\s+(?<rule>[^:\s]+)(?<rest>.*)$/u;
const ALLOW_REASON = /^\s*:\s*\S/u;
const ASSERT_MODULES = new Set(["node:assert", "node:assert/strict", "assert", "assert/strict"]);
const TEST_MODULES = new Set(["vitest", "node:test", "@jest/globals"]);
const FS_MODULES = new Set(["node:fs", "fs", "node:fs/promises", "fs/promises"]);
const READ_FUNCTIONS = new Set(["readFileSync", "readFile"]);
const WRAPPERS = new Set([
  "ChainExpression",
  "ParenthesizedExpression",
  "TSAsExpression",
  "TSNonNullExpression",
  "TSSatisfiesExpression",
  "TSTypeAssertion",
]);
const FUNCTIONS = new Set(["ArrowFunctionExpression", "FunctionDeclaration", "FunctionExpression"]);
const SCOPES = new Set([
  "BlockStatement",
  "ForInStatement",
  "ForOfStatement",
  "ForStatement",
  "Program",
  "StaticBlock",
  ...FUNCTIONS,
]);
const EXPECT_MODIFIERS = new Set(["not", "resolves", "rejects"]);
const THROWING_QUERY = /^(?:get|getAll|find|findAll)By[A-Z]/u;
const ITERATION_CALLBACKS = new Set(["forEach", "map", "flatMap", "every", "some", "filter"]);

const UNKNOWN = Symbol("unknown");
const NON_EMPTY = Symbol("non-empty");

// Implementation sources: script/runtime languages read as text. Declaration
// files are public type surface, not implementation spelling.
const IMPLEMENTATION_SOURCE = /\.(?:[cm]?[jt]sx?|rs|py|go)$/u;
const DECLARATION_SOURCE = /\.d\.[cm]?ts$/u;
const TEST_SOURCE = /\.(?:test|spec)(?:-d)?\.[^./]+$/u;
// Generated output, compiler/serializer artifacts, canonical spec manifests,
// fixtures, and test helpers are contracts whose exact text is under test.
const EXEMPT_SOURCE_SEGMENT =
  /(?:^|\/)(?:dist|spec|fixtures|__fixtures__|generated|vendor|test|tests|__tests__)(?:\/|$)/u;
const GENERATED_SOURCE_NAME = /(?:^|[./-])generated(?:[./-]|$)/u;

const TEXT_DERIVATIONS = new Set([
  "at",
  "normalize",
  "replace",
  "replaceAll",
  "slice",
  "substring",
  "toLowerCase",
  "toString",
  "toUpperCase",
  "trim",
  "trimEnd",
  "trimStart",
]);
const TEXT_PROBES = new Set([
  "endsWith",
  "includes",
  "indexOf",
  "lastIndexOf",
  "match",
  "matchAll",
  "search",
  "startsWith",
]);
const PATTERN_PROBES = new Set(["exec", "test"]);
const TEXT_MATCHERS = new Set(["toContain", "toMatch"]);
const TEXT_ASSERTIONS = new Set(["match", "doesNotMatch"]);

const SELF_MATCHERS = new Set(["toBe", "toEqual", "toStrictEqual", "toMatchObject"]);
const SELF_ASSERTIONS = new Set([
  "deepEqual",
  "deepStrictEqual",
  "equal",
  "partialDeepStrictEqual",
  "strictEqual",
]);
const CONSTANT_ASSERTIONS = new Set([
  ...SELF_ASSERTIONS,
  "doesNotMatch",
  "match",
  "notDeepEqual",
  "notDeepStrictEqual",
  "notEqual",
  "notStrictEqual",
  "ok",
]);
const WEAK_MATCHERS = new Set([
  "toBeDefined",
  "toBeFalsy",
  "toBeInstanceOf",
  "toBeNull",
  "toBeTruthy",
  "toBeTypeOf",
  "toBeUndefined",
]);

function isNode(value) {
  return typeof value === "object" && value !== null && typeof value.type === "string";
}

function unwrap(node) {
  let current = node;
  while (isNode(current) && WRAPPERS.has(current.type)) current = current.expression;
  return current;
}

function unwrapAwait(node) {
  let current = unwrap(node);
  while (isNode(current) && current.type === "AwaitExpression") current = unwrap(current.argument);
  return current;
}

function propertyName(member) {
  if (member.type !== "MemberExpression") return null;
  if (!member.computed && member.property.type === "Identifier") return member.property.name;
  if (member.computed && member.property.type === "Literal") {
    const { value } = member.property;
    return typeof value === "string" || typeof value === "number" ? String(value) : null;
  }
  return null;
}

// Dotted path for side-effect-free references such as `a`, `this.a`, `a.b[0]`.
function referencePath(node) {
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

function subtree(node) {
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

function createContext(program, filename, root) {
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

function resolveDeclaration(context, name, offset) {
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

function isReference(context, identifier) {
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

function describeAssertion(context, call) {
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

function assertionCalls(context) {
  const calls = [];
  for (const node of context.nodes) {
    if (node.type !== "CallExpression") continue;
    const assertion = describeAssertion(context, node);
    if (assertion !== null) calls.push({ node, assertion });
  }
  return calls;
}

function constantValue(node) {
  const current = unwrap(node);
  if (!isNode(current)) return UNKNOWN;
  switch (current.type) {
    case "Literal":
      return current.regex === undefined || current.regex === null
        ? current.value
        : new RegExp(current.regex.pattern, current.regex.flags);
    case "TemplateLiteral":
      return current.expressions.length === 0
        ? current.quasis.map((quasi) => quasi.value.cooked).join("")
        : UNKNOWN;
    case "Identifier":
      if (current.name === "undefined") return undefined;
      if (current.name === "NaN") return Number.NaN;
      return current.name === "Infinity" ? Number.POSITIVE_INFINITY : UNKNOWN;
    case "UnaryExpression":
      return constantUnary(current);
    case "ArrayExpression":
      return constantArray(current);
    case "ObjectExpression":
      return constantObject(current);
    default:
      return UNKNOWN;
  }
}

function constantUnary(node) {
  const value = constantValue(node.argument);
  if (value === UNKNOWN) return UNKNOWN;
  switch (node.operator) {
    case "!":
      return !value;
    case "-":
      return typeof value === "number" || typeof value === "bigint" ? -value : UNKNOWN;
    case "+":
      return typeof value === "number" ? value : UNKNOWN;
    case "void":
      return undefined;
    default:
      return UNKNOWN;
  }
}

function constantArray(node) {
  const values = [];
  for (const element of node.elements) {
    if (!isNode(element) || element.type === "SpreadElement") return UNKNOWN;
    const value = constantValue(element);
    if (value === UNKNOWN) return UNKNOWN;
    values.push(value);
  }
  return values;
}

function constantObject(node) {
  const values = {};
  for (const property of node.properties) {
    if (
      property.type !== "Property" ||
      property.computed ||
      property.method ||
      property.kind !== "init"
    ) {
      return UNKNOWN;
    }
    const key = property.key.type === "Identifier" ? property.key.name : property.key.value;
    if (typeof key !== "string" && typeof key !== "number") return UNKNOWN;
    const value = constantValue(property.value);
    if (value === UNKNOWN) return UNKNOWN;
    values[key] = value;
  }
  return values;
}

function assertionPasses(check) {
  try {
    check();
    return true;
  } catch (error) {
    if (error instanceof nodeAssert.AssertionError) return false;
    throw error;
  }
}

function matcherPasses(matcher, actual, expected) {
  const strict = nodeAssert.strict;
  switch (matcher) {
    case "toBe":
      return Object.is(actual, expected);
    case "toEqual":
    case "toStrictEqual":
      return assertionPasses(() => strict.deepEqual(actual, expected));
    case "toBeTruthy":
      return Boolean(actual);
    case "toBeFalsy":
      return !actual;
    case "toBeDefined":
      return actual !== undefined;
    case "toBeUndefined":
      return actual === undefined;
    case "toBeNull":
      return actual === null;
    case "toBeNaN":
      return Number.isNaN(actual);
    case "toContain":
      return typeof actual === "string" || Array.isArray(actual) ? actual.includes(expected) : null;
    case "toHaveLength":
      return typeof actual === "string" || Array.isArray(actual)
        ? actual.length === expected
        : null;
    case "toMatch":
      if (typeof actual !== "string") return null;
      if (expected instanceof RegExp) return expected.test(actual);
      return typeof expected === "string" ? actual.includes(expected) : null;
    default:
      return null;
  }
}

function assertMethodPasses(method, strict, values) {
  if (method === "ok") return Boolean(values[0]);
  const implementation = (strict ? nodeAssert.strict : nodeAssert)[method];
  if (typeof implementation !== "function") return null;
  return assertionPasses(() => implementation(...values));
}

function constantAssertionMessage(assertion) {
  if (assertion.kind === "expect") {
    const { matcher, negated, actual, args } = assertion;
    const actualPath = referencePath(actual);
    if (
      !negated &&
      SELF_MATCHERS.has(matcher) &&
      actualPath !== null &&
      actualPath === referencePath(args[0])
    ) {
      return `\`${matcher}\` compares \`${actualPath}\` with itself`;
    }
    const actualValue = constantValue(actual);
    if (actualValue === UNKNOWN) return null;
    const expected = args.map(constantValue);
    if (expected.includes(UNKNOWN)) return null;
    const passes = matcherPasses(matcher, actualValue, expected[0]);
    return passes === null || passes === negated
      ? null
      : `\`${matcher}\` on a constant always passes`;
  }
  if (assertion.kind !== "assert" || !CONSTANT_ASSERTIONS.has(assertion.method)) return null;
  const { method, strict, args } = assertion;
  const operands = args.slice(0, method === "ok" ? 1 : 2);
  if (operands.length === 0) return null;
  const path = referencePath(operands[0]);
  if (
    SELF_ASSERTIONS.has(method) &&
    path !== null &&
    operands.length === 2 &&
    path === referencePath(operands[1])
  ) {
    return `\`assert.${method}\` compares \`${path}\` with itself`;
  }
  const values = operands.map(constantValue);
  if (values.includes(UNKNOWN)) return null;
  return assertMethodPasses(method, strict, values) === true
    ? `\`assert.${method}\` on constants always passes`
    : null;
}

// `getBy*`/`findBy*` already throw when nothing matches, so a presence
// matcher on their result adds nothing; `toBeDefined`/`toBeTruthy` on any value
// pass for `0`-like surprises and wrong shapes. Assert the value instead.
function weakPresenceMessage({ matcher, negated, actual }) {
  if (!negated && (matcher === "toBeDefined" || matcher === "toBeTruthy"))
    return `\`${matcher}\` accepts any value`;
  if (negated && matcher === "toBeUndefined") return "`not.toBeUndefined` accepts any value";
  if (!negated || matcher !== "toBeNull" || !isNode(actual)) return null;
  const query = unwrapAwait(actual);
  if (query.type !== "CallExpression") return null;
  const callee = unwrap(query.callee);
  const name = callee.type === "Identifier" ? callee.name : propertyName(callee);
  return THROWING_QUERY.test(name ?? "")
    ? "a `get*`/`find*` query already throws when it finds nothing"
    : null;
}

function weakPresenceRule(calls, report) {
  for (const { node, assertion } of calls) {
    if (assertion.kind !== "expect") continue;
    const message = weakPresenceMessage(assertion);
    if (message !== null)
      report(
        "weak-presence-assertion",
        node,
        `${message}; assert the expected value or structure instead`,
      );
  }
}

function constantAssertionRule(calls, report) {
  for (const call of calls) {
    const message = constantAssertionMessage(call.assertion);
    if (message !== null) {
      report("constant-assertion", call.node, `${message}; assert an observed value instead`);
    }
  }
}

// Joins path fragments; a later absolute fragment restarts the path. A path
// that starts with `*` has an unknown root and is left unnormalized.
function joinPatterns(parts) {
  let joined = "";
  for (const part of parts) {
    if (joined === "" || part.startsWith("/")) joined = part;
    else joined = `${joined}/${part}`;
  }
  return joined.startsWith("/") ? posix.normalize(joined) : joined;
}

function directoryPattern(pattern) {
  if (pattern.endsWith("/")) return pattern;
  return pattern.startsWith("/") ? posix.dirname(pattern) : "*";
}

// Absolute POSIX path text with `*` for unknown parts. Module anchors resolve
// against the linted file; paths rooted in unknown values (temporary or
// generated directories, parameters) never qualify as repository sources.
function pathPattern(context, node, depth = 0) {
  const current = unwrapAwait(node);
  if (!isNode(current) || depth > 8) return "*";
  switch (current.type) {
    case "Literal":
      return typeof current.value === "string" ? current.value : "*";
    case "TemplateLiteral":
      return current.quasis
        .map((quasi, index) =>
          index < current.expressions.length
            ? `${quasi.value.cooked}${pathPattern(context, current.expressions[index], depth + 1)}`
            : quasi.value.cooked,
        )
        .join("");
    case "Identifier": {
      if (current.name === "__filename") return context.filename;
      if (current.name === "__dirname") return posix.dirname(context.filename);
      const declaration = resolveDeclaration(context, current.name, current.start);
      return declaration?.init ? pathPattern(context, declaration.init, depth + 1) : "*";
    }
    case "MemberExpression":
      return memberPathPattern(context, current, depth);
    case "NewExpression": {
      const callee = unwrap(current.callee);
      if (callee.type !== "Identifier" || callee.name !== "URL") return "*";
      const [target, base] = current.arguments;
      const relativeTarget = pathPattern(context, target, depth + 1);
      return base === undefined
        ? relativeTarget
        : joinPatterns([directoryPattern(pathPattern(context, base, depth + 1)), relativeTarget]);
    }
    case "CallExpression":
      return callPathPattern(context, current, depth);
    default:
      return "*";
  }
}

function memberPathPattern(context, member, depth) {
  const name = propertyName(member);
  if (unwrap(member.object).type === "MetaProperty") {
    if (name === "url" || name === "filename") return context.filename;
    return name === "dirname" ? posix.dirname(context.filename) : "*";
  }
  return name === "pathname" || name === "href"
    ? pathPattern(context, member.object, depth + 1)
    : "*";
}

function callPathPattern(context, call, depth) {
  const callee = unwrap(call.callee);
  const name = callee.type === "Identifier" ? callee.name : propertyName(callee);
  if (name === "cwd" && referencePath(callee) === "process.cwd") return context.root;
  if (name === "dirname")
    return directoryPattern(pathPattern(context, call.arguments[0], depth + 1).replace(/\/$/u, ""));
  if (
    ["fileURLToPath", "normalize", "pathToFileURL", "realpathSync", "String"].includes(name ?? "")
  ) {
    return pathPattern(context, call.arguments[0], depth + 1);
  }
  if (name === "join" || name === "resolve") {
    return joinPatterns(
      call.arguments.map((argument) => pathPattern(context, argument, depth + 1)),
    );
  }
  return "*";
}

function isImplementationSourcePath(context, pattern) {
  const path =
    pattern.startsWith("/") || pattern.startsWith("*")
      ? pattern
      : joinPatterns([context.root, pattern]);
  if (!path.startsWith("/")) return false;
  const name = posix.basename(path);
  const location = posix
    .relative(context.root, path)
    .split("/")
    .filter((segment) => segment !== "..")
    .join("/");
  return (
    IMPLEMENTATION_SOURCE.test(name) &&
    !name.includes("*") &&
    !DECLARATION_SOURCE.test(name) &&
    !TEST_SOURCE.test(name) &&
    !GENERATED_SOURCE_NAME.test(name) &&
    !EXEMPT_SOURCE_SEGMENT.test(location)
  );
}

function isSourceRead(context, node) {
  if (node.type !== "CallExpression" || node.arguments.length === 0) return false;
  const callee = unwrap(node.callee);
  const name = callee.type === "Identifier" ? callee.name : propertyName(callee);
  if (name === null) return false;
  const known =
    callee.type === "Identifier" ? context.readFunctions.has(name) : READ_FUNCTIONS.has(name);
  return known && isImplementationSourcePath(context, pathPattern(context, node.arguments[0]));
}

function isTaintedIdentifier(context, identifier) {
  const declaration = resolveDeclaration(context, identifier.name, identifier.start);
  return declaration !== null && context.tainted.has(declaration);
}

function markSourceDeclarations(context) {
  for (const node of context.nodes) {
    if (node.type !== "VariableDeclarator" || node.init === null || node.id.type !== "Identifier")
      continue;
    const reads = subtree(node.init).some(
      (inner) =>
        isSourceRead(context, inner) ||
        (inner.type === "Identifier" &&
          isReference(context, inner) &&
          isTaintedIdentifier(context, inner)),
    );
    if (!reads) continue;
    const declaration = resolveDeclaration(context, node.id.name, node.id.start);
    if (declaration !== null) context.tainted.add(declaration);
  }
}

function isSourceText(context, node) {
  const current = unwrapAwait(node);
  if (!isNode(current)) return false;
  if (current.type === "Identifier") return isTaintedIdentifier(context, current);
  if (current.type !== "CallExpression") return false;
  if (isSourceRead(context, current)) return true;
  const callee = unwrap(current.callee);
  if (callee.type === "Identifier" && callee.name === "String") {
    return isSourceText(context, current.arguments[0]);
  }
  return TEXT_DERIVATIONS.has(propertyName(callee)) && isSourceText(context, callee.object);
}

function probesSourceText(context, node) {
  if (!isNode(node)) return false;
  return subtree(node).some((inner) => {
    if (inner.type !== "CallExpression") return false;
    const callee = unwrap(inner.callee);
    const method = propertyName(callee);
    if (TEXT_PROBES.has(method)) return isSourceText(context, callee.object);
    return PATTERN_PROBES.has(method) && isSourceText(context, inner.arguments[0]);
  });
}

function sourceSpellingRule(context, calls, report) {
  markSourceDeclarations(context);
  for (const { node, assertion } of calls) {
    let inspects = false;
    if (assertion.kind === "expect") {
      inspects =
        (TEXT_MATCHERS.has(assertion.matcher) && isSourceText(context, assertion.actual)) ||
        [assertion.actual, ...assertion.args].some((argument) =>
          probesSourceText(context, argument),
        );
    } else if (assertion.kind === "assert") {
      inspects =
        (TEXT_ASSERTIONS.has(assertion.method) && isSourceText(context, assertion.args[0])) ||
        assertion.args.some((argument) => probesSourceText(context, argument));
    }
    if (inspects) {
      report(
        "source-spelling-assertion",
        node,
        "assertion inspects implementation source text; exercise the behavior instead",
      );
    }
  }
}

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

function vacuousCollectionRule(context, calls, report) {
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

function lineStarts(source) {
  const starts = [0];
  for (let index = 0; index < source.length; index += 1) {
    if (source.charCodeAt(index) === 10) starts.push(index + 1);
  }
  return starts;
}

function positionOf(starts, offset) {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (starts[middle] <= offset) low = middle;
    else high = middle - 1;
  }
  return { line: low + 1, column: offset - starts[low] + 1 };
}

function readAllowComments(source, comments, starts) {
  const fileRules = new Set();
  const lineRules = new Map();
  const invalid = [];
  for (const comment of comments) {
    const match = ALLOW_COMMENT.exec(comment.value);
    if (match === null) continue;
    const { scope, rule, rest } = match.groups;
    const reason = ALLOW_REASON.test(rest) ? rest : undefined;
    const { line, column } = positionOf(starts, comment.start);
    if (!RULE_IDS.has(rule) || reason === undefined) {
      invalid.push({ line, column, rule });
      continue;
    }
    if (scope === "-file") {
      fileRules.add(rule);
      continue;
    }
    const endLine = positionOf(starts, comment.end).line;
    const standalone = source.slice(starts[line - 1], comment.start).trim().length === 0;
    const targets = standalone ? [line, endLine + 1] : [line];
    for (const target of targets) {
      const rules = lineRules.get(target) ?? new Set();
      rules.add(rule);
      lineRules.set(target, rules);
    }
  }
  return { fileRules, lineRules, invalid };
}

function toPosix(path) {
  const absolute = resolve(path).replaceAll("\\", "/");
  return absolute.startsWith("/") ? absolute : `/${absolute}`;
}

export function lintTestSource(filename, source, { root = process.cwd() } = {}) {
  const { program, comments, errors } = parseSync(filename, source, { preserveParens: false });
  if (errors.length > 0) {
    return {
      diagnostics: [],
      parseErrors: errors.map((error) => error.message),
      allowed: () => false,
    };
  }
  const starts = lineStarts(source);
  const allow = readAllowComments(source, comments, starts);
  const diagnostics = allow.invalid.map(({ line, column, rule }) => ({
    rule: "invalid-allow-comment",
    line,
    column,
    message: RULE_IDS.has(rule)
      ? `allow comment for \`${rule}\` needs a reason after \`:\``
      : `allow comment names unknown rule \`${rule}\``,
  }));
  const context = createContext(program, toPosix(filename), toPosix(root));
  const calls = assertionCalls(context);
  const seen = new Set();
  const allowed = (rule, line) =>
    allow.fileRules.has(rule) || allow.lineRules.get(line)?.has(rule) === true;
  const report = (rule, node, message) => {
    const { line, column } = positionOf(starts, node.start);
    if (allowed(rule, line)) return;
    const identity = `${rule}:${line}:${column}`;
    if (seen.has(identity)) return;
    seen.add(identity);
    diagnostics.push({ rule, line, column, message });
  };
  constantAssertionRule(calls, report);
  weakPresenceRule(calls, report);
  sourceSpellingRule(context, calls, report);
  vacuousCollectionRule(context, calls, report);
  diagnostics.sort((left, right) => left.line - right.line || left.column - right.column);
  return { diagnostics, parseErrors: [], allowed };
}
