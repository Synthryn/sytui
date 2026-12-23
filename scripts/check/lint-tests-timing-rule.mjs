import { FUNCTIONS } from "./lint-tests-vocabulary.mjs";
import { unwrap, unwrapAwait, propertyName, referencePath } from "./lint-tests-ast.mjs";
import { subtree, resolveDeclaration } from "./lint-tests-context.mjs";

const TIMER_MODULES = new Set(["node:timers/promises", "timers/promises"]);
const SLEEP_HELPER = /^(?:sleep|delay|wait|pause)$/u;
const RUNNER_NAMES = new Set([
  "describe",
  "suite",
  "beforeEach",
  "beforeAll",
  "afterEach",
  "afterAll",
  "before",
  "after",
]);
const CONSTANT_NAME = /^[A-Z][A-Z0-9_]*$/u;

function isZero(node) {
  if (node === undefined) return true;
  const current = unwrap(node);
  return current.type === "Literal" && current.value === 0;
}

function isGlobalTimer(callee) {
  const path = referencePath(callee);
  return path === "setTimeout" || path === "globalThis.setTimeout";
}

// The delay of `new Promise((resolve) => setTimeout(resolve, delay))`: a promise whose only work is
// to let time pass. Executors that also listen for an event are deadlines, not sleeps.
function sleepDelay(node) {
  if (node.type !== "NewExpression" || referencePath(node.callee) !== "Promise") return null;
  const executor = node.arguments[0] && unwrap(node.arguments[0]);
  if (!executor || !FUNCTIONS.has(executor.type)) return null;
  const resolve = executor.params[0];
  if (resolve?.type !== "Identifier") return null;
  let body = executor.body;
  if (body.type === "BlockStatement") {
    if (body.body.length !== 1) return null;
    const [statement] = body.body;
    body = statement.type === "ExpressionStatement" ? statement.expression : statement.argument;
  }
  const call = body && unwrap(body);
  if (call?.type !== "CallExpression" || !isGlobalTimer(call.callee)) return null;
  const [callback, delay] = call.arguments;
  if (callback === undefined || isZero(delay)) return null;
  let done = unwrap(callback);
  if (FUNCTIONS.has(done.type)) {
    done = done.body.type === "BlockStatement" ? done.body.body[0]?.expression : done.body;
    done = done && unwrap(done);
    if (done?.type !== "CallExpression") return null;
    done = unwrap(done.callee);
  }
  return done.type === "Identifier" && done.name === resolve.name ? delay : null;
}

// Name and delay parameter index when the sleep only forwards an enclosing function's argument.
function helperOf(context, node, delay) {
  const name = unwrap(delay);
  if (name.type !== "Identifier") return null;
  let current = context.parents.get(node);
  while (current !== undefined && !FUNCTIONS.has(current.type))
    current = context.parents.get(current);
  while (current !== undefined) {
    const index = current.params.findIndex(
      (parameter) => (parameter.left ?? parameter).name === name.name,
    );
    if (index !== -1) {
      const parent = context.parents.get(current);
      const id = current.id ?? (parent?.type === "VariableDeclarator" ? parent.id : null);
      return id?.type === "Identifier" ? { name: id.name, index } : null;
    }
    current = context.parents.get(current);
    while (current !== undefined && !FUNCTIONS.has(current.type))
      current = context.parents.get(current);
  }
  return null;
}

function usesFakeTimers(context) {
  return context.nodes.some((node) => {
    if (node.type !== "CallExpression" || node.callee.type !== "MemberExpression") return false;
    const name = propertyName(node.callee);
    if (name === "useFakeTimers") return true;
    return name === "enable" && referencePath(node.callee.object)?.endsWith("mock.timers") === true;
  });
}

