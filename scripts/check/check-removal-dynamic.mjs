/** Bounded syntax-aware loader discovery for the removal inventory. */
import {
  legacyModuleReferencePatterns,
  moduleReferencePatterns,
} from "./check-removal-patterns.mjs";
import { scanLoaderCandidates } from "./check-removal-dynamic-scan.mjs";

const MAX_DYNAMIC_LOADER_ARGUMENT_LENGTH = 4_096;
const MAX_DYNAMIC_EXPRESSION_DEPTH = 16;
const MAX_DYNAMIC_EXPRESSION_OPERATIONS = 16_384;
const UNKNOWN_BINDING = Symbol("unknown dynamic loader binding");

function isIdentifierStart(value) {
  if (value === undefined) return false;
  const code = value.charCodeAt(0);
  return (
    (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || value === "_" || value === "$"
  );
}

function isIdentifierPart(value) {
  return isIdentifierStart(value) || (value !== undefined && value >= "0" && value <= "9");
}

function isWhitespace(value) {
  return value !== undefined && /\s/u.test(value);
}

function readIdentifierEscape(text, start, limit) {
  if (text[start] !== "\\" || text[start + 1] !== "u") return null;
  let position = start + 2;
  let codePoint = 0;
  if (text[position] === "{") {
    position += 1;
    let digits = 0;
    while (position < limit && text[position] !== "}") {
      const digit = hexDigit(text[position]);
      if (digit < 0 || digits >= 6) return null;
      codePoint = codePoint * 16 + digit;
      digits += 1;
      position += 1;
    }
    if (text[position] !== "}" || digits === 0 || codePoint > 0x10ffff) return null;
    position += 1;
  } else {
    for (let offset = 0; offset < 4; offset += 1) {
      const digit = hexDigit(text[position + offset]);
      if (digit < 0) return null;
      codePoint = codePoint * 16 + digit;
    }
    position += 4;
  }
  const value = String.fromCodePoint(codePoint);
  return { value, end: position };
}

function readIdentifier(text, start, limit = text.length) {
  let position = start;
  let name = "";
  const first = text[position] === "\\" ? readIdentifierEscape(text, position, limit) : null;
  if (first !== null) {
    if (!isIdentifierStart(first.value)) return null;
    name += first.value;
    position = first.end;
  } else {
    if (!isIdentifierStart(text[position])) return null;
    name += text[position];
    position += 1;
  }
  while (position < limit) {
    const escaped = text[position] === "\\" ? readIdentifierEscape(text, position, limit) : null;
    if (escaped !== null) {
      if (!isIdentifierPart(escaped.value)) break;
      name += escaped.value;
      position = escaped.end;
      continue;
    }
    if (!isIdentifierPart(text[position])) break;
    name += text[position];
    position += 1;
  }
  return { name, end: position };
}

function skipComment(text, start, limit = text.length) {
  if (text[start] !== "/") return start;
  if (text[start + 1] === "/") {
    let end = start + 2;
    while (end < limit && text[end] !== "\n" && text[end] !== "\r") end += 1;
    return end;
  }
  if (text[start + 1] !== "*") return start;
  let end = start + 2;
  while (end + 1 < limit) {
    if (text[end] === "*" && text[end + 1] === "/") return end + 2;
    end += 1;
  }
  return -1;
}

function skipQuotedLiteral(text, start, limit = text.length) {
  const quote = text[start];
  let end = start + 1;
  while (end < limit) {
    const character = text[end];
    if (character === "\\") {
      end += 1;
      if (end >= limit) return -1;
      if (text[end] === "\r" && text[end + 1] === "\n") end += 1;
      end += 1;
      continue;
    }
    if (character === quote) return end + 1;
    if (character === "\n" || character === "\r") return -1;
    end += 1;
  }
  return -1;
}

const REGEX_AFTER_KEYWORDS = new Set([
  "await",
  "case",
  "delete",
  "do",
  "else",
  "in",
  "instanceof",
  "of",
  "return",
  "throw",
  "typeof",
  "void",
  "while",
  "with",
  "yield",
]);

function canStartRegex(lastToken) {
  if (lastToken === null) return true;
  if (lastToken.regexAfter === true) return true;
  if (lastToken.kind === "identifier") return REGEX_AFTER_KEYWORDS.has(lastToken.value);
  if (lastToken.kind === "literal") return false;
  if (["++", "--"].includes(lastToken.value)) return false;
  return !["}", ")", "]"].includes(lastToken.value);
}

function skipRegexLiteral(text, start, limit = text.length) {
  let position = start + 1;
  let inClass = false;
  while (position < limit) {
    const character = text[position];
    if (character === "\\") {
      position += 2;
      continue;
    }
    if (character === "\n" || character === "\r") return -1;
    if (character === "[") {
      inClass = true;
    } else if (character === "]") {
      inClass = false;
    } else if (character === "/" && !inClass) {
      position += 1;
      while (position < limit && isIdentifierPart(text[position])) position += 1;
      return position;
    }
    position += 1;
  }
  return -1;
}

function skipNumberLiteral(text, start, limit = text.length) {
  let position = start;
  while (position < limit && /[0-9A-Za-z._]/u.test(text[position])) position += 1;
  return position;
}

function tokenAfterLiteral(value) {
  return { kind: "literal", value };
}

function tokenAfterIdentifier(value) {
  return { kind: "identifier", value };
}

function tokenAfterPunctuation(value, regexAfter = false) {
  return { kind: "punctuation", value, regexAfter };
}

function findBracedExpressionEnd(text, start, limit, depth) {
  if (depth > MAX_DYNAMIC_EXPRESSION_DEPTH) return -1;
  let braces = 0;
  let position = start;
  let lastToken = null;
  while (position < limit) {
    const character = text[position];
    if (character === '"' || character === "'") {
      const end = skipQuotedLiteral(text, position, limit);
      if (end < 0) return -1;
      position = end;
      lastToken = tokenAfterLiteral(character);
      continue;
    }
    if (character === "`") {
      const end = skipTemplateLiteral(text, position, limit, depth + 1);
      if (end < 0) return -1;
      position = end;
      lastToken = tokenAfterLiteral(character);
      continue;
    }
    if (character === "/" && (text[position + 1] === "/" || text[position + 1] === "*")) {
      const end = skipComment(text, position, limit);
      if (end < 0) return -1;
      position = end;
      continue;
    }
    if (character === "/" && canStartRegex(lastToken)) {
      const end = skipRegexLiteral(text, position, limit);
      if (end < 0) return -1;
      position = end;
      lastToken = tokenAfterLiteral("/");
      continue;
    }
    if (/[0-9]/u.test(character)) {
      position = skipNumberLiteral(text, position, limit);
      lastToken = tokenAfterLiteral("number");
      continue;
    }
    if (character === "{") {
      braces += 1;
      lastToken = tokenAfterPunctuation(character);
    } else if (character === "}") {
      if (braces === 0) return position;
      braces -= 1;
      lastToken = tokenAfterPunctuation(character);
    } else {
      const identifier = readIdentifier(text, position, limit);
      if (identifier !== null) {
        position = identifier.end;
        lastToken = tokenAfterIdentifier(identifier.name);
        continue;
      }
      if (!isWhitespace(character)) lastToken = tokenAfterPunctuation(character);
    }
    position += 1;
  }
  return -1;
}

function skipTemplateLiteral(text, start, limit = text.length, depth = 0) {
  if (depth > MAX_DYNAMIC_EXPRESSION_DEPTH) return -1;
  let position = start + 1;
  while (position < limit) {
    const character = text[position];
    if (character === "\\") {
      position += 1;
      if (position >= limit) return -1;
      if (text[position] === "\r" && text[position + 1] === "\n") position += 1;
      position += 1;
      continue;
    }
    if (character === "`") return position + 1;
    if (character === "$" && text[position + 1] === "{") {
      const end = findBracedExpressionEnd(text, position + 2, limit, depth + 1);
      if (end < 0) return -1;
      position = end + 1;
      continue;
    }
    position += 1;
  }
  return -1;
}

function skipTrivia(text, start, limit = text.length) {
  let position = start;
  while (position < limit) {
    if (isWhitespace(text[position])) {
      position += 1;
      continue;
    }
    if (text[position] !== "/" || (text[position + 1] !== "/" && text[position + 1] !== "*")) {
      break;
    }
    const end = skipComment(text, position, limit);
    if (end < 0) return limit;
    position = end;
  }
  return position;
}

function bindingValue(scope, name) {
  for (let current = scope; current !== null; current = current.parent) {
    if (current.bindings.has(name)) return current.bindings.get(name);
    if (current.hoisted?.has(name)) return UNKNOWN_BINDING;
  }
  return undefined;
}

function callArgumentBounds(text, openParenthesis) {
  const argumentStart = skipTrivia(text, openParenthesis + 1);
  if (argumentStart >= text.length || text[argumentStart] === ")") {
    return { argumentStart, argumentEnd: argumentStart, complete: true, oversized: false };
  }
  const scanLimit = Math.min(text.length, argumentStart + MAX_DYNAMIC_LOADER_ARGUMENT_LENGTH + 1);
  const delimiters = [];
  let position = argumentStart;
  let lastToken = null;
  while (position < scanLimit) {
    const character = text[position];
    if (character === '"' || character === "'") {
      const end = skipQuotedLiteral(text, position, scanLimit);
      if (end < 0) {
        return {
          argumentStart,
          argumentEnd: scanLimit,
          complete: false,
          oversized: scanLimit < text.length,
        };
      }
      position = end;
      lastToken = tokenAfterLiteral(character);
      continue;
    }
    if (character === "`") {
      const end = skipTemplateLiteral(text, position, scanLimit);
      if (end < 0) {
        return {
          argumentStart,
          argumentEnd: scanLimit,
          complete: false,
          oversized: scanLimit < text.length,
        };
      }
      position = end;
      lastToken = tokenAfterLiteral(character);
      continue;
    }
    if (character === "/" && (text[position + 1] === "/" || text[position + 1] === "*")) {
      const end = skipComment(text, position, scanLimit);
      if (end < 0) {
        return {
          argumentStart,
          argumentEnd: scanLimit,
          complete: false,
          oversized: scanLimit < text.length,
        };
      }
      position = end;
      continue;
    }
    if (character === "/" && canStartRegex(lastToken)) {
      const end = skipRegexLiteral(text, position, scanLimit);
      if (end < 0) {
        return {
          argumentStart,
          argumentEnd: scanLimit,
          complete: false,
          oversized: scanLimit < text.length,
        };
      }
      position = end;
      lastToken = tokenAfterLiteral("/");
      continue;
    }
    if (/[0-9]/u.test(character)) {
      position = skipNumberLiteral(text, position, scanLimit);
      lastToken = tokenAfterLiteral("number");
      continue;
    }
    if (character === "(" || character === "[" || character === "{") {
      delimiters.push(character);
      if (delimiters.length > MAX_DYNAMIC_EXPRESSION_DEPTH) {
        return {
          argumentStart,
          argumentEnd: scanLimit,
          complete: false,
          oversized: true,
        };
      }
      lastToken = tokenAfterPunctuation(character);
    } else if (character === ")") {
      if (delimiters.length === 0) {
        return {
          argumentStart,
          argumentEnd: position,
          complete: true,
          oversized: position - argumentStart > MAX_DYNAMIC_LOADER_ARGUMENT_LENGTH,
        };
      }
      if (delimiters.at(-1) !== "(")
        return { argumentStart, argumentEnd: position, complete: false, oversized: false };
      delimiters.pop();
      lastToken = tokenAfterPunctuation(character);
    } else if (character === "]" || character === "}") {
      const expected = character === "]" ? "[" : "{";
      if (delimiters.at(-1) !== expected) {
        return { argumentStart, argumentEnd: position, complete: false, oversized: false };
      }
      delimiters.pop();
      lastToken = tokenAfterPunctuation(character);
    } else if (character === "," && delimiters.length === 0) {
      return {
        argumentStart,
        argumentEnd: position,
        complete: true,
        oversized: position - argumentStart > MAX_DYNAMIC_LOADER_ARGUMENT_LENGTH,
      };
    } else if (!isWhitespace(character)) {
      const identifier = readIdentifier(text, position, scanLimit);
      if (identifier !== null) {
        position = identifier.end;
        lastToken = tokenAfterIdentifier(identifier.name);
        continue;
      }
      lastToken = tokenAfterPunctuation(character);
    }
    position += 1;
  }
  return {
    argumentStart,
    argumentEnd: scanLimit,
    complete: false,
    oversized: scanLimit < text.length,
  };
}

function hexDigit(value) {
  if (value === undefined) return -1;
  const code = value.charCodeAt(0);
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 65 && code <= 70) return code - 55;
  if (code >= 97 && code <= 102) return code - 87;
  return -1;
}

