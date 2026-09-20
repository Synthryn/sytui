export interface TextNode {
  readonly chunk: string;
  readonly depth: number;
  readonly previous: TextNode | null;
  readonly length: number;
}

const MAX_TEXT_NODE_DEPTH = 128;

export function appendTextNode(previous: TextNode | null, chunk: string): TextNode | null {
  if (chunk.length === 0) return previous;
  if (previous === null) {
    return createTextNode(null, chunk);
  }
  if (previous.depth >= MAX_TEXT_NODE_DEPTH) {
    return appendTextNodeFromParts(compactTextNodeParts(previous), chunk);
  }
  return createTextNode(previous, chunk);
}

function createTextNode(previous: TextNode | null, chunk: string): TextNode {
  return {
    chunk,
    depth: previous === null ? 1 : previous.depth + 1,
    previous,
    length: (previous?.length ?? 0) + chunk.length,
  };
}

function appendTextNodeFromParts(parts: readonly string[], chunk: string): TextNode {
  let node: TextNode | null = null;
  for (const part of parts) {
    if (part.length === 0) continue;
    node = createTextNode(node, part);
  }
  return createTextNode(node, chunk);
}

function compactTextNodeParts(node: TextNode): readonly string[] {
  const parts = textNodeParts(node);
  const compacted: string[] = [];
  for (let index = 0; index < parts.length; index += 2) {
    const left = parts[index];
    if (left === undefined) continue;
    const right = parts[index + 1];
    compacted.push(right === undefined ? left : left + right);
  }
  return compacted;
}

export function materializeTextNode(node: TextNode | null): string {
  return textNodeParts(node).join("");
}

export function textNodeParts(node: TextNode | null): string[] {
  if (node === null) return [];
  const parts: string[] = [];
  let current: TextNode | null = node;
  while (current !== null) {
    parts.push(current.chunk);
    current = current.previous;
  }
  parts.reverse();
  return parts;
}