function timerImports(program) {
  const timeouts = new Set();
  const schedulers = new Set();
  const imported = new Set();
  for (const statement of program.body) {
    if (statement.type !== "ImportDeclaration") continue;
    for (const specifier of statement.specifiers) {
      const local = specifier.local.name;
      if (!TIMER_MODULES.has(statement.source.value)) imported.add(local);
      else if (specifier.imported?.name === "setTimeout") timeouts.add(local);
      else if (specifier.imported?.name === "scheduler") schedulers.add(local);
    }
  }
  return { timeouts, schedulers, imported };
}

export function realSleepRule(program, context, report) {
  if (usesFakeTimers(context)) return;
  const message = "a real timer is a guess about speed; wait on the event or state instead";
  const { timeouts, schedulers, imported } = timerImports(program);
  const helpers = new Map();
  for (const node of context.nodes) {
    const delay = sleepDelay(node);
    if (delay === null) continue;
    const helper = helperOf(context, node, delay);
    if (helper === null) report("no-real-sleep", node, message);
    else helpers.set(helper.name, helper.index);
  }
  for (const node of context.nodes) {
    if (node.type !== "CallExpression") continue;
    const callee = unwrap(node.callee);
    let delay;
    if (callee.type === "Identifier") {
      const { name } = callee;
      if (timeouts.has(name)) delay = node.arguments[0];
      else if (helpers.has(name)) delay = node.arguments[helpers.get(name)];
      else if (SLEEP_HELPER.test(name) && imported.has(name)) {
        const argument = node.arguments[0];
        if (argument?.type === "Literal" && typeof argument.value === "number") delay = argument;
      }
    } else if (
      callee.type === "MemberExpression" &&
      propertyName(callee) === "wait" &&
      schedulers.has(referencePath(callee.object))
    ) {
      delay = node.arguments[0];
    }
    if (!isZero(delay)) report("no-real-sleep", node, message);
  }
}

// The identifier a runner call hangs off: `it`, `it.skip`, `it.each(rows)`, `test.runIf(x)`.
function runnerRoot(context, node, depth = 0) {
  let current = unwrap(node);
  while (current.type === "MemberExpression" || current.type === "CallExpression") {
    current = unwrap(current.type === "CallExpression" ? current.callee : current.object);
  }
  if (current.type !== "Identifier") return false;
  if (context.testNames.has(current.name) || RUNNER_NAMES.has(current.name)) return true;
  const init = resolveDeclaration(context, current.name, current.start)?.init;
  if (!init || depth > 3) return false;
  const value = unwrap(init);
  const options =
    value.type === "ConditionalExpression" ? [value.consequent, value.alternate] : [value];
  return options.some(
    (option) => !FUNCTIONS.has(option.type) && runnerRoot(context, option, depth + 1),
  );
}

function objectWith(context, node, keys) {
  let current = unwrap(node);
  if (current.type === "Identifier") {
    const init = resolveDeclaration(context, current.name, current.start)?.init;
    if (!init) return false;
    current = unwrap(init);
  }
  if (current.type === "CallExpression" && referencePath(current.callee) === "Object.freeze")
    current = current.arguments[0];
  return (
    current.type === "ObjectExpression" &&
    current.properties.some(
      (property) => property.type === "Property" && keys.includes(property.key.name),
    )
  );
}

export function timeoutOverrideRule(context, report) {
  const message = "the runner's default limit is the contract; split the test or fix how it waits";
  for (const node of context.nodes) {
    if (node.type !== "CallExpression") continue;
    const callee = unwrap(node.callee);
    const path = referencePath(callee);
    if (path === "vi.setConfig") {
      const [config] = node.arguments;
      if (config && objectWith(context, config, ["testTimeout", "hookTimeout"]))
        report("no-timeout-override", node, message);
    } else if (path === "this.timeout" && node.arguments.length > 0) {
      report("no-timeout-override", node, message);
    } else if (runnerRoot(context, callee)) {
      const body = node.arguments.findIndex((argument) => FUNCTIONS.has(unwrap(argument).type));
      for (const [index, argument] of node.arguments.entries()) {
        if (FUNCTIONS.has(unwrap(argument).type)) continue;
        const trailing = body !== -1 && index > body;
        if (trailing || objectWith(context, argument, ["timeout"]))
          report("no-timeout-override", argument, message);
      }
    }
  }
}