function simpleEscape(value) {
  switch (value) {
    case "b":
      return "\b";
    case "f":
      return "\f";
    case "n":
      return "\n";
    case "r":
      return "\r";
    case "t":
      return "\t";
    case "v":
      return "\v";
    case "0":
      return "\0";
    case "\\":
      return "\\";
    case "'":
      return "'";
    case '"':
      return '"';
    case "`":
      return "`";
    default:
      return null;
  }
}

function readEscapeSequence(text, slash, limit) {
  let position = slash + 1;
  if (position >= limit) return null;
  const escaped = text[position];
  const simple = simpleEscape(escaped);
  if (simple !== null) return { value: simple, end: position + 1 };
  if (escaped === "\n") return { value: "", end: position + 1 };
  if (escaped === "\r") {
    return { value: "", end: position + (text[position + 1] === "\n" ? 2 : 1) };
  }
  if (escaped === "x") {
    const first = hexDigit(text[position + 1]);
    const second = hexDigit(text[position + 2]);
    return first < 0 || second < 0
      ? null
      : { value: String.fromCharCode(first * 16 + second), end: position + 3 };
  }
  if (escaped !== "u") return null;
  let codePoint = 0;
  if (text[position + 1] === "{") {
    let end = position + 2;
    while (end < limit && text[end] !== "}") {
      const digit = hexDigit(text[end]);
      if (digit < 0 || end - (position + 2) >= 6) return null;
      codePoint = codePoint * 16 + digit;
      end += 1;
    }
    if (text[end] !== "}" || end === position + 2 || codePoint > 0x10ffff) return null;
    return { value: String.fromCodePoint(codePoint), end: end + 1 };
  }
  for (let offset = 1; offset <= 4; offset += 1) {
    const digit = hexDigit(text[position + offset]);
    if (digit < 0) return null;
    codePoint = codePoint * 16 + digit;
  }
  return { value: String.fromCharCode(codePoint), end: position + 5 };
}

