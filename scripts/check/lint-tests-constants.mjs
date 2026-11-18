import nodeAssert from "node:assert";
import {
  THROWING_QUERY,
  UNKNOWN,
  SELF_MATCHERS,
  SELF_ASSERTIONS,
  CONSTANT_ASSERTIONS,
  isNode,
} from "./lint-tests-vocabulary.mjs";
import { unwrap, unwrapAwait, propertyName, referencePath } from "./lint-tests-ast.mjs";

export function constantValue(node) {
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

export function weakPresenceRule(calls, report) {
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

export function constantAssertionRule(calls, report) {
  for (const call of calls) {
    const message = constantAssertionMessage(call.assertion);
    if (message !== null) {
      report("constant-assertion", call.node, `${message}; assert an observed value instead`);
    }
  }
}