function isClockRead(node) {
  if (node.type !== "CallExpression") return false;
  const path = referencePath(node.callee);
  return (
    path === "Date.now" ||
    path === "performance.now" ||
    path === "process.hrtime" ||
    path === "process.hrtime.bigint" ||
    path === "hrtime.bigint"
  );
}

function declarationOf(context, identifier) {
  return resolveDeclaration(context, identifier.name, identifier.start);
}

function mentions(context, node, set) {
  return subtree(node).some(
    (child) => child.type === "Identifier" && set.has(declarationOf(context, child)),
  );
}

// Declarations bound to a clock reading, and declarations holding a span between two readings.
function timeValues(context) {
  // Readings are kept by declaration, or by dotted path for a field such as `run.headerAt`.
  const readings = new Set();
  const spans = new Set();
  const isReading = (node) => {
    const current = unwrapAwait(node);
    return (
      isClockRead(current) ||
      (current.type === "Identifier" && readings.has(declarationOf(context, current))) ||
      (current.type === "MemberExpression" && readings.has(referencePath(current)))
    );
  };
  const isFixed = (node) => {
    const current = unwrap(node);
    return (
      current.type === "Literal" ||
      (current.type === "Identifier" && CONSTANT_NAME.test(current.name)) ||
      (current.type === "BinaryExpression" && isFixed(current.left) && isFixed(current.right))
    );
  };
  const isSpan = (node) =>
    subtree(node).some((child) => {
      if (child.type === "BinaryExpression" && child.operator === "-") {
        return (
          (isReading(child.left) && !isFixed(child.right)) ||
          (isReading(child.right) && !isFixed(child.left))
        );
      }
      if (child.type === "CallExpression" && referencePath(child.callee) === "process.hrtime")
        return child.arguments.length > 0;
      return child.type === "Identifier" && spans.has(declarationOf(context, child));
    });

  const bindings = [];
  for (const node of context.nodes) {
    let target;
    let value;
    if (node.type === "VariableDeclarator") [target, value] = [node.id, node.init];
    else if (node.type === "AssignmentExpression") [target, value] = [node.left, node.right];
    else if (node.type === "CallExpression" && propertyName(unwrap(node.callee)) === "push") {
      [target, value] = [unwrap(node.callee).object, node.arguments[0]];
    }
    if (!value) continue;
    const declaration =
      target?.type === "Identifier"
        ? declarationOf(context, target)
        : target?.type === "MemberExpression"
          ? referencePath(target)
          : null;
    if (declaration !== null) bindings.push({ declaration, value });
  }
  let size = -1;
  while (size !== readings.size + spans.size) {
    size = readings.size + spans.size;
    for (const { declaration, value } of bindings) {
      if (isReading(value)) readings.add(declaration);
      else if (isSpan(value)) spans.add(declaration);
    }
  }
  return { spans, isSpan };
}

export function wallClockRule(context, calls, report) {
  if (usesFakeTimers(context) || !context.nodes.some(isClockRead)) return;
  const { spans, isSpan } = timeValues(context);
  for (const { node, assertion } of calls) {
    if (assertion.kind === "plan") continue;
    const operands = assertion.kind === "expect" ? [assertion.actual] : assertion.args;
    const timed = operands.some(
      (operand) =>
        operand &&
        !FUNCTIONS.has(operand.type) &&
        (isSpan(operand) || mentions(context, operand, spans)),
    );
    if (timed) {
      report(
        "no-wall-clock-assertion",
        node,
        "elapsed real time varies with load; inject the clock or assert the ordering",
      );
    }
  }
}
