/** Bounded syntax-aware loader discovery for the removal inventory. */
import {
  legacyModuleReferencePatterns,
  moduleReferencePatterns,
  staticModuleCandidate,
} from "./check-removal-patterns.mjs";

const MAX_DYNAMIC_LOADER_EXPRESSIONS = 512;
const MAX_DYNAMIC_LOADER_ARGUMENT_LENGTH = 4_096;
const MAX_DYNAMIC_EXPRESSION_DEPTH = 16;
const MAX_DYNAMIC_EXPRESSION_OPERATIONS = 16_384;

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

const REGEX_AFTER_CONTROL_PAREN = new Set(["catch", "for", "if", "switch", "while", "with"]);

function canStartRegex(lastToken) {
  if (lastToken === null) return true;
  if (lastToken.regexAfter === true) return true;
  if (lastToken.kind === "identifier") return REGEX_AFTER_KEYWORDS.has(lastToken.value);
  if (lastToken.kind === "literal") return false;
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
      lastToken = tokenAfterPunctuation(character);
    } else if (character === ")") {
      if (delimiters.length === 0) {
        return { argumentStart, argumentEnd: position, complete: true, oversized: false };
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
      return { argumentStart, argumentEnd: position, complete: true, oversized: false };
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

function loaderCandidate(text, openParenthesis, _kind) {
  const bounds = callArgumentBounds(text, openParenthesis);
  return {
    ...bounds,
    argument: text.slice(bounds.argumentStart, bounds.argumentEnd),
  };
}

function propertyName(text, start, limit = text.length) {
  let position = skipTrivia(text, start, limit);
  let optional = false;
  if (text[position] === "?") {
    if (text[position + 1] !== ".") return null;
    optional = true;
    position = skipTrivia(text, position + 2, limit);
  } else if (text[position] === ".") {
    position = skipTrivia(text, position + 1, limit);
  }
  if (text[position] === "[") {
    const valueStart = skipTrivia(text, position + 1, limit);
    const literal =
      valueStart < limit && (text[valueStart] === '"' || text[valueStart] === "'")
        ? readStringLiteral(text, valueStart, limit)
        : null;
    if (literal === null) return null;
    const close = skipTrivia(text, literal.end, limit);
    if (text[close] !== "]") return null;
    return { name: literal.value, end: close + 1, start: valueStart, optional };
  }
  const identifier = readIdentifier(text, position, limit);
  return identifier === null ? null : { ...identifier, start: position, optional };
}

function callOpen(text, start, limit = text.length) {
  const position = skipTrivia(text, start, limit);
  if (text[position] === "(") return position;
  if (text[position] === "?" && text[position + 1] === ".") {
    const optionalPosition = skipTrivia(text, position + 2, limit);
    return text[optionalPosition] === "(" ? optionalPosition : -1;
  }
  return -1;
}

function loaderCandidatesAt(text, identifier, end, previousToken) {
  const candidates = [];
  const positionAfterIdentifier = skipTrivia(text, end);
  if (
    previousToken?.value === "." &&
    ["createRequire", "import", "new", "require"].includes(identifier)
  ) {
    return candidates;
  }
  const directOpen = callOpen(text, positionAfterIdentifier);
  if (identifier === "import" && directOpen >= 0) {
    candidates.push(loaderCandidate(text, directOpen, "import"));
    return candidates;
  }
  if (identifier === "require" && directOpen >= 0) {
    candidates.push(loaderCandidate(text, directOpen, "require"));
    return candidates;
  }
  if (identifier === "createRequire" && directOpen >= 0) {
    const factory = loaderCandidate(text, directOpen, "createRequire");
    candidates.push(factory);
    if (factory.complete && !factory.oversized) {
      const factoryEnd = matchingDelimiter(text, directOpen, "(");
      if (factoryEnd >= 0) {
        const returnedCall = callOpen(text, skipTrivia(text, factoryEnd + 1));
        if (returnedCall >= 0)
          candidates.push(loaderCandidate(text, returnedCall, "createRequire.loader"));
      }
    }
    return candidates;
  }
  if (identifier === "new") {
    const constructor = readIdentifier(text, positionAfterIdentifier);
    if (constructor?.name !== "URL") return candidates;
    const constructorOpen = callOpen(text, constructor.end);
    if (constructorOpen >= 0) candidates.push(loaderCandidate(text, constructorOpen, "new URL"));
    return candidates;
  }
  const staticCandidate = staticModuleCandidate(text, identifier, end, previousToken, STATIC_LEXER);
  if (staticCandidate !== null) candidates.push(staticCandidate);
  if (identifier !== "import" && identifier !== "require") return candidates;
  const meta = propertyName(text, positionAfterIdentifier);
  if (identifier === "import" && meta?.name === "meta") {
    const resolved = propertyName(text, meta.end);
    if (resolved?.name === "resolve") {
      const resolveOpen = callOpen(text, resolved.end);
      if (resolveOpen >= 0)
        candidates.push(loaderCandidate(text, resolveOpen, "import.meta.resolve"));
    }
  } else if (identifier === "require" && meta?.name === "resolve") {
    const resolveOpen = callOpen(text, meta.end);
    if (resolveOpen >= 0) candidates.push(loaderCandidate(text, resolveOpen, "require.resolve"));
  }
  return candidates;
}

function matchingDelimiter(text, open, opener) {
  const closer = opener === "(" ? ")" : opener === "[" ? "]" : "}";
  const limit = Math.min(text.length, open + MAX_DYNAMIC_LOADER_ARGUMENT_LENGTH + 1);
  let depth = 0;
  let position = open;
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
      const end = skipTemplateLiteral(text, position, limit);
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
    if (character === opener) depth += 1;
    if (character === closer) {
      depth -= 1;
      if (depth === 0) return position;
    }
    const identifier = readIdentifier(text, position, limit);
    if (identifier !== null) {
      position = identifier.end;
      lastToken = tokenAfterIdentifier(identifier.name);
      continue;
    }
    if (!isWhitespace(character)) lastToken = tokenAfterPunctuation(character);
    position += 1;
  }
  return -1;
}

const STATIC_LEXER = Object.freeze({
  maxArgumentLength: MAX_DYNAMIC_LOADER_ARGUMENT_LENGTH,
  matchingDelimiter,
  readIdentifier,
  readStringLiteral,
  skipComment,
  skipQuotedLiteral,
  skipTemplateLiteral,
  skipTrivia,
});

function staticBindingEnd(text, start) {
  const limit = Math.min(text.length, start + MAX_DYNAMIC_LOADER_ARGUMENT_LENGTH + 1);
  const delimiters = [];
  let position = start;
  let lastToken = null;
  while (position < limit) {
    const character = text[position];
    if (character === '"' || character === "'") {
      const end = skipQuotedLiteral(text, position, limit);
      if (end < 0) return limit;
      position = end;
      lastToken = tokenAfterLiteral(character);
      continue;
    }
    if (character === "`") {
      const end = skipTemplateLiteral(text, position, limit);
      if (end < 0) return limit;
      position = end;
      lastToken = tokenAfterLiteral(character);
      continue;
    }
    if (character === "/" && (text[position + 1] === "/" || text[position + 1] === "*")) {
      const end = skipComment(text, position, limit);
      if (end < 0) return limit;
      position = end;
      continue;
    }
    if (character === "/" && canStartRegex(lastToken)) {
      const end = skipRegexLiteral(text, position, limit);
      if (end < 0) return limit;
      position = end;
      lastToken = tokenAfterLiteral("/");
      continue;
    }
    if (character === "(" || character === "[" || character === "{") {
      delimiters.push(character);
    } else if (character === ")" || character === "]" || character === "}") {
      if (delimiters.length === 0) return position;
      delimiters.pop();
    } else if ((character === ";" || character === ",") && delimiters.length === 0) {
      return position;
    } else if (character === "\n" || character === "\r") {
      const next = skipTrivia(text, position + 1, limit);
      if (delimiters.length === 0 && !continuesExpressionAfterNewline(lastToken, text, next)) {
        return position;
      }
    }
    const identifier = readIdentifier(text, position, limit);
    if (identifier !== null) {
      position = identifier.end;
      lastToken = tokenAfterIdentifier(identifier.name);
      continue;
    }
    if (!isWhitespace(character)) lastToken = tokenAfterPunctuation(character);
    position += 1;
  }
  return limit;
}

const EXPRESSION_CONTINUATION_PUNCTUATION = "!%&*+,-./:<=>?[^|";
const DECLARATION_CLOSERS = [")", "]", "}"];

function continuesExpressionAfterNewline(lastToken, text, next) {
  const character = lastToken?.kind === "punctuation" ? lastToken.value : text[next];
  return character !== undefined && EXPRESSION_CONTINUATION_PUNCTUATION.includes(character);
}

function declarationEqualsAt(text, start) {
  let position = skipTrivia(text, start);
  if (text[position] !== ":") return text[position] === "=" ? position : -1;
  position += 1;
  const delimiters = [];
  let angleDepth = 0;
  while (position < text.length) {
    const character = text[position];
    const end =
      character === '"' || character === "'"
        ? skipQuotedLiteral(text, position)
        : character === "`"
          ? skipTemplateLiteral(text, position)
          : character === "/" && (text[position + 1] === "/" || text[position + 1] === "*")
            ? skipComment(text, position)
            : null;
    if (end !== null) {
      if (end < 0) return -1;
      position = end;
      continue;
    }
    if ("([{".includes(character)) {
      delimiters.push(character);
    } else if (DECLARATION_CLOSERS.includes(character)) {
      const expected = ["(", "[", "{"][DECLARATION_CLOSERS.indexOf(character)];
      if (delimiters.at(-1) !== expected) return -1;
      delimiters.pop();
    } else if (delimiters.length === 0 && character === "<") {
      angleDepth += 1;
    } else if (delimiters.length === 0 && character === ">" && angleDepth > 0) {
      angleDepth -= 1;
    } else if (delimiters.length === 0 && angleDepth === 0 && character === "=") {
      if (text[position + 1] !== ">") return position;
      position += 1;
    } else if (
      delimiters.length === 0 &&
      angleDepth === 0 &&
      [",", ";", "\n", "\r"].includes(character)
    ) {
      return -1;
    }
    position += 1;
  }
  return -1;
}

const UNKNOWN_BINDING = Symbol("unknown dynamic loader binding");

function visibleBindings(scope) {
  const result = new Map();
  const chain = [];
  for (let current = scope; current !== null; current = current.parent) chain.push(current);
  for (const current of chain.toReversed()) {
    for (const [name, value] of current.bindings) result.set(name, value);
  }
  return result;
}

function bindingOwner(scope, name) {
  for (let current = scope; current !== null; current = current.parent) {
    if (current.bindings.has(name)) return current;
  }
  return null;
}

function staticBindingAt(text, start, bindings) {
  const nameStart = skipTrivia(text, start);
  const identifier = readIdentifier(text, nameStart);
  if (identifier === null) return null;
  const equals = declarationEqualsAt(text, identifier.end);
  if (equals < 0) return null;
  const valueStart = equals + 1;
  const valueEnd = staticBindingEnd(text, valueStart);
  const value = evaluateStaticString(text, valueStart, valueEnd, bindings, { operations: 0 });
  return {
    name: identifier.name,
    nameStart,
    end: valueEnd,
    value: value === null ? UNKNOWN_BINDING : value,
  };
}

function uninitializedBindingAt(text, start) {
  const nameStart = skipTrivia(text, start);
  const identifier = readIdentifier(text, nameStart);
  if (identifier === null) return null;
  const next = skipTrivia(text, identifier.end);
  if (text[next] === ":" || ["=", ",", ";", "}", "\n", "\r"].includes(text[next])) {
    return { name: identifier.name, nameStart };
  }
  return null;
}

function scanLoaderCandidates(text, moduleNames = [], options = {}) {
  const candidates = [];
  const lightweightHits = new Set();
  const executableMask = new Uint8Array(text.length);
  const rootScope = { parent: null, bindings: new Map() };
  const legacyOnly = options.legacyOnly === true;
  const allowRelative = options.allowRelative === true;

  const addCandidate = (candidate, scope) => {
    if (candidates.length < MAX_DYNAMIC_LOADER_EXPRESSIONS) {
      candidate.bindings = visibleBindings(scope);
      candidates.push(candidate);
    } else {
      const legacyAllowed =
        typeof candidate.staticValue === "string"
          ? legacySpecifierAllowed(candidate.staticValue, allowRelative)
          : legacySpecifierHintAllowed(candidate.argument, allowRelative);
      if (legacyOnly && !legacyAllowed) return;
      for (const moduleName of moduleNames) {
        const staticMatch =
          typeof candidate.staticValue === "string" &&
          moduleSpecifierName(candidate.staticValue, [moduleName]) === moduleName;
        if (
          staticMatch ||
          (candidate.staticValue === undefined && hasModuleStemHint(candidate.argument, moduleName))
        )
          lightweightHits.add(moduleName);
      }
    }
  };

  const scanRange = (start, limit, scope, nesting) => {
    if (nesting > MAX_DYNAMIC_EXPRESSION_DEPTH) return;
    let position = start;
    let currentScope = scope;
    let lastToken = null;
    const controlParentheses = [];
    const declarationNamePositions = new Set();
    while (position < limit) {
      const character = text[position];
      if (character === '"' || character === "'") {
        const end = skipQuotedLiteral(text, position, limit);
        position = end < 0 ? limit : end;
        lastToken = tokenAfterLiteral(character);
        continue;
      }
      if (character === "`") {
        const end = scanTemplate(position, limit, currentScope, nesting);
        position = end < 0 ? limit : end;
        lastToken = tokenAfterLiteral(character);
        continue;
      }
      if (character === "/" && (text[position + 1] === "/" || text[position + 1] === "*")) {
        const end = skipComment(text, position, limit);
        position = end < 0 ? limit : end;
        continue;
      }
      if (character === "/" && canStartRegex(lastToken)) {
        const end = skipRegexLiteral(text, position, limit);
        position = end < 0 ? limit : end;
        lastToken = tokenAfterLiteral("/");
        continue;
      }
      if (/[0-9]/u.test(character)) {
        position = skipNumberLiteral(text, position, limit);
        lastToken = tokenAfterLiteral("number");
        continue;
      }
      if (character === "{") {
        executableMask[position] = 1;
        currentScope = { parent: currentScope, bindings: new Map() };
        lastToken = tokenAfterPunctuation(character);
        position += 1;
        continue;
      }
      if (character === "}") {
        executableMask[position] = 1;
        if (currentScope.parent !== null) currentScope = currentScope.parent;
        lastToken = tokenAfterPunctuation(character);
        position += 1;
        continue;
      }
      if (character === "(") {
        controlParentheses.push(
          lastToken?.kind === "identifier" && REGEX_AFTER_CONTROL_PAREN.has(lastToken.value),
        );
        executableMask[position] = 1;
        lastToken = tokenAfterPunctuation(character);
        position += 1;
        continue;
      }
      if (character === ")") {
        const regexAfter = controlParentheses.pop() === true;
        executableMask[position] = 1;
        lastToken = tokenAfterPunctuation(character, regexAfter);
        position += 1;
        continue;
      }
      const identifier = readIdentifier(text, position, limit);
      if (identifier !== null) {
        for (let mark = position; mark < identifier.end; mark += 1) executableMask[mark] = 1;
        if (["const", "let", "var"].includes(identifier.name)) {
          const bindings = visibleBindings(currentScope);
          const binding = staticBindingAt(text, identifier.end, bindings);
          const declaration = binding ?? uninitializedBindingAt(text, identifier.end);
          if (declaration !== null) {
            currentScope.bindings.set(declaration.name, binding?.value ?? UNKNOWN_BINDING);
            declarationNamePositions.add(declaration.nameStart);
            executableMask[declaration.nameStart] = 1;
          }
        }
        const loaderCandidates = loaderCandidatesAt(
          text,
          identifier.name,
          identifier.end,
          lastToken,
        );
        for (const candidate of loaderCandidates) addCandidate(candidate, currentScope);
        const isDeclarationName = declarationNamePositions.delete(position);
        const owner = bindingOwner(currentScope, identifier.name);
        const isPropertyName = lastToken?.value === ".";
        if (!isDeclarationName && !isPropertyName && owner !== null) {
          const next = skipTrivia(text, identifier.end, limit);
          if (text[next] === "=" && text[next + 1] !== ">" && text[next + 1] !== "=") {
            const valueStart = next + 1;
            const valueEnd = staticBindingEnd(text, valueStart);
            const value = evaluateStaticString(
              text,
              valueStart,
              valueEnd,
              visibleBindings(currentScope),
              { operations: 0 },
            );
            owner.bindings.set(identifier.name, value ?? UNKNOWN_BINDING);
          } else if (
            ["+", "-", "*", "/", "%", "&", "|", "^", "<", ">", "?"].includes(text[next]) &&
            text[next + 1] === "="
          ) {
            owner.bindings.set(identifier.name, UNKNOWN_BINDING);
          } else if (
            (text[next] === "+" && text[next + 1] === "+") ||
            (text[next] === "-" && text[next + 1] === "-")
          ) {
            owner.bindings.set(identifier.name, UNKNOWN_BINDING);
          }
        }
        position = identifier.end;
        lastToken = tokenAfterIdentifier(identifier.name);
        continue;
      }
      if (!isWhitespace(character)) {
        executableMask[position] = 1;
        lastToken = tokenAfterPunctuation(character);
      }
      position += 1;
    }
  };

  const scanTemplate = (start, limit, scope, nesting) => {
    let position = start + 1;
    while (position < limit) {
      const character = text[position];
      if (character === "\\") {
        position += 2;
        continue;
      }
      if (character === "`") return position + 1;
      if (character === "$" && text[position + 1] === "{") {
        const expressionEnd = findBracedExpressionEnd(text, position + 2, limit, nesting + 1);
        if (expressionEnd < 0) return -1;
        scanRange(position + 2, expressionEnd, scope, nesting + 1);
        position = expressionEnd + 1;
        continue;
      }
      position += 1;
    }
    return -1;
  };

  scanRange(0, text.length, rootScope, 0);
  return { candidates, lightweightHits, executableMask };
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
    const value = bindings.get(identifier.name);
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

function legacySpecifierAllowed(specifier, allowRelative) {
  const normalized = normalizeModuleSpecifier(specifier);
  return (
    normalized.startsWith("@sytui/core/") ||
    (allowRelative && (normalized.startsWith("./") || normalized.startsWith("../")))
  );
}

function legacySpecifierHintAllowed(specifier, allowRelative) {
  const normalized = normalizeModuleSpecifier(specifier);
  return (
    normalized.includes("@sytui/core/") ||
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

function dynamicModuleReferenceNames(text, moduleNames, options = {}) {
  if (moduleNames.length === 0) return new Set();
  const legacyOnly = options.legacyOnly === true;
  const allowRelative = options.allowRelative === true;
  const references = new Set();
  const scan = scanLoaderCandidates(text, moduleNames, { legacyOnly, allowRelative });
  for (const candidate of scan.candidates) {
    const state = { operations: 0 };
    const value =
      candidate.staticValue ??
      (candidate.complete && !candidate.oversized
        ? evaluateStaticString(
            text,
            candidate.argumentStart,
            candidate.argumentEnd,
            candidate.bindings,
            state,
          )
        : null);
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

function lexicalModuleReferenceNames(text, moduleNames) {
  const references = new Set();
  const scan = scanLoaderCandidates(text);
  for (const moduleName of moduleNames) {
    for (const pattern of moduleReferencePatterns(moduleName)) {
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

function lexicalLegacyModuleReferenceNames(text, moduleNames, allowRelative) {
  const references = new Set();
  const scan = scanLoaderCandidates(text);
  for (const moduleName of moduleNames) {
    for (const pattern of legacyModuleReferencePatterns(moduleName, allowRelative)) {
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

export {
  dynamicModuleReferenceNames,
  lexicalLegacyModuleReferenceNames,
  lexicalModuleReferenceNames,
};
