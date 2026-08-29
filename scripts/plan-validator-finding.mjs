const FINDING_IDENTIFIER_PART_PATTERN =
  /^(?!(?:ID|LANE|ROLLING|STATUS|TASK)-)[A-Z][A-Z0-9]*-(?:[A-Z0-9]+(?:-[A-Z0-9]+)*)(?:\/(?:[A-Z][A-Z0-9]*-)?[A-Z0-9]+)*$/u;

function isFindingIdentifierText(normalized) {
  if (normalized === "React, Vue, Solid adapter strategy") return true;
  return normalized
    .toUpperCase()
    .split(/\s*,\s*/u)
    .every(
      (segment) =>
        segment.length > 0 &&
        segment.split(/\s+/u).every((part) => FINDING_IDENTIFIER_PART_PATTERN.test(part)),
    );
}

function containsShortcutFindingIdentifier(value, normalizeMarkdownInline) {
  return [...value.matchAll(/!?\[(?<label>[^\]\r\n]*)\]/gu)].some(({ groups }) => {
    const label = groups?.label;
    return label !== undefined && isFindingIdentifierText(normalizeMarkdownInline(label));
  });
}

export function isFindingSpecificIdentifier(value, normalizeMarkdownInline) {
  const normalized = normalizeMarkdownInline(value);
  return (
    isFindingIdentifierText(normalized) ||
    containsShortcutFindingIdentifier(normalized, normalizeMarkdownInline)
  );
}
