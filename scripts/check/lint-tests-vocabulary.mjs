export const RULE_IDS = new Set([
  "constant-assertion",
  "no-real-sleep",
  "no-self-compare",
  "no-timeout-override",
  "no-wall-clock-assertion",
  "source-spelling-assertion",
  "vacuous-collection-assertion",
  "weak-presence-assertion",
]);

export const ASSERTION_HELPER_PATTERN = /^(?:expect|assert)[A-Z0-9_]/u;

export const ALLOW_COMMENT = /^\s*lint-tests-allow(?<scope>-file)?\s+(?<rule>[^:\s]+)(?<rest>.*)$/u;
export const ALLOW_REASON = /^\s*:\s*\S/u;
export const ASSERT_MODULES = new Set([
  "node:assert",
  "node:assert/strict",
  "assert",
  "assert/strict",
]);
export const TEST_MODULES = new Set(["vitest", "node:test", "@jest/globals"]);
export const FS_MODULES = new Set(["node:fs", "fs", "node:fs/promises", "fs/promises"]);
export const READ_FUNCTIONS = new Set(["readFileSync", "readFile"]);
export const WRAPPERS = new Set([
  "ChainExpression",
  "ParenthesizedExpression",
  "TSAsExpression",
  "TSNonNullExpression",
  "TSSatisfiesExpression",
  "TSTypeAssertion",
]);
export const FUNCTIONS = new Set([
  "ArrowFunctionExpression",
  "FunctionDeclaration",
  "FunctionExpression",
]);
export const SCOPES = new Set([
  "BlockStatement",
  "ForInStatement",
  "ForOfStatement",
  "ForStatement",
  "Program",
  "StaticBlock",
  ...FUNCTIONS,
]);
export const EXPECT_MODIFIERS = new Set(["not", "resolves", "rejects"]);
export const THROWING_QUERY = /^(?:get|getAll|find|findAll)By[A-Z]/u;
export const ITERATION_CALLBACKS = new Set([
  "forEach",
  "map",
  "flatMap",
  "every",
  "some",
  "filter",
]);

export const UNKNOWN = Symbol("unknown");
export const NON_EMPTY = Symbol("non-empty");

// Implementation sources: script/runtime languages read as text. Declaration
// files are public type surface, not implementation spelling.
export const IMPLEMENTATION_SOURCE = /\.(?:[cm]?[jt]sx?|rs|py|go)$/u;
export const DECLARATION_SOURCE = /\.d\.[cm]?ts$/u;
export const TEST_SOURCE = /\.(?:test|spec)(?:-d)?\.[^./]+$/u;
// Generated output, compiler/serializer artifacts, canonical spec manifests,
// fixtures, and test helpers are contracts whose exact text is under test.
export const EXEMPT_SOURCE_SEGMENT =
  /(?:^|\/)(?:dist|spec|fixtures|__fixtures__|generated|vendor|test|tests|__tests__)(?:\/|$)/u;
export const GENERATED_SOURCE_NAME = /(?:^|[./-])generated(?:[./-]|$)/u;

export const TEXT_DERIVATIONS = new Set([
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
export const TEXT_PROBES = new Set([
  "endsWith",
  "includes",
  "indexOf",
  "lastIndexOf",
  "match",
  "matchAll",
  "search",
  "startsWith",
]);
export const PATTERN_PROBES = new Set(["exec", "test"]);
export const TEXT_MATCHERS = new Set(["toContain", "toMatch"]);
export const TEXT_ASSERTIONS = new Set(["match", "doesNotMatch"]);

export const SELF_MATCHERS = new Set(["toBe", "toEqual", "toStrictEqual", "toMatchObject"]);
export const SELF_ASSERTIONS = new Set([
  "deepEqual",
  "deepStrictEqual",
  "equal",
  "partialDeepStrictEqual",
  "strictEqual",
]);
export const CONSTANT_ASSERTIONS = new Set([
  ...SELF_ASSERTIONS,
  "doesNotMatch",
  "match",
  "notDeepEqual",
  "notDeepStrictEqual",
  "notEqual",
  "notStrictEqual",
  "ok",
]);
export const WEAK_MATCHERS = new Set([
  "toBeDefined",
  "toBeFalsy",
  "toBeInstanceOf",
  "toBeNull",
  "toBeTruthy",
  "toBeTypeOf",
  "toBeUndefined",
]);

export function isNode(value) {
  return typeof value === "object" && value !== null && typeof value.type === "string";
}
