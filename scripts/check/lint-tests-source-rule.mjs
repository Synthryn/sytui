import { posix } from "node:path";
import {
  READ_FUNCTIONS,
  IMPLEMENTATION_SOURCE,
  DECLARATION_SOURCE,
  TEST_SOURCE,
  EXEMPT_SOURCE_SEGMENT,
  GENERATED_SOURCE_NAME,
  TEXT_DERIVATIONS,
  TEXT_PROBES,
  PATTERN_PROBES,
  TEXT_MATCHERS,
  TEXT_ASSERTIONS,
  isNode,
} from "./lint-tests-vocabulary.mjs";
import { unwrap, unwrapAwait, propertyName, referencePath } from "./lint-tests-ast.mjs";
import { subtree, resolveDeclaration, isReference } from "./lint-tests-context.mjs";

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

export function sourceSpellingRule(context, calls, report) {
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
