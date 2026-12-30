const withoutFrontmatter = (markdown) => markdown.replace(/^---\n[\s\S]*?\n---\n/u, "");

/** The first sentence of the first paragraph of a documentation page, or "" without one. */
export function summary(markdown) {
  for (const block of withoutFrontmatter(markdown).split(/\n{2,}/u)) {
    const text = block.trim();
    if (/^(#|<!--|```|\||- |Group: |Generated )/u.test(text)) continue;
    const plain = text.replace(/\[([^\]]*)\]\([^)]*\)/gu, "$1").replace(/\s+/gu, " ");
    return /^.*?[.!?](?= |$)/u.exec(plain)?.[0] ?? plain;
  }
  return "";
}