function readStringLiteral(text, start, limit) {
  const quote = text[start];
  let position = start + 1;
  let value = "";
  while (position < limit) {
    const character = text[position];
    if (character === quote) return { value, end: position + 1 };
    if (character === "\n" || character === "\r") return null;
    if (character !== "\\") {
      value += character;
      if (value.length > MAX_DYNAMIC_LOADER_ARGUMENT_LENGTH) return null;
      position += 1;
      continue;
    }
    const escaped = readEscapeSequence(text, position, limit);
    if (escaped === null) return null;
    value += escaped.value;
    position = escaped.end;
    if (value.length > MAX_DYNAMIC_LOADER_ARGUMENT_LENGTH) return null;
  }
  return null;
}

function evaluateStaticString(text, start, end, bindings, state, depth = 0) {
  if (depth > MAX_DYNAMIC_EXPRESSION_DEPTH) return null;
  let position = start;

  const operation = () => {
    state.operations += 1;
    return state.operations <= MAX_DYNAMIC_EXPRESSION_OPERATIONS;
  };

  const parseExpression = () => {
    if (!operation()) return null;
    let result = parsePrimary();
    if (result === null) return null;
    while (true) {
      position = skipTrivia(text, position, end);
      if (text[position] !== "+") return result;
      position += 1;
      const right = parsePrimary();
      if (right === null) return null;
      result += right;
      if (result.length > MAX_DYNAMIC_LOADER_ARGUMENT_LENGTH) return null;
    }
  };

  const parseTemplate = () => {
    position += 1;
    let result = "";
    while (position < end) {
      if (!operation()) return null;
      const character = text[position];
      if (character === "`") {
        position += 1;
        return result;
      }
      if (character === "\\") {
        const escaped = readEscapeSequence(text, position, end);
        if (escaped === null) return null;
        result += escaped.value;
        position = escaped.end;
        if (result.length > MAX_DYNAMIC_LOADER_ARGUMENT_LENGTH) return null;
        continue;
      }
      if (character === "$" && text[position + 1] === "{") {
        const substitutionEnd = findBracedExpressionEnd(text, position + 2, end, depth + 1);
        if (substitutionEnd < 0) return null;
        const substitution = evaluateStaticString(
          text,
          position + 2,
          substitutionEnd,
          bindings,
          state,
          depth + 1,
        );
        if (substitution === null) return null;
        result += substitution;
        if (result.length > MAX_DYNAMIC_LOADER_ARGUMENT_LENGTH) return null;
        position = substitutionEnd + 1;
        continue;
      }
      result += character;
      if (result.length > MAX_DYNAMIC_LOADER_ARGUMENT_LENGTH) return null;
      position += 1;
    }
    return null;
  };

  const parsePrimary = () => {
    position = skipTrivia(text, position, end);
    const character = text[position];
    if (character === '"' || character === "'") {
      const literal = readStringLiteral(text, position, end);
      if (literal === null) return null;
      position = literal.end;
      return literal.value;
    }
    if (character === "`") return parseTemplate();
    if (character === "(") {
      position += 1;
      const value = parseExpression();
      position = skipTrivia(text, position, end);
      if (text[position] !== ")") return null;
      position += 1;
      return value;
    }
    const identifier = readIdentifier(text, position, end);
    if (identifier === null) return null;
    position = identifier.end;
    const value = bindingValue(bindings, identifier.name);
    return typeof value === "string" ? value : null;
  };

  const result = parseExpression();
  position = skipTrivia(text, position, end);
  return result !== null && position === end ? result : null;
}

