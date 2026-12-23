import { parseSync } from "oxc-parser";
import { resolve } from "node:path";
import { RULE_IDS, ALLOW_COMMENT, ALLOW_REASON } from "./lint-tests-vocabulary.mjs";
import { createContext, assertionCalls } from "./lint-tests-context.mjs";
import { weakPresenceRule, constantAssertionRule } from "./lint-tests-constants.mjs";
import { sourceSpellingRule } from "./lint-tests-source-rule.mjs";
import { vacuousCollectionRule } from "./lint-tests-vacuous-rule.mjs";
import { realSleepRule, timeoutOverrideRule, wallClockRule } from "./lint-tests-timing-rule.mjs";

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
  realSleepRule(program, context, report);
  timeoutOverrideRule(context, report);
  wallClockRule(context, calls, report);
  diagnostics.sort((left, right) => left.line - right.line || left.column - right.column);
  return { diagnostics, parseErrors: [], allowed };
}
