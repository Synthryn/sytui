import {
  canStartRegex,
  callArgumentBounds,
  bindingValue,
  evaluateStaticString,
  findBracedExpressionEnd,
  hasModuleStemHint,
  isIdentifierPart,
  isWhitespace,
  legacySpecifierAllowed,
  legacySpecifierHintAllowed,
  moduleSpecifierName,
  readIdentifier,
  readStringLiteral,
  skipComment,
  skipNumberLiteral,
  skipQuotedLiteral,
  skipRegexLiteral,
  skipTemplateLiteral,
  skipTrivia,
  tokenAfterIdentifier,
  tokenAfterLiteral,
  tokenAfterPunctuation,
} from "./check-removal-dynamic.mjs";
import { staticModuleCandidate } from "./check-removal-patterns.mjs";

const MAX_DYNAMIC_LOADER_EXPRESSIONS = 512;
const MAX_DYNAMIC_LOADER_ARGUMENT_LENGTH = 4_096;
const MAX_DYNAMIC_EXPRESSION_DEPTH = 16;
const MAX_DYNAMIC_EXPRESSION_OPERATIONS = 16_384;
const REGEX_AFTER_CONTROL_PAREN = new Set(["catch", "for", "if", "switch", "while", "with"]);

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

function loaderCandidatesAt(text, identifier, end, previousToken, scope = null) {
  const candidates = [];
  const positionAfterIdentifier = skipTrivia(text, end);
  if (
    previousToken?.value === "." &&
    ["createRequire", "import", "new", "require"].includes(identifier)
  ) {
    return candidates;
  }
  const boundValue = scope === null ? undefined : bindingValue(scope, identifier);
  const bound = scope !== null && bindingOwner(scope, identifier) !== null;
  const directOpen = callOpen(text, positionAfterIdentifier);
  if (identifier === "import" && directOpen >= 0) {
    candidates.push(loaderCandidate(text, directOpen, "import"));
    return candidates;
  }
  if (identifier === "require" && !bound && directOpen >= 0) {
    candidates.push(loaderCandidate(text, directOpen, "require"));
    return candidates;
  }
  if (identifier === "createRequire" && !bound && directOpen >= 0) {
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
  if (boundValue === LOADER_BINDING && directOpen >= 0) {
    candidates.push(loaderCandidate(text, directOpen, "assigned loader"));
    return candidates;
  }
  if (identifier === "module" && !bound) {
    const requireProperty = propertyName(text, positionAfterIdentifier);
    if (requireProperty?.name === "require") {
      const requireOpen = callOpen(text, requireProperty.end);
      if (requireOpen >= 0) candidates.push(loaderCandidate(text, requireOpen, "module.require"));
      return candidates;
    }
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
  } else if (identifier === "require" && !bound && meta?.name === "resolve") {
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

function staticBindingEnd(text, start, scanLimit = text.length) {
  const limit = Math.min(text.length, scanLimit, start + MAX_DYNAMIC_LOADER_ARGUMENT_LENGTH + 1);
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

function declarationEqualsAt(text, start, limit = text.length) {
  let position = skipTrivia(text, start, limit);
  if (text[position] !== ":") return text[position] === "=" ? position : -1;
  position += 1;
  const delimiters = [];
  let angleDepth = 0;
  while (position < limit) {
    const character = text[position];
    const end =
      character === '"' || character === "'"
        ? skipQuotedLiteral(text, position, limit)
        : character === "`"
          ? skipTemplateLiteral(text, position, limit)
          : character === "/" && (text[position + 1] === "/" || text[position + 1] === "*")
            ? skipComment(text, position, limit)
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
const UNINITIALIZED_BINDING = Symbol("uninitialized dynamic loader binding");
const LOADER_BINDING = Symbol("dynamic loader binding");

function bindingOwner(scope, name) {
  for (let current = scope; current !== null; current = current.parent) {
    if (current.bindings.has(name) || current.hoisted?.has(name)) return current;
  }
  return null;
}

function nearestFunctionScope(scope) {
  for (let current = scope; current !== null; current = current.parent) {
    if (current.functionScope === true) return current;
  }
  return scope;
}

function loaderExpressionAt(text, start, limit = text.length) {
  let position = skipTrivia(text, start, limit);
  for (let depth = 0; depth < MAX_DYNAMIC_EXPRESSION_DEPTH; depth += 1) {
    if (text[position] !== "(") break;
    const close = matchingDelimiter(text, position, "(");
    if (close < 0 || close >= limit) return null;
    position = skipTrivia(text, position + 1, close);
  }
  const identifier = readIdentifier(text, position, limit);
  if (identifier === null) return null;
  if (identifier.name === "createRequire") {
    return callOpen(text, identifier.end, limit) >= 0 ? LOADER_BINDING : null;
  }
  if (identifier.name === "require") {
    const property = propertyName(text, identifier.end, limit);
    if (property?.name === "resolve") return LOADER_BINDING;
    return property === null ? LOADER_BINDING : null;
  }
  if (identifier.name === "module") {
    const property = propertyName(text, identifier.end, limit);
    return property?.name === "require" ? LOADER_BINDING : null;
  }
  return null;
}

function staticBindingAt(text, start, limit = text.length) {
  const nameStart = skipTrivia(text, start, limit);
  const identifier = readIdentifier(text, nameStart, limit);
  if (identifier === null) return null;
  const equals = declarationEqualsAt(text, identifier.end, limit);
  if (equals < 0) return null;
  const valueStart = equals + 1;
  const valueEnd = staticBindingEnd(text, valueStart, limit);
  return {
    name: identifier.name,
    nameStart,
    end: valueEnd,
    valueStart,
  };
}

function uninitializedBindingAt(text, start, limit = text.length) {
  const nameStart = skipTrivia(text, start, limit);
  const identifier = readIdentifier(text, nameStart, limit);
  if (identifier === null) return null;
  const next = skipTrivia(text, identifier.end, limit);
  if (text[next] === ":" || ["=", ",", ";", "}", "\n", "\r"].includes(text[next])) {
    return {
      name: identifier.name,
      nameStart,
      end: staticBindingEnd(text, identifier.end, limit),
    };
  }
  return null;
}

function declarationListAt(text, start, scanLimit = text.length) {
  const limit = Math.min(text.length, scanLimit, start + MAX_DYNAMIC_LOADER_ARGUMENT_LENGTH + 1);
  const declarations = [];
  let position = skipTrivia(text, start, limit);
  while (position < limit) {
    const declaration =
      staticBindingAt(text, position, limit) ?? uninitializedBindingAt(text, position, limit);
    if (declaration === null) {
      const end = staticBindingEnd(text, position, limit);
      if (end >= limit && limit < text.length) return { declarations };
      if (text[end] !== ",") return { declarations };
      position = skipTrivia(text, end + 1, limit);
      continue;
    }
    declarations.push(declaration);
    if (declaration.end >= limit && limit < text.length) return { declarations };
    const separator = skipTrivia(text, declaration.end, limit);
    if (text[separator] !== ",") return { declarations };
    position = skipTrivia(text, separator + 1, limit);
  }
  return { declarations };
}

function declarationBindingValue(text, declaration, scope) {
  if (declaration.valueStart === undefined) return UNINITIALIZED_BINDING;
  const value = evaluateStaticString(text, declaration.valueStart, declaration.end, scope, {
    operations: 0,
  });
  const loader = loaderExpressionAt(text, declaration.valueStart, declaration.end);
  return value ?? loader ?? UNKNOWN_BINDING;
}

function registerDeclarationBinding(text, declaration, scope) {
  const owner = declaration.kind === "var" ? nearestFunctionScope(scope) : scope;
  owner.bindings.set(declaration.name, declarationBindingValue(text, declaration, scope));
}

function parameterNames(text, start, end) {
  const names = new Set();
  for (const [segmentStart, segmentEnd] of parameterRanges(text, start, end))
    collectParameterPattern(text, segmentStart, segmentEnd, names);
  return names;
}

function parameterRanges(text, start, end) {
  const ranges = [];
  const delimiters = [];
  let segmentStart = start;
  let position = start;
  let lastToken = null;
  while (position < end) {
    const character = text[position];
    if (character === '"' || character === "'") {
      const next = skipQuotedLiteral(text, position, end);
      position = next < 0 ? end : next;
      lastToken = tokenAfterLiteral(character);
      continue;
    }
    if (character === "`") {
      const next = skipTemplateLiteral(text, position, end);
      position = next < 0 ? end : next;
      lastToken = tokenAfterLiteral(character);
      continue;
    }
    if (character === "/" && (text[position + 1] === "/" || text[position + 1] === "*")) {
      const next = skipComment(text, position, end);
      position = next < 0 ? end : next;
      continue;
    }
    if (character === "/" && canStartRegex(lastToken)) {
      const next = skipRegexLiteral(text, position, end);
      position = next < 0 ? end : next;
      lastToken = tokenAfterLiteral("/");
      continue;
    }
    if (character === "(" || character === "[" || character === "{") {
      delimiters.push(character);
    } else if (character === ")" || character === "]" || character === "}") {
      if (delimiters.length > 0) delimiters.pop();
    } else if (character === "," && delimiters.length === 0) {
      ranges.push([segmentStart, position]);
      segmentStart = position + 1;
    }
    const identifier = readIdentifier(text, position, end);
    if (identifier !== null) {
      position = identifier.end;
      lastToken = tokenAfterIdentifier(identifier.name);
      continue;
    }
    if (!isWhitespace(character)) lastToken = tokenAfterPunctuation(character);
    position += 1;
  }
  ranges.push([segmentStart, end]);
  return ranges;
}

function topLevelParameterToken(text, start, end, token) {
  const delimiters = [];
  let position = start;
  let lastToken = null;
  while (position < end) {
    const character = text[position];
    if (character === '"' || character === "'") {
      const next = skipQuotedLiteral(text, position, end);
      position = next < 0 ? end : next;
      lastToken = tokenAfterLiteral(character);
      continue;
    }
    if (character === "`") {
      const next = skipTemplateLiteral(text, position, end);
      position = next < 0 ? end : next;
      lastToken = tokenAfterLiteral(character);
      continue;
    }
    if (character === "/" && (text[position + 1] === "/" || text[position + 1] === "*")) {
      const next = skipComment(text, position, end);
      position = next < 0 ? end : next;
      continue;
    }
    if (character === "/" && canStartRegex(lastToken)) {
      const next = skipRegexLiteral(text, position, end);
      position = next < 0 ? end : next;
      lastToken = tokenAfterLiteral("/");
      continue;
    }
    if ("([{".includes(character)) {
      delimiters.push(character);
    } else if (character === ")" || character === "]" || character === "}") {
      if (delimiters.length > 0) delimiters.pop();
    } else if (character === token && delimiters.length === 0) {
      return position;
    }
    const identifier = readIdentifier(text, position, end);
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

function collectParameterPattern(text, start, end, names) {
  let patternStart = skipTrivia(text, start, end);
  let patternEnd = topLevelParameterToken(text, patternStart, end, "=");
  if (patternEnd < 0) patternEnd = end;
  patternEnd = skipTriviaBackward(text, patternEnd);
  if (
    text[patternStart] === "." &&
    text[patternStart + 1] === "." &&
    text[patternStart + 2] === "."
  ) {
    patternStart = skipTrivia(text, patternStart + 3, patternEnd + 1);
  }
  if (text[patternStart] === "{") {
    const close = matchingDelimiter(text, patternStart, "{");
    if (close >= 0 && close <= patternEnd) {
      collectObjectPattern(text, patternStart + 1, close, names);
      return;
    }
  }
  if (text[patternStart] === "[") {
    const close = matchingDelimiter(text, patternStart, "[");
    if (close >= 0 && close <= patternEnd) {
      for (const [itemStart, itemEnd] of parameterRanges(text, patternStart + 1, close))
        collectParameterPattern(text, itemStart, itemEnd, names);
      return;
    }
  }
  const colon = topLevelParameterToken(text, patternStart, patternEnd + 1, ":");
  if (colon >= 0) patternEnd = skipTriviaBackward(text, colon);
  const identifier = readIdentifier(text, patternStart, patternEnd + 1);
  if (identifier !== null) names.add(identifier.name);
}

function collectObjectPattern(text, start, end, names) {
  for (const [propertyStart, propertyEnd] of parameterRanges(text, start, end)) {
    let position = skipTrivia(text, propertyStart, propertyEnd);
    if (position >= propertyEnd) continue;
    if (text[position] === "." && text[position + 1] === "." && text[position + 2] === ".") {
      collectParameterPattern(text, position + 3, propertyEnd, names);
      continue;
    }
    if (text[position] === "[") {
      const close = matchingDelimiter(text, position, "[");
      if (close < 0 || close >= propertyEnd) continue;
      const colon = topLevelParameterToken(text, close + 1, propertyEnd, ":");
      if (colon >= 0) collectParameterPattern(text, colon + 1, propertyEnd, names);
      continue;
    }
    const key =
      text[position] === '"' || text[position] === "'"
        ? readStringLiteral(text, position, propertyEnd)
        : readIdentifier(text, position, propertyEnd);
    if (key === null) continue;
    position = skipTrivia(text, key.end, propertyEnd);
    if (text[position] === "?") position = skipTrivia(text, position + 1, propertyEnd);
    if (text[position] === ":") {
      collectParameterPattern(text, position + 1, propertyEnd, names);
    } else if ("name" in key) {
      names.add(key.name);
    }
  }
}

function hoistedVarNames(text, start, end) {
  const names = new Set();
  let position = start;
  let lastToken = null;
  while (position < end) {
    const character = text[position];
    if (character === '"' || character === "'") {
      const next = skipQuotedLiteral(text, position, end);
      position = next < 0 ? end : next;
      lastToken = tokenAfterLiteral(character);
      continue;
    }
    if (character === "`") {
      const next = skipTemplateLiteral(text, position, end);
      position = next < 0 ? end : next;
      lastToken = tokenAfterLiteral(character);
      continue;
    }
    if (character === "/" && (text[position + 1] === "/" || text[position + 1] === "*")) {
      const next = skipComment(text, position, end);
      position = next < 0 ? end : next;
      continue;
    }
    if (character === "/" && canStartRegex(lastToken)) {
      const next = skipRegexLiteral(text, position, end);
      position = next < 0 ? end : next;
      lastToken = tokenAfterLiteral("/");
      continue;
    }
    if (/[0-9]/u.test(character)) {
      position = skipNumberLiteral(text, position, end);
      lastToken = tokenAfterLiteral("number");
      continue;
    }
    if (character === "{") {
      const body = methodBodyAt(text, position, end);
      if (body !== null) {
        position = body.bodyEnd + 1;
        lastToken = tokenAfterPunctuation("}");
        continue;
      }
    }
    const identifier = readIdentifier(text, position, end);
    if (identifier !== null) {
      if (identifier.name === "function") {
        const body = functionBodyAt(text, identifier.end, end);
        if (body?.bodyEnd >= 0) {
          position = body.bodyEnd + 1;
          lastToken = tokenAfterPunctuation("}");
          continue;
        }
      }
      if (identifier.name === "var") {
        const name = readIdentifier(text, skipTrivia(text, identifier.end, end), end);
        if (name !== null) names.add(name.name);
      }
      position = identifier.end;
      lastToken = tokenAfterIdentifier(identifier.name);
      continue;
    }
    if (character === "=" && text[position + 1] === ">") {
      const body = arrowBodyAt(text, position, end);
      if (body?.bodyEnd >= 0) {
        position = body.bodyEnd;
        lastToken = tokenAfterPunctuation("}");
        continue;
      }
    }
    if (!isWhitespace(character)) lastToken = tokenAfterPunctuation(character);
    position += 1;
  }
  return names;
}

function functionBodyAt(text, start, limit) {
  let position = skipTrivia(text, start, limit);
  if (text[position] === "*") position = skipTrivia(text, position + 1, limit);
  const name = readIdentifier(text, position, limit);
  if (name !== null) position = name.end;
  const open = callOpen(text, position, limit);
  if (open < 0) return null;
  const close = matchingDelimiter(text, open, "(");
  if (close < 0 || close >= limit) return null;
  const body = skipTrivia(text, close + 1, limit);
  if (text[body] !== "{") return null;
  const bodyEnd = matchingDelimiter(text, body, "{");
  return {
    body,
    bodyEnd,
    parameters: parameterNames(text, open + 1, close),
  };
}

function catchBodyAt(text, start, limit) {
  const open = callOpen(text, start, limit);
  if (open < 0) return null;
  const close = matchingDelimiter(text, open, "(");
  if (close < 0 || close >= limit) return null;
  const body = skipTrivia(text, close + 1, limit);
  if (text[body] !== "{") return null;
  const bodyEnd = matchingDelimiter(text, body, "{");
  return {
    body,
    bodyEnd,
    parameters: parameterNames(text, open + 1, close),
  };
}

function matchingOpenParenthesis(text, close) {
  let depth = 0;
  for (let position = close; position >= 0; position -= 1) {
    if (text[position] === ")") {
      depth += 1;
    } else if (text[position] === "(" && --depth === 0) {
      return position;
    }
  }
  return -1;
}

const NON_METHOD_PAREN_PREFIXES = new Set(["catch", "for", "if", "switch", "while", "with"]);

function methodBodyAt(text, body, limit) {
  const close = skipTriviaBackward(text, body - 1);
  if (text[close] !== ")") return null;
  const open = matchingOpenParenthesis(text, close);
  if (open < 0) return null;
  const nameEnd = skipTriviaBackward(text, open - 1);
  let nameStart = nameEnd;
  while (nameStart >= 0 && isIdentifierPart(text[nameStart])) nameStart -= 1;
  nameStart += 1;
  const name = readIdentifier(text, nameStart, nameEnd + 1);
  if (name === null || NON_METHOD_PAREN_PREFIXES.has(name.name)) return null;
  const bodyEnd = matchingDelimiter(text, body, "{");
  if (bodyEnd < 0 || bodyEnd >= limit) return null;
  return {
    body,
    bodyEnd,
    parameters: parameterNames(text, open + 1, close),
  };
}

function arrowBodyAt(text, arrow, limit) {
  let parameterEnd = skipTriviaBackward(text, arrow - 1);
  let parameterStart = parameterEnd;
  if (text[parameterEnd] === ")") {
    parameterStart = matchingOpenParenthesis(text, parameterEnd);
    if (parameterStart < 0) return null;
  } else {
    while (parameterStart >= 0 && isIdentifierPart(text[parameterStart])) parameterStart -= 1;
    parameterStart += 1;
  }
  const body = skipTrivia(text, arrow + 2, limit);
  if (body >= limit) return null;
  const bodyEnd =
    text[body] === "{" ? matchingDelimiter(text, body, "{") : staticBindingEnd(text, body);
  return {
    body,
    bodyEnd,
    parameters: parameterNames(
      text,
      text[parameterEnd] === ")" ? parameterStart + 1 : parameterStart,
      text[parameterEnd] === ")" ? parameterEnd : parameterEnd + 1,
    ),
  };
}

function skipTriviaBackward(text, start) {
  let position = start;
  while (position >= 0 && /\s/u.test(text[position])) position -= 1;
  return position;
}

function scopeForPosition(position, scope, arrowExpressions) {
  for (let index = arrowExpressions.length - 1; index >= 0; index -= 1) {
    const arrow = arrowExpressions[index];
    if (position >= arrow.body && position < arrow.bodyEnd) return arrow.scope;
    if (arrow.body < position) break;
  }
  return scope;
}

function addLoaderCandidate(text, candidate, scope, state) {
  if (candidate.oversized) {
    state.bounded = true;
  }
  if (state.candidates.length < MAX_DYNAMIC_LOADER_EXPRESSIONS) {
    candidate.bindings = scope;
    if (candidate.staticValue === undefined && candidate.complete && !candidate.oversized) {
      const evaluation = { operations: 0 };
      candidate.staticValue = evaluateStaticString(
        text,
        candidate.argumentStart,
        candidate.argumentEnd,
        scope,
        evaluation,
      );
      candidate.evaluated = true;
      if (evaluation.operations > MAX_DYNAMIC_EXPRESSION_OPERATIONS) {
        state.bounded = true;
      }
    }
    state.candidates.push(candidate);
    return;
  }
  state.bounded = true;
  const legacyAllowed =
    typeof candidate.staticValue === "string"
      ? legacySpecifierAllowed(candidate.staticValue, state.allowRelative)
      : legacySpecifierHintAllowed(candidate.argument, state.allowRelative);
  if (state.legacyOnly && !legacyAllowed) return;
  for (const moduleName of state.moduleNames) {
    const staticMatch =
      typeof candidate.staticValue === "string" &&
      moduleSpecifierName(candidate.staticValue, [moduleName]) === moduleName;
    if (
      staticMatch ||
      (candidate.staticValue === undefined && hasModuleStemHint(candidate.argument, moduleName))
    )
      state.lightweightHits.add(moduleName);
  }
}

function updateBinding(text, identifier, currentScope, declarationNamePositions, state, limit) {
  const isDeclarationName = declarationNamePositions.delete(identifier.position);
  const owner = bindingOwner(currentScope, identifier.name);
  const isPropertyName = identifier.previousToken?.value === ".";
  if (isDeclarationName || isPropertyName || owner === null) return;
  const next = skipTrivia(text, identifier.end, limit);
  const logicalAssignment = text.slice(next, next + 3);
  if (["||=", "&&=", "??="].includes(logicalAssignment)) {
    const valueStart = next + 3;
    const valueEnd = staticBindingEnd(text, valueStart);
    const value = evaluateStaticString(text, valueStart, valueEnd, currentScope, { operations: 0 });
    const prior = bindingValue(currentScope, identifier.name);
    if (
      (logicalAssignment === "||=" || logicalAssignment === "??=") &&
      (logicalAssignment === "??="
        ? prior === UNINITIALIZED_BINDING || prior === undefined
        : prior === UNINITIALIZED_BINDING || prior === undefined || prior === "")
    ) {
      owner.bindings.set(
        identifier.name,
        value ?? loaderExpressionAt(text, valueStart, valueEnd) ?? UNKNOWN_BINDING,
      );
    } else if (logicalAssignment === "&&=" && typeof prior === "string" && prior.length > 0) {
      owner.bindings.set(
        identifier.name,
        value ?? loaderExpressionAt(text, valueStart, valueEnd) ?? UNKNOWN_BINDING,
      );
    } else {
      owner.bindings.set(identifier.name, UNKNOWN_BINDING);
    }
    return;
  }
  if (text[next] === "=" && text[next + 1] !== ">" && text[next + 1] !== "=") {
    const valueStart = next + 1;
    const valueEnd = staticBindingEnd(text, valueStart);
    const value = evaluateStaticString(text, valueStart, valueEnd, currentScope, { operations: 0 });
    owner.bindings.set(
      identifier.name,
      value ?? loaderExpressionAt(text, valueStart, valueEnd) ?? UNKNOWN_BINDING,
    );
    return;
  }
  if (
    ["+", "-", "*", "/", "%", "&", "|", "^", "<", ">", "?"].includes(text[next]) &&
    text[next + 1] === "="
  ) {
    const operator = text.slice(next, next + 2);
    const valueStart = next + 2;
    const valueEnd = staticBindingEnd(text, valueStart);
    const value = evaluateStaticString(text, valueStart, valueEnd, currentScope, { operations: 0 });
    const prior = bindingValue(currentScope, identifier.name);
    if (
      (operator === "||" || operator === "??") &&
      (prior === UNINITIALIZED_BINDING || prior === undefined)
    ) {
      owner.bindings.set(
        identifier.name,
        value ?? loaderExpressionAt(text, valueStart, valueEnd) ?? UNKNOWN_BINDING,
      );
    } else if (operator === "&&" && typeof prior === "string") {
      owner.bindings.set(
        identifier.name,
        value ?? loaderExpressionAt(text, valueStart, valueEnd) ?? UNKNOWN_BINDING,
      );
    } else {
      owner.bindings.set(identifier.name, UNKNOWN_BINDING);
    }
    return;
  }
  if (
    (text[next] === "+" && text[next + 1] === "+") ||
    (text[next] === "-" && text[next + 1] === "-")
  ) {
    owner.bindings.set(identifier.name, UNKNOWN_BINDING);
  }
}

function scanLoaderRange(text, start, limit, scope, nesting, state) {
  if (nesting > MAX_DYNAMIC_EXPRESSION_DEPTH) {
    state.bounded = true;
    return;
  }
  let position = start;
  let currentScope = scope;
  let lastToken = null;
  const controlParentheses = [];
  const declarationNamePositions = new Set();
  const scanTemplate = (templateStart, templateLimit, templateScope, templateNesting) => {
    let templatePosition = templateStart + 1;
    while (templatePosition < templateLimit) {
      const character = text[templatePosition];
      if (character === "\\") {
        templatePosition += 2;
        continue;
      }
      if (character === "`") return templatePosition + 1;
      if (character === "$" && text[templatePosition + 1] === "{") {
        const expressionEnd = findBracedExpressionEnd(
          text,
          templatePosition + 2,
          templateLimit,
          templateNesting + 1,
        );
        if (expressionEnd < 0) return -1;
        scanLoaderRange(
          text,
          templatePosition + 2,
          expressionEnd,
          templateScope,
          templateNesting + 1,
          state,
        );
        templatePosition = expressionEnd + 1;
        continue;
      }
      templatePosition += 1;
    }
    return -1;
  };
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
    if (
      (character === "+" && text[position + 1] === "+") ||
      (character === "-" && text[position + 1] === "-")
    ) {
      executableMaskAt(state, position);
      executableMaskAt(state, position + 1);
      lastToken = tokenAfterPunctuation(character + character);
      position += 2;
      continue;
    }
    if (/[0-9]/u.test(character)) {
      position = skipNumberLiteral(text, position, limit);
      lastToken = tokenAfterLiteral("number");
      continue;
    }
    if (character === "{") {
      executableMaskAt(state, position);
      const functionBody =
        state.functionBodies.get(position) ??
        state.arrowBodies.get(position) ??
        methodBodyAt(text, position, limit);
      if (functionBody !== undefined && !state.functionBodies.has(position)) {
        state.functionBodies.set(position, functionBody);
      }
      const catchBody = state.catchBodies.get(position);
      const functionScope = functionBody ?? catchBody;
      currentScope = {
        parent: currentScope,
        bindings: new Map(),
        functionScope: functionScope !== undefined,
        hoisted:
          functionScope?.bodyEnd >= 0
            ? hoistedVarNames(text, position + 1, functionScope.bodyEnd)
            : new Set(),
      };
      for (const name of functionScope?.parameters ?? [])
        currentScope.bindings.set(name, UNKNOWN_BINDING);
      lastToken = tokenAfterPunctuation(character);
      position += 1;
      continue;
    }
    if (character === "}") {
      executableMaskAt(state, position);
      if (currentScope.parent !== null) currentScope = currentScope.parent;
      lastToken = tokenAfterPunctuation(character);
      position += 1;
      continue;
    }
    if (character === "(") {
      controlParentheses.push(
        lastToken?.kind === "identifier" && REGEX_AFTER_CONTROL_PAREN.has(lastToken.value),
      );
      executableMaskAt(state, position);
      lastToken = tokenAfterPunctuation(character);
      position += 1;
      continue;
    }
    if (character === ")") {
      const regexAfter = controlParentheses.pop() === true;
      executableMaskAt(state, position);
      lastToken = tokenAfterPunctuation(character, regexAfter);
      position += 1;
      continue;
    }
    if (character === "=" && text[position + 1] === ">") {
      const arrow = arrowBodyAt(text, position, limit);
      if (arrow === null || arrow.bodyEnd < 0) {
        executableMaskAt(state, position);
        executableMaskAt(state, position + 1);
      } else if (text[arrow.body] === "{") {
        state.arrowBodies.set(arrow.body, arrow);
      } else {
        const arrowScope = {
          parent: currentScope,
          bindings: new Map(),
          functionScope: true,
          hoisted: new Set(),
        };
        for (const name of arrow.parameters) arrowScope.bindings.set(name, UNKNOWN_BINDING);
        arrow.scope = arrowScope;
        state.arrowExpressions.push(arrow);
      }
      executableMaskAt(state, position);
      executableMaskAt(state, position + 1);
      lastToken = tokenAfterPunctuation("=>");
      position += 2;
      continue;
    }
    const identifier = readIdentifier(text, position, limit);
    if (identifier !== null) {
      for (let mark = position; mark < identifier.end; mark += 1) executableMaskAt(state, mark);
      if (identifier.name === "function") {
        const body = functionBodyAt(text, identifier.end, limit);
        if (body !== null) state.functionBodies.set(body.body, body);
      } else if (identifier.name === "catch") {
        const body = catchBodyAt(text, identifier.end, limit);
        if (body !== null) state.catchBodies.set(body.body, body);
      }
      if (["const", "let", "var"].includes(identifier.name)) {
        const declarations = declarationListAt(text, identifier.end, limit);
        for (const declaration of declarations.declarations) {
          state.declarations.set(declaration.nameStart, {
            ...declaration,
            kind: identifier.name,
          });
          declarationNamePositions.add(declaration.nameStart);
          executableMaskAt(state, declaration.nameStart);
        }
      }
      const declaration = state.declarations.get(position);
      if (declaration !== undefined) {
        state.declarations.delete(position);
        registerDeclarationBinding(text, declaration, currentScope);
      }
      const identifierScope = scopeForPosition(position, currentScope, state.arrowExpressions);
      const loaderCandidates = loaderCandidatesAt(
        text,
        identifier.name,
        identifier.end,
        lastToken,
        identifierScope,
      );
      for (const candidate of loaderCandidates)
        addLoaderCandidate(text, candidate, identifierScope, state);
      updateBinding(
        text,
        { ...identifier, position, previousToken: lastToken },
        currentScope,
        declarationNamePositions,
        state,
        limit,
      );
      position = identifier.end;
      lastToken = tokenAfterIdentifier(identifier.name);
      continue;
    }
    if (!isWhitespace(character)) {
      executableMaskAt(state, position);
      lastToken = tokenAfterPunctuation(character);
    }
    position += 1;
  }
}

function executableMaskAt(state, position) {
  if (position < state.executableMask.length) state.executableMask[position] = 1;
}

function scanLoaderCandidates(text, moduleNames = [], options = {}) {
  const state = {
    allowRelative: options.allowRelative === true,
    arrowBodies: new Map(),
    arrowExpressions: [],
    bounded: false,
    candidates: [],
    catchBodies: new Map(),
    declarations: new Map(),
    executableMask: new Uint8Array(text.length),
    functionBodies: new Map(),
    legacyOnly: options.legacyOnly === true,
    lightweightHits: new Set(),
    moduleNames,
  };
  const rootScope = {
    parent: null,
    bindings: new Map(),
    functionScope: true,
    hoisted: hoistedVarNames(text, 0, text.length),
  };
  scanLoaderRange(text, 0, text.length, rootScope, 0, state);
  return state;
}

export { scanLoaderCandidates };