function moduleSpecifierName(specifier, moduleNames) {
  const normalized = normalizeModuleSpecifier(specifier);
  const withoutQuery = normalized.split(/[?#]/u, 1)[0] ?? "";
  const slash = withoutQuery.lastIndexOf("/");
  const fileName = withoutQuery.slice(slash + 1);
  for (const moduleName of moduleNames) {
    if (fileName === moduleName) return moduleName;
    if (!fileName.startsWith(moduleName)) continue;
    const extension = fileName.slice(moduleName.length);
    if (extension.length === 0) return moduleName;
    let position = 0;
    while (position < extension.length) {
      const suffix = extension.slice(position);
      const match = [
        ".d.mts",
        ".d.cts",
        ".d.ts",
        ".mjs",
        ".cjs",
        ".mts",
        ".cts",
        ".jsx",
        ".tsx",
        ".js",
        ".ts",
        ".map",
      ].find((candidate) => suffix.startsWith(candidate));
      if (match === undefined) break;
      position += match.length;
    }
    if (position === extension.length) return moduleName;
  }
  return null;
}

function normalizeModuleSpecifier(specifier) {
  const normalized = specifier.replaceAll("\\", "/");
  if (normalized.length > MAX_DYNAMIC_LOADER_ARGUMENT_LENGTH) return normalized;
  try {
    return decodeURIComponent(normalized).replaceAll("\\", "/");
  } catch {
    return normalized;
  }
}

/** A retired `@sytui/core/<module>` specifier, or the same module reached by a relative path into the `core/` area. */
function legacySpecifierAllowed(specifier, allowRelative) {
  const normalized = normalizeModuleSpecifier(specifier);
  return (
    normalized.startsWith("@sytui/core/") ||
    /^(?:\.{1,2}\/)+core\//u.test(normalized) ||
    (allowRelative && (normalized.startsWith("./") || normalized.startsWith("../")))
  );
}

function legacySpecifierHintAllowed(specifier, allowRelative) {
  const normalized = normalizeModuleSpecifier(specifier);
  return (
    normalized.includes("@sytui/core/") ||
    /(?:^|[^\w$])core\//u.test(normalized) ||
    (allowRelative && (normalized.includes("./") || normalized.includes("../")))
  );
}

function hasModuleStemHint(text, moduleName) {
  const normalizedText = normalizeModuleSpecifier(text);
  let position = 0;
  while ((position = normalizedText.indexOf(moduleName, position)) >= 0) {
    const before = normalizedText[position - 1];
    const after = normalizedText[position + moduleName.length];
    if (!isIdentifierPart(before) && !isIdentifierPart(after)) return true;
    if (!isIdentifierPart(before)) {
      const suffix = normalizedText.slice(position + moduleName.length);
      if (/^(?:Module|Path|Name|Stem)\b/u.test(suffix)) return true;
    }
    position += moduleName.length;
  }
  return false;
}

function dynamicModuleReferenceNamesFromScan(text, moduleNames, legacyOnly, allowRelative, scan) {
  const references = new Set();
  if (scan.bounded) {
    for (const moduleName of moduleNames) references.add(moduleName);
    return references;
  }
  for (const candidate of scan.candidates) {
    const state = { operations: 0 };
    const value = candidate.evaluated
      ? candidate.staticValue
      : (candidate.staticValue ??
        (candidate.complete && !candidate.oversized
          ? evaluateStaticString(
              text,
              candidate.argumentStart,
              candidate.argumentEnd,
              candidate.bindings,
              state,
            )
          : null));
    if (value !== null) {
      const moduleName =
        !legacyOnly || legacySpecifierAllowed(value, allowRelative)
          ? moduleSpecifierName(value, moduleNames)
          : null;
      if (moduleName !== null) references.add(moduleName);
      continue;
    }
    if (legacyOnly && !legacySpecifierHintAllowed(candidate.argument, allowRelative)) continue;
    for (const moduleName of moduleNames) {
      if (hasModuleStemHint(candidate.argument, moduleName)) references.add(moduleName);
    }
  }
  for (const moduleName of scan.lightweightHits) references.add(moduleName);
  return references;
}

function lexicalModuleReferenceNamesFromScan(
  text,
  moduleNames,
  scan,
  legacyOnly = false,
  allowRelative = false,
) {
  const references = new Set();
  if (scan.bounded) return new Set(moduleNames);
  for (const moduleName of moduleNames) {
    const patterns = legacyOnly
      ? legacyModuleReferencePatterns(moduleName, allowRelative)
      : moduleReferencePatterns(moduleName);
    for (const pattern of patterns) {
      const matcher = new RegExp(pattern.source, `${pattern.flags.replace("g", "")}g`);
      let match;
      while ((match = matcher.exec(text)) !== null) {
        if (scan.executableMask[match.index] === 1) {
          references.add(moduleName);
          break;
        }
      }
      if (references.has(moduleName)) break;
    }
  }
  return references;
}

function pairedModuleReferenceNames(text, moduleNames, options = {}) {
  const legacyOnly = options.legacyOnly === true;
  const allowRelative = options.allowRelative === true;
  if (moduleNames.length === 0) return { dynamic: new Set(), lexical: new Set() };
  const scan = scanLoaderCandidates(text, moduleNames, { legacyOnly, allowRelative });
  return {
    dynamic: dynamicModuleReferenceNamesFromScan(
      text,
      moduleNames,
      legacyOnly,
      allowRelative,
      scan,
    ),
    lexical: lexicalModuleReferenceNamesFromScan(
      text,
      moduleNames,
      scan,
      legacyOnly,
      allowRelative,
    ),
  };
}

function dynamicModuleReferenceNames(text, moduleNames, options = {}) {
  if (moduleNames.length === 0) return new Set();
  const legacyOnly = options.legacyOnly === true;
  const allowRelative = options.allowRelative === true;
  const scan = scanLoaderCandidates(text, moduleNames, { legacyOnly, allowRelative });
  return dynamicModuleReferenceNamesFromScan(text, moduleNames, legacyOnly, allowRelative, scan);
}

function lexicalModuleReferenceNames(text, moduleNames) {
  const scan = scanLoaderCandidates(text);
  return lexicalModuleReferenceNamesFromScan(text, moduleNames, scan);
}

function lexicalLegacyModuleReferenceNames(text, moduleNames, allowRelative) {
  const scan = scanLoaderCandidates(text);
  return lexicalModuleReferenceNamesFromScan(text, moduleNames, scan, true, allowRelative);
}

export {
  bindingValue,
  callArgumentBounds,
  canStartRegex,
  dynamicModuleReferenceNames,
  evaluateStaticString,
  findBracedExpressionEnd,
  hasModuleStemHint,
  isIdentifierPart,
  isWhitespace,
  legacySpecifierAllowed,
  legacySpecifierHintAllowed,
  lexicalLegacyModuleReferenceNames,
  lexicalModuleReferenceNames,
  moduleSpecifierName,
  pairedModuleReferenceNames,
  readIdentifier,
  readStringLiteral,
  scanLoaderCandidates,
  skipComment,
  skipNumberLiteral,
  skipQuotedLiteral,
  skipRegexLiteral,
  skipTemplateLiteral,
  skipTrivia,
  tokenAfterIdentifier,
  tokenAfterLiteral,
  tokenAfterPunctuation,
};
