const MODULE_EXTENSION = "(?:(?:\\.(?:d\\.[cm]?ts|[cm]?(?:js|ts|jsx|tsx)|map))*)";
const MODULE_QUERY_HASH_SUFFIX = "(?:[?#][^\"'\\x60\\s()]*)?";

function moduleReferencePatterns(moduleName) {
  const escaped = moduleName.replace(/[\\^$.*+?()[\]{}|]/gu, "\\$&");
  const extension = MODULE_EXTENSION;
  const loader =
    "(?:(?<![\\w.$])\\bimport\\s*(?:\\(\\s*)?|(?<![\\w.$])(?:module\\.)?\\brequire(?:\\.resolve)?\\s*\\(\\s*|(?<![\\w.$])\\bcreateRequire\\s*\\(\\s*|\\b(?:from|export\\s+[^;]*?from)\\s*)";
  return [
    // Module-looking paths are only meaningful when used by a loader. Keeping
    // the loader prefix here avoids treating inventory and documentation paths
    // as imports.
    new RegExp(
      `${loader}["'\\x60](?:\\.{0,2}/|[^"'\\x60\\s()]+/)${escaped}${extension}${MODULE_QUERY_HASH_SUFFIX}["'\\x60]`,
      "u",
    ),
    // Bare specifiers are only meaningful in module-loading contexts.
    new RegExp(`${loader}["'\\x60]${escaped}${extension}${MODULE_QUERY_HASH_SUFFIX}["'\\x60]`, "u"),
    // URL/path based loaders are also dynamic module references even though
    // they do not use a direct import declaration.
    new RegExp(
      `(?<![\\w.$])\\b(?:new\\s+URL|import\\.meta\\.resolve)\\s*\\(\\s*["'\\x60](?:\\.{0,2}/|[^"'\\x60\\s()]+/)?${escaped}${extension}${MODULE_QUERY_HASH_SUFFIX}["'\\x60]`,
      "u",
    ),
  ];
}

function legacyModuleReferencePatterns(moduleName, allowRelative) {
  const escaped = escapeRegExp(moduleName);
  const extension = MODULE_EXTENSION;
  const loader =
    "(?:(?<![\\w.$])\\bimport\\s*(?:\\(\\s*)?|(?<![\\w.$])(?:module\\.)?\\brequire(?:\\.resolve)?\\s*\\(\\s*|(?<![\\w.$])\\bcreateRequire\\s*\\(\\s*|\\b(?:from|export\\s+[^;]*?from)\\s*)";
  const patterns = [
    new RegExp(
      `${loader}['\\x22\\x60](?:@sytui/core/|(?:\\.{0,2}/)+sytui-core/src/)${escaped}${extension}${MODULE_QUERY_HASH_SUFFIX}['\\x22\\x60]`,
      "u",
    ),
    new RegExp(
      `(?<![\\w.$])\\b(?:new\\s+URL|import\\.meta\\.resolve)\\s*\\(\\s*['\\x22\\x60](?:@sytui/core/|(?:\\.{0,2}/)+sytui-core/src/)${escaped}${extension}${MODULE_QUERY_HASH_SUFFIX}['\\x22\\x60]`,
      "u",
    ),
  ];
  if (allowRelative) {
    patterns.push(
      new RegExp(
        `${loader}['\\x22\\x60]\\.{1,2}/${escaped}${extension}${MODULE_QUERY_HASH_SUFFIX}['\\x22\\x60]`,
        "u",
      ),
      new RegExp(
        `${loader}['\\x22\\x60](?:\\.{1,2}/)+(?:src/)?${escaped}${extension}${MODULE_QUERY_HASH_SUFFIX}['\\x22\\x60]`,
        "u",
      ),
      new RegExp(
        `(?<![\\w.$])\\b(?:new\\s+URL|import\\.meta\\.resolve)\\s*\\(\\s*['\\x22\\x60](?:\\.{1,2}/)+${escaped}${extension}${MODULE_QUERY_HASH_SUFFIX}['\\x22\\x60]`,
        "u",
      ),
    );
  }
  return patterns;
}

function staticImportValue(text, start, limit, lexer) {
  let position = lexer.skipTrivia(text, start, limit);
  if (text[position] === '"' || text[position] === "'") {
    return lexer.readStringLiteral(text, position, limit)?.value ?? null;
  }
  const scanLimit = Math.min(limit, position + lexer.maxArgumentLength + 1);
  const delimiters = [];
  while (position < scanLimit) {
    const character = text[position];
    if (character === '"' || character === "'") {
      position = lexer.skipQuotedLiteral(text, position, scanLimit);
      if (position < 0) return null;
      continue;
    }
    if (character === "`") {
      position = lexer.skipTemplateLiteral(text, position, scanLimit);
      if (position < 0) return null;
      continue;
    }
    if (character === "/" && (text[position + 1] === "/" || text[position + 1] === "*")) {
      position = lexer.skipComment(text, position, scanLimit);
      if (position < 0) return null;
      continue;
    }
    if (["(", "[", "{"].includes(character)) {
      delimiters.push(character);
      position += 1;
      continue;
    }
    if ([")", "]", "}"].includes(character)) {
      if (delimiters.length > 0) delimiters.pop();
      position += 1;
      continue;
    }
    const identifier = lexer.readIdentifier(text, position, scanLimit);
    if (identifier !== null) {
      position = identifier.end;
      if (identifier.name === "from" && delimiters.length === 0) {
        position = lexer.skipTrivia(text, position, scanLimit);
        if (text[position] !== '"' && text[position] !== "'") return null;
        return lexer.readStringLiteral(text, position, scanLimit)?.value ?? null;
      }
      continue;
    }
    if (character === ";" || character === "\n" || character === "\r") return null;
    position += 1;
  }
  return null;
}

function staticExportValue(text, start, limit, lexer) {
  let position = lexer.skipTrivia(text, start, limit);
  if (text[position] === "*") {
    position = lexer.skipTrivia(text, position + 1, limit);
  } else if (text[position] === "{") {
    const close = lexer.matchingDelimiter(text, position, "{");
    if (close < 0) return null;
    position = lexer.skipTrivia(text, close + 1, limit);
  } else {
    return null;
  }
  const from = lexer.readIdentifier(text, position, limit);
  if (from?.name !== "from") return null;
  position = lexer.skipTrivia(text, from.end, limit);
  if (text[position] !== '"' && text[position] !== "'") return null;
  return lexer.readStringLiteral(text, position, limit)?.value ?? null;
}

function staticModuleCandidate(text, identifier, end, previousToken, lexer) {
  if (identifier !== "import" && identifier !== "export") return null;
  if (previousToken?.value === ".") return null;
  const position = lexer.skipTrivia(text, end);
  if (identifier === "import" && [".", "?", "["].includes(text[position])) return null;
  const value =
    identifier === "export"
      ? staticExportValue(text, position, text.length, lexer)
      : staticImportValue(text, position, text.length, lexer);
  return value === null ? null : { staticValue: value };
}

function escapeRegExp(value) {
  return value.replace(/[\\^$.*+?()[\]{}|]/gu, "\\$&");
}

export { legacyModuleReferencePatterns, moduleReferencePatterns, staticModuleCandidate };
